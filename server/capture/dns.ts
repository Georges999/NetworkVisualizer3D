/** Reads the question and the addresses out of a DNS response. */

export interface DnsAnswer { name: string; ips: string[] }

import { ipv4, ipv6 } from './packet.ts';

function readName(b: Buffer, start: number): [name: string, next: number] | null {
  const labels: string[] = [];
  let o = start, next = -1, total = 0;
  for (let steps = 0; steps < 64; steps++) {
    if (o >= b.length) return null;
    const n = b[o];
    if (n === 0) return [labels.join('.'), next < 0 ? o + 1 : next];
    if ((n & 0xc0) === 0xc0) {
      if (o + 1 >= b.length) return null;
      if (next < 0) next = o + 2;
      o = ((n & 0x3f) << 8) | b[o + 1];
      continue;
    }
    if (n > 63 || o + 1 + n > b.length || (total += n + 1) > 255) return null;
    labels.push(b.toString('latin1', o + 1, o + 1 + n));
    o += n + 1;
  }
  return null;
}

export function parseDnsResponse(b: Buffer): DnsAnswer | null {
  if (b.length < 12 || !(b[2] & 0x80) || b.readUInt16BE(4) !== 1) return null;
  const q = readName(b, 12);
  if (!q || !isHostname(q[0])) return null;
  const ips: string[] = [];
  let o = q[1] + 4;
  const count = Math.min(b.readUInt16BE(6), 64);
  for (let i = 0; i < count; i++) {
    const n = readName(b, o);
    if (!n || n[1] + 10 > b.length) break;
    o = n[1];
    const type = b.readUInt16BE(o), len = b.readUInt16BE(o + 8);
    o += 10;
    if (o + len > b.length) break;
    if (type === 1 && len === 4) ips.push(ipv4(b, o));
    else if (type === 28 && len === 16) ips.push(ipv6(b, o));
    o += len;
  }
  // The question, not the CNAME target, is the name a person would recognise.
  return ips.length ? { name: q[0].toLowerCase(), ips } : null;
}

export function isHostname(s: string): boolean {
  return s.length > 0 && s.length <= 253 && /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9])?$/i.test(s);
}
