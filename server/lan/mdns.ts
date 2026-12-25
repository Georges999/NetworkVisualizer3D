/** A small DNS packet reader and writer, just enough for multicast DNS. All input is untrusted. */
import { cleanText } from './net.ts';

export const MDNS_GROUP = '224.0.0.251';
export const MDNS_PORT = 5353;

const MAX_RECORDS = 256;
const MAX_TXT = 64;

/** Labels rather than dotted strings, because service names may contain dots. */
export type Labels = string[];

export type DnsRecord = { name: Labels; ttl: number } & (
  | { type: 'A' | 'AAAA'; address: string }
  | { type: 'PTR'; target: Labels }
  | { type: 'SRV'; target: Labels; port: number }
  | { type: 'TXT'; txt: Record<string, string> }
);

export interface DnsPacket {
  id: number;
  response: boolean;
  records: DnsRecord[];
}

class Malformed extends Error {}

function readName(buf: Buffer, start: number): { labels: Labels; next: number } {
  const labels: Labels = [];
  let pos = start;
  let next = -1;
  let total = 0;
  // Pointers must go strictly backwards, which rules out loops.
  let floor = start;
  for (;;) {
    if (pos >= buf.length) throw new Malformed();
    const len = buf[pos];
    if (len === 0) return { labels, next: next < 0 ? pos + 1 : next };
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= buf.length) throw new Malformed();
      const to = ((len & 0x3f) << 8) | buf[pos + 1];
      if (to >= floor) throw new Malformed();
      if (next < 0) next = pos + 2;
      floor = pos = to;
      continue;
    }
    total += len + 1;
    if (len & 0xc0 || total > 255 || pos + 1 + len > buf.length) throw new Malformed();
    labels.push(cleanText(buf.toString('utf8', pos + 1, pos + 1 + len), 63));
    pos += len + 1;
  }
}

function readTxt(data: Buffer): Record<string, string> {
  const txt: Record<string, string> = Object.create(null);
  for (let pos = 0, n = 0; pos < data.length && n < MAX_TXT; n++) {
    const end = Math.min(pos + 1 + data[pos], data.length);
    const entry = data.toString('utf8', pos + 1, end);
    const eq = entry.indexOf('=');
    const key = (eq < 0 ? entry : entry.slice(0, eq)).toLowerCase().slice(0, 32);
    // The first occurrence of a key wins (RFC 6763 §6.4).
    if (key && !(key in txt)) txt[key] = eq < 0 ? '' : cleanText(entry.slice(eq + 1), 128);
    pos = end;
  }
  return txt;
}

function ipv6(data: Buffer): string {
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(data.readUInt16BE(i).toString(16));
  return groups.join(':').replace(/(?:^|:)0(?::0)+(?::|$)/, '::');
}

/** Returns undefined for anything that is not DNS; keeps the records read before any damage. */
export function parseDns(buf: Buffer): DnsPacket | undefined {
  if (buf.length < 12) return undefined;
  const flags = buf.readUInt16BE(2);
  if (flags & 0x7800) return undefined;
  const records: DnsRecord[] = [];
  const packet: DnsPacket = { id: buf.readUInt16BE(0), response: (flags & 0x8000) !== 0, records };
  const questions = buf.readUInt16BE(4);
  const total = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  if (questions > MAX_RECORDS) return undefined;
  try {
    let pos = 12;
    for (let i = 0; i < questions; i++) pos = readName(buf, pos).next + 4;
    for (let i = 0; i < Math.min(total, MAX_RECORDS); i++) {
      const { labels: name, next } = readName(buf, pos);
      if (next + 10 > buf.length) throw new Malformed();
      const type = buf.readUInt16BE(next);
      const ttl = buf.readUInt32BE(next + 4);
      const at = next + 10;
      const len = buf.readUInt16BE(next + 8);
      const data = buf.subarray(at, at + len);
      if (data.length < len) throw new Malformed();
      pos = at + len;
      if (type === 1 && len === 4) records.push({ name, ttl, type: 'A', address: data.join('.') });
      else if (type === 28 && len === 16) records.push({ name, ttl, type: 'AAAA', address: ipv6(data) });
      else if (type === 12) records.push({ name, ttl, type: 'PTR', target: readName(buf, at).labels });
      else if (type === 16) records.push({ name, ttl, type: 'TXT', txt: readTxt(data) });
      else if (type === 33 && len >= 7)
        records.push({ name, ttl, type: 'SRV', port: data.readUInt16BE(4), target: readName(buf, at + 6).labels });
    }
  } catch (err) {
    if (!(err instanceof Malformed)) throw err;
  }
  return packet;
}

