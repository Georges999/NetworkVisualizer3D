/** The operating system's list of open sockets and the process that owns each. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import koffi from 'koffi';
import { ipv4, ipv6 } from '../capture/packet.ts';

const run = promisify(execFile);

export interface Socket {
  proto: 'tcp' | 'udp';
  lip: string; lport: number;
  /** Empty for listeners and UDP */
  rip: string; rport: number;
  state: 'open' | 'listen' | 'closing';
  pid: number;
  /** Known up front on macOS and Linux */
  exe?: string;
}

export function listSockets(): Promise<Socket[]> {
  if (process.platform === 'win32') return Promise.resolve(windows());
  if (process.platform === 'darwin')
    return run('lsof', ['-nP', '-i', '-F', 'pcPnT'], { maxBuffer: 1 << 24 }).then((r) => parseLsof(r.stdout), (e) => parseLsof(e.stdout ?? ''));
  return run('ss', ['-tunapH'], { maxBuffer: 1 << 24 }).then((r) => parseSs(r.stdout));
}

// --- Windows: iphlpapi, about 1 ms per call

type TableFn = (buf: Buffer | null, size: number[], order: number, af: number, cls: number, r: number) => number;
let tcpTable: TableFn, udpTable: TableFn;

function windows(): Socket[] {
  if (!tcpTable) {
    const l = koffi.load('iphlpapi.dll');
    tcpTable = l.func('uint32 GetExtendedTcpTable(void *t, _Inout_ uint32 *size, int order, uint32 af, int cls, uint32 r)') as unknown as TableFn;
    udpTable = l.func('uint32 GetExtendedUdpTable(void *t, _Inout_ uint32 *size, int order, uint32 af, int cls, uint32 r)') as unknown as TableFn;
  }
  const out: Socket[] = [];
  const V4 = 2, V6 = 23;
  const port = (b: Buffer, o: number) => b.readUInt16BE(o);
  const state = (s: number): Socket['state'] => (s === 2 ? 'listen' : s === 5 || s === 3 || s === 4 ? 'open' : 'closing');
  rows(tcpTable, V4, 5, 24, (b, o) => out.push({
    proto: 'tcp', state: state(b.readUInt32LE(o)), lip: ipv4(b, o + 4), lport: port(b, o + 8),
    rip: ipv4(b, o + 12), rport: port(b, o + 16), pid: b.readUInt32LE(o + 20),
  }));
  rows(tcpTable, V6, 5, 56, (b, o) => out.push({
    proto: 'tcp', state: state(b.readUInt32LE(o + 48)), lip: ipv6(b, o), lport: port(b, o + 20),
    rip: ipv6(b, o + 24), rport: port(b, o + 44), pid: b.readUInt32LE(o + 52),
  }));
  rows(udpTable, V4, 1, 12, (b, o) => out.push({
    proto: 'udp', state: 'listen', lip: ipv4(b, o), lport: port(b, o + 4), rip: '', rport: 0, pid: b.readUInt32LE(o + 8),
  }));
  rows(udpTable, V6, 1, 28, (b, o) => out.push({
    proto: 'udp', state: 'listen', lip: ipv6(b, o), lport: port(b, o + 20), rip: '', rport: 0, pid: b.readUInt32LE(o + 24),
  }));
  return out;
}

function rows(fn: TableFn, af: number, cls: number, size: number, each: (b: Buffer, o: number) => void) {
  const need = [0];
  fn(null, need, 0, af, cls, 0);
  // The table can grow between the two calls.
  const b = Buffer.alloc(need[0] + 8192);
  need[0] = b.length;
  if (fn(b, need, 0, af, cls, 0) !== 0) return;
  const n = b.readUInt32LE(0);
  for (let i = 0; i < n && 4 + (i + 1) * size <= b.length; i++) each(b, 4 + i * size);
}

// --- Linux and macOS

function endpoint(s: string): [ip: string, port: number] {
  const i = s.lastIndexOf(':');
  const ip = s.slice(0, i).replace(/^\[|\]$/g, '').replace(/%.*$/, '').replace(/^::ffff:/i, '');
  return [ip === '*' ? '0.0.0.0' : ip, Number(s.slice(i + 1)) || 0];
}

export function parseSs(text: string): Socket[] {
  const out: Socket[] = [];
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 6 || (f[0] !== 'tcp' && f[0] !== 'udp')) continue;
    const [lip, lport] = endpoint(f[4]);
    const [rip, rport] = endpoint(f[5]);
    const who = /\("([^"]+)",pid=(\d+)/.exec(line);
    const listen = f[1] === 'LISTEN' || f[1] === 'UNCONN';
    out.push({
      proto: f[0], lip, lport, rip: listen ? '' : rip, rport: listen ? 0 : rport,
      state: listen ? 'listen' : f[1] === 'ESTAB' || f[1].startsWith('SYN') ? 'open' : 'closing',
      pid: who ? Number(who[2]) : -1, exe: who?.[1],
    });
  }
  return out;
}

export function parseLsof(text: string): Socket[] {
  const out: Socket[] = [];
  let pid = -1, exe = '', proto = '';
  for (const line of text.split('\n')) {
    const v = line.slice(1);
    if (line[0] === 'p') pid = Number(v);
    else if (line[0] === 'c') exe = v;
    else if (line[0] === 'P') proto = v;
    else if (line[0] === 'n' && (proto === 'TCP' || proto === 'UDP')) {
      const [l, r] = v.split('->');
      const [lip, lport] = endpoint(l);
      const [rip, rport] = r ? endpoint(r) : ['', 0];
      out.push({ proto: proto === 'TCP' ? 'tcp' : 'udp', lip, lport, rip, rport, state: r ? 'open' : 'listen', pid, exe });
    } else if (line.startsWith('TST=') && out.length) {
      const s = line.slice(4);
      out.at(-1)!.state = s === 'LISTEN' ? 'listen' : s === 'ESTABLISHED' || s.startsWith('SYN') ? 'open' : 'closing';
    }
  }
  return out;
}
