import type { HostKind } from './types.ts';

export function ipToBytes(ip: string): number[] {
  if (!ip.includes(':')) return ip.split('.').map(Number);
  const v4 = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (v4) {
    const [a, b, c, d] = v4.slice(2).map(Number);
    ip = `${v4[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = ip.replace(/%.*$/, '').split('::');
  const words = (s?: string) => (s ? s.split(':').map((x) => parseInt(x, 16)) : []);
  const h = words(head), t = words(tail);
  const all = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill(0), ...t];
  return all.flatMap((w) => [w >> 8, w & 255]);
}

export function isLoopback(ip: string): boolean {
  return ip.startsWith('127.') || ip === '::1';
}

export function hostKind(ip: string, gateway?: string): HostKind {
  if (ip === gateway) return 'gateway';
  const b = ipToBytes(ip);
  if (b.length === 4) {
    if (b[0] >= 224 || b[3] === 255 && isPrivate4(b)) return 'multicast';
    return isPrivate4(b) ? 'lan' : 'internet';
  }
  if (b[0] === 0xff) return 'multicast';
  return (b[0] & 0xfe) === 0xfc || (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) ? 'lan' : 'internet';
}

function isPrivate4(b: number[]): boolean {
  return b[0] === 10 || b[0] === 127 || b[0] === 0 || (b[0] === 172 && b[1] >= 16 && b[1] < 32) || (b[0] === 192 && b[1] === 168)
    || (b[0] === 169 && b[1] === 254) || (b[0] === 100 && b[1] >= 64 && b[1] < 128);
}
