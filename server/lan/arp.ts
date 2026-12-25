/** The operating system's table of neighbours: which IP address belongs to which hardware address. */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { isIpv4 } from './net.ts';

export interface Neighbor {
  ip: string;
  mac: string;
  /** The OS itself says it recently confirmed this entry (Linux only). */
  confirmed?: boolean;
}

/** Normalises to aa:bb:cc:dd:ee:ff; undefined for malformed, zero, broadcast and multicast addresses. */
export function normalizeMac(raw: string): string | undefined {
  const parts = raw.trim().toLowerCase().split(/[:-]/);
  if (parts.length !== 6 || !parts.every((p) => /^[0-9a-f]{1,2}$/.test(p))) return undefined;
  const mac = parts.map((p) => p.padStart(2, '0')).join(':');
  if (mac === '00:00:00:00:00:00' || parseInt(parts[0], 16) & 1) return undefined;
  return mac;
}

/**
 * Reads `arp -a` (Windows in any language, macOS, BSD), `ip neigh` and /proc/net/arp alike:
 * any line holding an IPv4 address followed by a hardware address is an entry.
 */
export function parseNeighbors(text: string): Neighbor[] {
  const found = new Map<string, Neighbor>();
  for (const line of text.split(/\r?\n/)) {
    const m = /(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.]).*?(?<![\w:-])([0-9a-f]{1,2}(?:([:-])[0-9a-f]{1,2})(?:\3[0-9a-f]{1,2}){4})(?![\w:-])/i.exec(line);
    const mac = m && normalizeMac(m[2]);
    if (!m || !mac || !isIpv4(m[1]) || /\bFAILED\b/.test(line)) continue;
    found.set(m[1], { ip: m[1], mac, ...(/\bREACHABLE\b/.test(line) && { confirmed: true }) });
  }
  return [...found.values()];
}

const run = (cmd: string, args: string[], signal?: AbortSignal): Promise<string> =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000, windowsHide: true, maxBuffer: 4 << 20, signal }, (err, out) =>
      resolve(err ? '' : out));
  });

/** Never rejects; an unreadable table is an empty one. `ip` is our own address on the wanted interface. */
export async function readNeighbors(ip: string, signal?: AbortSignal): Promise<Neighbor[]> {
  if (process.platform === 'win32') {
    const exe = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\arp.exe`;
    return parseNeighbors(await run(exe, ['-a', '-N', ip], signal));
  }
  if (process.platform === 'linux') {
    const text = await run('ip', ['-4', 'neigh', 'show'], signal);
    return parseNeighbors(text || (await readFile('/proc/net/arp', 'utf8').catch(() => '')));
  }
  return parseNeighbors(await run('arp', ['-an'], signal));
}
