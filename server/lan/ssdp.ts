/** SSDP (UPnP discovery): message parsing and the guarded fetch of a device's own description. */
import http from 'node:http';
import { cleanText } from './net.ts';

export const SSDP_GROUP = '239.255.255.250';
export const SSDP_PORT = 1900;

const MAX_BODY = 64 * 1024;
const FETCH_MS = 2000;

export const buildSearch = (): Buffer =>
  Buffer.from(
    `M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_GROUP}:${SSDP_PORT}\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ssdp:all\r\n\r\n`,
  );

export interface SsdpMessage {
  kind: 'announce' | 'search' | 'goodbye';
  /** Notification or search target, e.g. "urn:schemas-upnp-org:device:MediaRenderer:1". */
  target?: string;
  location?: string;
  server?: string;
}

export function parseSsdp(buf: Buffer): SsdpMessage | undefined {
  const lines = buf.toString('utf8', 0, 4096).split(/\r?\n/, 64);
  const first = lines[0];
  if (/^M-SEARCH /i.test(first)) return { kind: 'search' };
  if (!/^(NOTIFY \* HTTP\/1|HTTP\/1\.[01] 200)/i.test(first)) return undefined;
  const h = new Map<string, string>();
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon > 0) h.set(line.slice(0, colon).trim().toLowerCase(), cleanText(line.slice(colon + 1), 512));
  }
  return {
    kind: h.get('nts')?.toLowerCase() === 'ssdp:byebye' ? 'goodbye' : 'announce',
    target: (h.get('st') || h.get('nt'))?.slice(0, 128),
    location: h.get('location'),
    server: h.get('server')?.slice(0, 128),
  };
}

/** Only plain HTTP on the very address that sent the message, so nobody can point us at another machine. */
export function safeLocation(location: string, sender: string): URL | undefined {
  if (!URL.canParse(location)) return undefined;
  const url = new URL(location);
  return url.protocol === 'http:' && url.hostname === sender && !url.username && !url.password ? url : undefined;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (all, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()];
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

export interface Description {
  name?: string;
  manufacturer?: string;
  model?: string;
  deviceType?: string;
}

/** The first occurrence of each element belongs to the root device. */
export function parseDescription(xml: string): Description {
  const pick = (tag: string): string | undefined => {
    const m = new RegExp(`<${tag}(?:\\s[^<>]{0,200})?>([^<]{0,512})</${tag}>`, 'i').exec(xml);
    return (m && cleanText(decodeEntities(m[1]))) || undefined;
  };
  return {
    name: pick('friendlyName'),
    manufacturer: pick('manufacturer'),
    model: pick('modelName'),
    deviceType: pick('deviceType'),
  };
}

/** Never rejects. node:http does not follow redirects, and anything but a 200 is ignored. */
export function fetchDescription(url: URL, localAddress: string, signal: AbortSignal): Promise<Description | undefined> {
  return new Promise((resolve) => {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(FETCH_MS)]);
    const req = http.get(url, { localAddress, agent: false, signal: limit }, (res) => {
      if (res.statusCode !== 200) {
        res.destroy();
        return resolve(undefined);
      }
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = (): void => resolve(parseDescription(Buffer.concat(chunks).toString('utf8', 0, MAX_BODY)));
      res.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size >= MAX_BODY) {
          finish();
          res.destroy();
        }
      });
      res.on('end', finish);
      res.on('error', () => resolve(undefined));
    });
    req.on('error', () => resolve(undefined));
    req.on('close', () => resolve(undefined));
  });
}
