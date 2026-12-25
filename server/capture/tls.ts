/** Finds the server name (SNI) in a TLS ClientHello. */
import { isHostname } from './dns.ts';

export type Hello = { state: 'more' } | { state: 'no' } | { state: 'ok'; name?: string };

/** `b` is the start of a TCP stream: one or more TLS records. */
export function parseTlsRecords(b: Buffer): Hello {
  const parts: Buffer[] = [];
  let o = 0;
  while (o < b.length) {
    if (b[o] !== 0x16) return { state: 'no' };
    if (o + 5 > b.length) return { state: 'more' };
    if (b[o + 1] !== 3) return { state: 'no' };
    const len = b.readUInt16BE(o + 3);
    parts.push(b.subarray(o + 5, o + 5 + len));
    const r = parseClientHello(Buffer.concat(parts));
    if (r.state !== 'more') return r;
    if (o + 5 + len > b.length) break;
    o += 5 + len;
  }
  return { state: 'more' };
}

/** `b` starts at the handshake header. */
export function parseClientHello(b: Buffer): Hello {
  if (b.length < 4) return { state: 'more' };
  if (b[0] !== 1) return { state: 'no' };
  const end = 4 + b.readUIntBE(1, 3);
  if (end > 65536) return { state: 'no' };
  if (b.length < end) return { state: 'more' };
  try {
    let o = 4 + 2 + 32;
    o += 1 + b[o]; // session id
    o += 2 + b.readUInt16BE(o); // cipher suites
    o += 1 + b[o]; // compression
    const extEnd = Math.min(end, o + 2 + b.readUInt16BE(o));
    o += 2;
    while (o + 4 <= extEnd) {
      const type = b.readUInt16BE(o), len = b.readUInt16BE(o + 2);
      o += 4;
      if (type === 0 && len > 5) {
        const n = b.readUInt16BE(o + 3);
        const name = b.toString('latin1', o + 5, Math.min(o + 5 + n, extEnd));
        return { state: 'ok', name: isHostname(name) ? name.toLowerCase() : undefined };
      }
      o += len;
    }
    return { state: 'ok' };
  } catch {
    return { state: 'no' };
  }
}