/** Builds a query for PTR records. `unicast` asks for the answer to come straight back to us. */
export function buildQuery(names: string[], unicast: boolean): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(names.length, 4);
  const parts: Buffer[] = [header];
  for (const name of names) {
    for (const label of name.split('.')) {
      const bytes = Buffer.from(label, 'utf8').subarray(0, 63);
      parts.push(Buffer.from([bytes.length]), bytes);
    }
    parts.push(Buffer.from([0, 0, 12, unicast ? 0x80 : 0, 1]));
  }
  return Buffer.concat(parts);
}

export interface MdnsFacts {
  /** e.g. "_googlecast._tcp" */
  services: string[];
  hostname?: string;
  /** Display name with a preference rank; lower is better. */
  name?: { text: string; rank: number };
  model?: string;
  manufacturer?: string;
  /** HomeKit accessory category number. */
  homekitCategory?: number;
}

/** Services whose instance name is something the owner would recognise. */
const NAMED: Record<string, number> = {
  '_googlecast._tcp': 0, '_airplay._tcp': 1, '_androidtvremote2._tcp': 1, '_sonos._tcp': 1, '_raop._tcp': 2,
  '_companion-link._tcp': 2, '_ipp._tcp': 3, '_ipps._tcp': 3, '_printer._tcp': 3, '_pdl-datastream._tcp': 3,
  '_device-info._tcp': 3, '_smb._tcp': 4, '_afpovertcp._tcp': 4, '_hap._tcp': 4, '_workstation._tcp': 5,
};

const key = (labels: Labels): string => labels.join('.').toLowerCase();

function serviceType(labels: Labels): { type: string; instance?: string } | undefined {
  const i = labels.findIndex((l, n) => l.startsWith('_') && /^_(tcp|udp)$/i.test(labels[n + 1] ?? ''));
  if (i < 0) return undefined;
  const type = `${labels[i]}.${labels[i + 1]}`.toLowerCase();
  if (type === '_dns-sd._udp') return undefined;
  return { type, instance: i === 1 ? labels[0] : undefined };
}

/** Works out what a response says, per address. Records naming no in-packet address belong to the sender. */
export function readMdnsFacts(packet: DnsPacket, sender: string): Map<string, MdnsFacts> {
  const facts = new Map<string, MdnsFacts>();
  // Queries carry other devices' records as "known answers", so only responses say anything about the sender.
  if (!packet.response) return facts;
  const records = packet.records.filter((r) => r.ttl > 0);
  const addresses = new Map<string, string[]>();
  const targets = new Map<string, string>();
  for (const r of records) {
    if (r.type === 'A') addresses.set(key(r.name), [...(addresses.get(key(r.name)) ?? []), r.address]);
    else if (r.type === 'SRV') targets.set(key(r.name), key(r.target));
  }
  const of = (ip: string): MdnsFacts => {
    let f = facts.get(ip);
    if (!f) facts.set(ip, (f = { services: [] }));
    return f;
  };
  /** A sleep proxy answers for sleeping devices, so the sender is not always the owner. */
  const owner = (service: Labels): string => {
    const ips = addresses.get(targets.get(key(service)) ?? '');
    return !ips || ips.includes(sender) ? sender : ips[0];
  };

  for (const r of records) {
    if (r.type === 'A') {
      of(r.address).hostname ??= r.name.join('.');
      continue;
    }
    if (r.type === 'PTR' && key(r.name) === `${sender.split('.').reverse().join('.')}.in-addr.arpa`) {
      of(sender).hostname ??= r.target.join('.');
      continue;
    }
    if (r.type === 'AAAA') continue;
    const labels = r.type === 'PTR' ? r.target : r.name;
    const service = serviceType(labels);
    if (!service) continue;
    const { type, instance } = service;
    const f = of(owner(labels));
    if (!f.services.includes(type) && f.services.length < 64) f.services.push(type);

    const offer = (text: string | undefined, rank: number): void => {
      if (text && (!f.name || rank < f.name.rank)) f.name = { text, rank };
    };
    // "A1B2C3D4E5F6@Kitchen" (AirPlay audio, Sonos) and "nas [00:11:22:33:44:55]" (Linux).
    if (instance && type in NAMED && type !== '_googlecast._tcp')
      offer(instance.replace(/^[^@]*@/, '').replace(/\s*\[[^\]]*\]$/, ''), NAMED[type]);
    if (r.type !== 'TXT') continue;
    const { txt } = r;
    if (type === '_googlecast._tcp') offer(txt.fn, 0);
    // "am" is AirPlay's model key, "md" Cast's and HomeKit's, "ty" the printing protocols'.
    f.model ??= (/^_(ipps?|printer|pdl-datastream)\./.test(type) ? txt.ty : txt.model || txt.am || txt.md || txt.rpmd) || undefined;
    f.manufacturer ??= txt.manufacturer || txt.usb_mfg || undefined;
    if (type.startsWith('_hap.') && /^\d{1,3}$/.test(txt.ci ?? '')) f.homekitCategory = Number(txt.ci);
  }
  return facts;
}
