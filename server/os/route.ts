/** Which adapter carries internet traffic right now, and through which gateway. */
import dgram from 'node:dgram';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';
import koffi from 'koffi';

const run = promisify(execFile);

export interface Route { ip: string; prefix: number; mac?: string; gateway?: string; name: string }

/** Connecting a UDP socket picks a route without sending anything. */
function sourceAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.once('error', () => { s.close(); resolve(null); });
    s.connect(53, '1.1.1.1', () => { const a = s.address().address; s.close(); resolve(a); });
  });
}

let bestRoute: Function | undefined;

async function gateway(): Promise<string | undefined> {
  try {
    if (process.platform === 'win32') {
      bestRoute ??= koffi.load('iphlpapi.dll').func('uint32 GetBestRoute(uint32 dest, uint32 src, void *row)');
      const row = Buffer.alloc(56);
      if (bestRoute(0x01010101, 0, row) !== 0) return;
      const ip = [...row.subarray(12, 16)].join('.');
      return ip === '0.0.0.0' ? undefined : ip;
    }
    if (process.platform === 'linux') {
      const line = readFileSync('/proc/net/route', 'utf8').split('\n').map((l) => l.split('\t')).find((f) => f[1] === '00000000');
      return line && [...Buffer.from(line[2], 'hex')].reverse().join('.');
    }
    const { stdout } = await run('route', ['-n', 'get', 'default']);
    return /gateway: ([\d.]+)/.exec(stdout)?.[1];
  } catch { return; }
}

export async function currentRoute(): Promise<Route | null> {
  const ip = await sourceAddress();
  if (!ip || ip === '0.0.0.0') return null;
  for (const [name, addrs] of Object.entries(networkInterfaces()))
    for (const a of addrs ?? [])
      if (a.address === ip) return { ip, name, mac: a.mac, prefix: Number(a.cidr?.split('/')[1] ?? 24), gateway: await gateway() };
  return null;
}
