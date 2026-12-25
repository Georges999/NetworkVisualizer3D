/** NetBIOS node status: asks a Windows-style machine for its name. */
import { cleanText } from './net.ts';

export const NETBIOS_PORT = 137;

export function buildNodeStatus(id: number): Buffer {
  const buf = Buffer.alloc(50);
  buf.writeUInt16BE(id & 0xffff, 0);
  buf.writeUInt16BE(1, 4);
  // The wildcard name "*" padded with zeros, in NetBIOS half-byte encoding.
  buf[12] = 32;
  buf.write('CK' + 'A'.repeat(30), 13, 'latin1');
  buf.writeUInt16BE(0x21, 46);
  buf.writeUInt16BE(1, 48);
  return buf;
}

/** The machine's name, or undefined if the packet is not a usable answer. */
export function parseNodeStatus(buf: Buffer): string | undefined {
  // 12 header + 34 name + 10 record header + 1 count
  if (buf.length < 57 || !(buf[2] & 0x80) || buf[12] !== 32 || buf.readUInt16BE(46) !== 0x21) return undefined;
  for (let i = 0, pos = 57; i < buf[56] && pos + 18 <= buf.length; i++, pos += 18) {
    const isGroup = (buf[pos + 16] & 0x80) !== 0;
    if (buf[pos + 15] === 0 && !isGroup) return cleanText(buf.toString('latin1', pos, pos + 15), 15) || undefined;
  }
  return undefined;
}
