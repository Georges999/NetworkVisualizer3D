/** Link, network and transport header decoding. Never throws: returns null for anything it can't read. */

export interface Packet {
  /** IP protocol number, or 0 for ARP */
  proto: number;
  v6: boolean;
  /** Offsets into the captured buffer */
  addr: number;
  l4: number;
  payload: number;
  payloadLen: number;
  sport: number;
  dport: number;
  tcpFlags: number;
  seq: number;
}

export const TCP = 6, UDP = 17, ICMP = 1, ICMP6 = 58, ARP = 0;
export const FIN = 1, SYN = 2, RST = 4, ACK = 16;

const LINK_NULL = 0, LINK_ETHERNET = 1, LINK_RAW = [12, 14, 101, 228, 229], LINK_SLL = 113, LINK_SLL2 = 276, LINK_LOOP = 108;

export function supportsLinkType(t: number): boolean {
  return [LINK_NULL, LINK_ETHERNET, LINK_SLL, LINK_SLL2, LINK_LOOP, ...LINK_RAW].includes(t);
}

/** `wireLen` is the full frame length, which `b` may be cut short of. */
export function decodePacket(b: Buffer, linkType: number, wireLen = b.length): Packet | null {
  let off = 0;
  if (linkType === LINK_ETHERNET) {
    if (b.length < 14) return null;
    let type = b.readUInt16BE(12);
    off = 14;
    // VLAN tags
    for (let i = 0; i < 2 && (type === 0x8100 || type === 0x88a8); i++) {
      if (b.length < off + 4) return null;
      type = b.readUInt16BE(off + 2);
      off += 4;
    }
    if (type === 0x0806) return b.length < off + 28 ? null : blank(ARP, off);
    if (type !== 0x0800 && type !== 0x86dd) return null;
  } else if (linkType === LINK_NULL || linkType === LINK_LOOP) off = 4;
  else if (linkType === LINK_SLL) off = 16;
  else if (linkType === LINK_SLL2) off = 20;
  else if (!LINK_RAW.includes(linkType)) return null;

  if (b.length < off + 20) return null;
  const version = b[off] >> 4;
  let proto: number, l4: number, ipEnd: number;
  const v6 = version === 6;
  if (version === 4) {
    const ihl = (b[off] & 15) * 4;
    if (ihl < 20) return null;
    proto = b[off + 9];
    l4 = off + ihl;
    const total = b.readUInt16BE(off + 2);
    // Segmentation offload reports a total length of 0.
    ipEnd = total ? off + total : wireLen;
    // Later fragments carry no transport header.
    if (b.readUInt16BE(off + 6) & 0x1fff) return blank(proto, off + 12, l4);
  } else if (v6) {
    if (b.length < off + 40) return null;
    proto = b[off + 6];
    l4 = off + 40;
    const len = b.readUInt16BE(off + 4);
    ipEnd = len ? l4 + len : wireLen;
    for (let i = 0; i < 6 && (proto === 0 || proto === 43 || proto === 60 || proto === 44); i++) {
      if (b.length < l4 + 8) return null;
      const fragment = proto === 44;
      if (fragment && b.readUInt16BE(l4 + 2) & 0xfff8) return { ...blank(b[l4], off + 8, l4 + 8), v6 };
      proto = b[l4];
      l4 += fragment ? 8 : (b[l4 + 1] + 1) * 8;
    }
  } else return null;

  const p = { ...blank(proto, off + (v6 ? 8 : 12), l4), v6 };
  if (proto === TCP && b.length >= l4 + 20) {
    p.sport = b.readUInt16BE(l4);
    p.dport = b.readUInt16BE(l4 + 2);
    p.seq = b.readUInt32BE(l4 + 4);
    p.tcpFlags = b[l4 + 13];
    p.payload = l4 + (b[l4 + 12] >> 4) * 4;
  } else if (proto === UDP && b.length >= l4 + 8) {
    p.sport = b.readUInt16BE(l4);
    p.dport = b.readUInt16BE(l4 + 2);
    p.payload = l4 + 8;
  }
  p.payloadLen = Math.max(0, ipEnd - p.payload);
  return p;
}

function blank(proto: number, addr: number, l4 = addr): Packet {
  return { proto, v6: false, addr, l4, payload: l4, payloadLen: 0, sport: 0, dport: 0, tcpFlags: 0, seq: 0 };
}

export function ipv4(b: Uint8Array, o: number): string {
  return `${b[o]}.${b[o + 1]}.${b[o + 2]}.${b[o + 3]}`;
}

/** RFC 5952 text form, matching what Node and the OS print. */
export function ipv6(b: Uint8Array, o: number): string {
  const w: number[] = [];
  for (let i = 0; i < 16; i += 2) w.push((b[o + i] << 8) | b[o + i + 1]);
  if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return ipv4(b, o + 12);
  let best = -1, bestLen = 1;
  for (let i = 0; i < 8; ) {
    let j = i;
    while (j < 8 && w[j] === 0) j++;
    if (j - i > bestLen) { best = i; bestLen = j - i; }
    i = j + 1;
  }
  const hex = (a: number[]) => a.map((x) => x.toString(16)).join(':');
  return best < 0 ? hex(w) : `${hex(w.slice(0, best))}::${hex(w.slice(best + bestLen))}`;
}
