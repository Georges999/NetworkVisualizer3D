/** Finds the routers between here and a host, without admin rights. */
import { execFile, spawn } from 'node:child_process';
import { isIPv6 } from 'node:net';
import { promisify } from 'node:util';
import koffi, { type KoffiFunc } from 'koffi';
import { ipv4, ipv6 } from '../capture/packet.ts';
import { ipToBytes } from '../../shared/ip.ts';

export interface RawHop { ttl: number; ip?: string; rtt?: number; reached?: boolean }
const MAX_HOPS = 30;

/** Calls `onHop` in no particular order; hops past the destination are not reported. */
export async function trace(ip: string, onHop: (h: RawHop) => void, maxHops = MAX_HOPS): Promise<boolean> {
  return process.platform === 'win32' ? windows(ip, onHop, maxHops) : unix(ip, onHop, maxHops);
}

type Api = { create4: Function; create6: Function; close: Function; echo4: KoffiFunc<(...a: any[]) => any>; echo6: KoffiFunc<(...a: any[]) => any> };
let api: Api | undefined;

const SUCCESS = 0, TTL_EXPIRED = 11013;

/** Buffers in use by calls in progress. The library holds raw pointers, so nothing else keeps them alive. */
const inUse = new Set<Buffer[]>();

/** Opens a prober for one address. Call `close` when done. */
function prober(ip: string) {
  if (!api) {
    const l = koffi.load('iphlpapi.dll');
    api = {
      create4: l.func('void *IcmpCreateFile()'),
      create6: l.func('void *Icmp6CreateFile()'),
      close: l.func('int IcmpCloseHandle(void *h)'),
      echo4: l.func('uint32 IcmpSendEcho(void *h, uint32 dest, void *data, uint16 size, void *opts, void *reply, uint32 replySize, uint32 timeout)'),
      echo6: l.func('uint32 Icmp6SendEcho2(void *h, void *ev, void *apc, void *ctx, void *src, void *dest, void *data, uint16 size, void *opts, void *reply, uint32 replySize, uint32 timeout)'),
    };
  }
  const v6 = isIPv6(ip), a = api;
  const h = v6 ? a.create6() : a.create4();
  const addr = Buffer.from(ipToBytes(ip));

  const probe = (ttl: number, timeout: number) => new Promise<RawHop>((resolve) => {
    const data = Buffer.alloc(32, 0x61), reply = Buffer.alloc(1024), opts = Buffer.alloc(16);
    opts[0] = ttl;
    const src = Buffer.alloc(28), dst = Buffer.alloc(28), held = [data, reply, opts, src, dst];
    inUse.add(held);
    const done = (err: unknown, n: number) => {
      inUse.delete(held);
      if (err || !n) return resolve({ ttl });
      const status = reply.readUInt32LE(v6 ? 28 : 4);
      if (status !== SUCCESS && status !== TTL_EXPIRED) return resolve({ ttl });
      resolve({ ttl, ip: v6 ? ipv6(reply, 6) : ipv4(reply, 0), rtt: reply.readUInt32LE(v6 ? 32 : 8), reached: status === SUCCESS });
    };
    if (v6) {
      src.writeUInt16LE(23); dst.writeUInt16LE(23);
      addr.copy(dst, 8);
      a.echo6.async(h, null, null, null, src, dst, data, 32, opts, reply, 1024, timeout, done);
    } else a.echo4.async(h, addr.readUInt32LE(0), data, 32, opts, reply, 1024, timeout, done);
  });
  return { probe, close: () => a.close(h) };
}

/** Round trip of a single ping in ms, or undefined when there is no answer. */
export async function ping(ip: string): Promise<number | undefined> {
  if (process.platform !== 'win32') {
    const { stdout } = await promisify(execFile)(isIPv6(ip) && process.platform === 'darwin' ? 'ping6' : 'ping', ['-n', '-c', '1', ip], { timeout: 1500 });
    const m = /time[=<]([\d.]+)/.exec(stdout);
    return m ? Number(m[1]) : undefined;
  }
  const p = prober(ip);
  try {
    const r = await p.probe(128, 1000);
    // The system reports whole milliseconds, rounded down.
    return r.reached ? r.rtt! + 1 : undefined;
  } finally { p.close(); }
}

async function windows(ip: string, onHop: (h: RawHop) => void, maxHops: number): Promise<boolean> {
  const { probe, close } = prober(ip);
  try {
    let end = Infinity;
    // Eight hops at a time: quick, without a burst that routers would rate-limit.
    for (let from = 1; from <= maxHops && end === Infinity; from += 8) {
      const hops = await Promise.all(Array.from({ length: Math.min(8, maxHops - from + 1) }, async (_, i) => {
        const first = await probe(from + i, 900);
        return first.ip ? first : probe(from + i, 900);
      }));
      end = Math.min(end, ...hops.filter((x) => x.reached).map((x) => x.ttl));
      for (const x of hops) if (x.ttl <= end) onHop(x);
    }
    return end !== Infinity;
  } finally {
    close();
  }
}

export function parseTracerouteLine(line: string): RawHop | null {
  const m = /^\s*(\d+)\s+(?:([0-9a-f:.]+)\s+([\d.]+) ms|\*)/i.exec(line);
  return m && { ttl: Number(m[1]), ip: m[2], rtt: m[3] ? Number(m[3]) : undefined };
}

function unix(ip: string, onHop: (h: RawHop) => void, maxHops: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const cmd = isIPv6(ip) && process.platform === 'darwin' ? 'traceroute6' : 'traceroute';
    const p = spawn(cmd, ['-n', '-q', '1', '-w', '1', '-m', String(maxHops), ip], { stdio: ['ignore', 'pipe', 'ignore'] });
    let rest = '', reached = false;
    p.on('error', () => reject(new Error('Install traceroute to follow routes')));
    p.stdout.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop()!;
      for (const l of lines) {
        const hop = parseTracerouteLine(l);
        if (hop) { hop.reached = hop.ip === ip; reached ||= hop.reached; onHop(hop); }
      }
    });
    p.on('close', () => resolve(reached));
  });
}
