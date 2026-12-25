/** Reads recording files. They may come from anyone, so every field is rebuilt rather than trusted. */
import { HISTORY_FRAMES, type Activity, type App, type Away, type Device, type Frame, type Geo, type Host, type Link, type Listener, type ServerMessage } from '../../../shared/types.ts';

export type Hello = Extract<ServerMessage, { type: 'hello' }>;
const FORMAT = 'nv3d-recording';
const MAX_ITEMS = 5000;

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v.slice(0, 500) : undefined);
const num = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined);
const list = <T>(v: unknown, read: (r: Raw) => T | null): T[] => (Array.isArray(v) ? v.slice(0, MAX_ITEMS).flatMap((x) => read(obj(x)) ?? []) : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, 50).flatMap((x) => str(x) ?? []) : []);
const oneOf = <T extends string>(v: unknown, all: readonly T[], or: T): T => (all.includes(v as T) ? (v as T) : or);

function geo(v: unknown): Geo | undefined {
  const g = obj(v), lat = num(g.lat, -90, 90), lon = num(g.lon, -180, 180);
  return lat === undefined || lon === undefined ? undefined : { lat, lon, city: str(g.city), country: str(g.country), cc: str(g.cc) };
}

function away(v: unknown): Away | undefined {
  const a = obj(v), from = num(a.from), to = num(a.to);
  if (from === undefined || to === undefined || to <= from) return;
  const links: Away['links'] = {};
  for (const [id, b] of Object.entries(obj(a.links)).slice(0, MAX_ITEMS))
    if (Array.isArray(b) && id.includes('|') && id.length < 600) links[id] = [num(b[0]) ?? 0, num(b[1]) ?? 0];
  return { from, to, links };
}

export function writeRecording(hello: ServerMessage): string {
  return JSON.stringify({ format: FORMAT, version: 1, hello });
}

/**
 * A copy that is safer to share: no addresses, host names, device names, file paths or exact location.
 * App names, network operators, cities and amounts stay.
 */
export function redact(hello: Hello): Hello {
  const s = hello.snapshot, ips = new Map<string, string>();
  const ip = (real: string) => {
    let fake = ips.get(real);
    if (!fake) ips.set(real, (fake = `host-${ips.size + 1}`));
    return fake;
  };
  const link = (id: string) => { const cut = id.lastIndexOf('|'); return `${id.slice(0, cut)}|${ip(id.slice(cut + 1))}`; };
  // Reply times to known cities would give the location away again, so they go too.
  const coarse = (v: number) => Math.round(v / 5) * 5;
  return {
    type: 'hello',
    history: hello.history.map((f) => ({ ...f, act: Object.fromEntries(Object.entries(f.act).map(([id, a]) => [link(id), a])), open: f.open.map(link) })),
    snapshot: {
      t: s.t, started: s.started, demo: s.demo, scan: s.scan,
      self: { hostname: '', os: s.self.os, ip: ip(s.self.ip), geo: { lat: coarse(s.self.geo.lat), lon: coarse(s.self.geo.lon) }, geoFrom: 'timezone' },
      capture: { mode: s.capture.mode, dropped: s.capture.dropped },
      apps: s.apps.map(({ id, name, icon }) => ({ id, name, icon })),
      hosts: s.hosts.map((h) => ({ ip: ip(h.ip), kind: h.kind, geo: h.geo, asn: h.asn, org: h.org })),
      links: s.links.map(({ rtt: _, ...l }) => ({ ...l, id: link(l.id), ip: ip(l.ip) })),
      devices: s.devices.map((d) => ({ ip: ip(d.ip), type: d.type, evidence: [], services: [], first: d.first, last: d.last, online: d.online, self: d.self, gateway: d.gateway })),
      listeners: [],
    },
  };
}

/** Throws when the file isn't a usable recording. */
export function readRecording(text: string): Hello {
  const file = obj(JSON.parse(text)), hello = obj(file.hello), s = obj(hello.snapshot), self = obj(s.self), c = obj(s.capture);
  if (file.format !== FORMAT || !Array.isArray(hello.history) || !Array.isArray(s.links)) throw new Error('Not a recording');
  const history = hello.history.slice(-HISTORY_FRAMES).flatMap((x): Frame[] => {
    const f = obj(x), t = num(f.t);
    if (t === undefined) return [];
    const act: Record<string, Activity> = {};
    for (const [id, a] of Object.entries(obj(f.act)).slice(0, MAX_ITEMS))
      if (Array.isArray(a) && id.includes('|') && id.length < 600) act[id] = [0, 1, 2, 3].map((i) => num(a[i]) ?? 0) as unknown as Activity;
    return [{ t, dt: num(f.dt, 1, 3_600_000) ?? 500, act, open: Array.isArray(f.open) ? f.open.filter((o) => typeof o === 'string').slice(0, MAX_ITEMS) : [] }];
  });
  if (!history.length) throw new Error('Recording is empty');
  return {
    type: 'hello', history,
    snapshot: {
      t: history.at(-1)!.t, started: num(s.started) ?? 0, demo: s.demo === true,
      self: {
        hostname: str(self.hostname) ?? '', os: str(self.os) ?? '', ip: str(self.ip) ?? '', gateway: str(self.gateway), prefix: num(self.prefix, 0, 32),
        geo: geo(self.geo) ?? { lat: 0, lon: 0 }, geoFrom: oneOf(self.geoFrom, ['manual', 'route', 'ipv6', 'timezone', 'demo'] as const, 'timezone'),
      },
      capture: { mode: oneOf(c.mode, ['packets', 'connections'] as const, 'packets'), adapter: str(c.adapter), dropped: num(c.dropped) ?? 0 },
      scan: { running: false, done: 0, total: 0 },
      away: away(s.away),
      apps: list(s.apps, (a): App | null => {
        const id = str(a.id), icon = typeof a.icon === 'string' && /^data:image\/png;base64,[a-z0-9+/=]+$/i.test(a.icon) ? a.icon : undefined;
        return id ? { id, name: str(a.name) || id, exe: str(a.exe), path: str(a.path), icon } : null;
      }),
      hosts: list(s.hosts, (h): Host | null => {
        const ip = str(h.ip);
        return ip ? {
          ip, kind: oneOf(h.kind, ['internet', 'lan', 'gateway', 'multicast'] as const, 'internet'), name: str(h.name),
          nameFrom: str(h.name) ? oneOf(h.nameFrom, ['dns', 'tls', 'quic', 'cache', 'ptr', 'lan'] as const, 'dns') : undefined, geo: geo(h.geo), asn: num(h.asn), org: str(h.org),
        } : null;
      }),
      links: list(s.links, (l): Link | null => {
        const app = str(l.app), ip = str(l.ip);
        return app && ip ? {
          id: `${app}|${ip}`, app, ip, proto: oneOf(l.proto, ['tcp', 'udp', 'mixed', 'other'] as const, 'other'),
          ports: Array.isArray(l.ports) ? l.ports.slice(0, 8).flatMap((p) => num(p, 0, 65535) ?? []) : [], service: str(l.service) ?? '',
          open: num(l.open) ?? 0, down: num(l.down) ?? 0, up: num(l.up) ?? 0, rtt: num(l.rtt), first: num(l.first) ?? 0, last: num(l.last) ?? 0, plaintext: l.plaintext === true || undefined,
        } : null;
      }),
      devices: list(s.devices, (d): Device | null => {
        const ip = str(d.ip);
        return ip ? {
          ip, mac: str(d.mac), vendor: str(d.vendor), name: str(d.name), model: str(d.model),
          type: oneOf(d.type, ['router', 'computer', 'phone', 'tablet', 'tv', 'speaker', 'printer', 'camera', 'console', 'storage', 'iot', 'network', 'unknown'] as const, 'unknown'),
          evidence: strings(d.evidence), services: strings(d.services), first: num(d.first) ?? 0, last: num(d.last) ?? 0, online: d.online === true, rtt: num(d.rtt),
          self: d.self === true || undefined, gateway: d.gateway === true || undefined, privateMac: d.privateMac === true || undefined,
        } : null;
      }),
      listeners: list(s.listeners, (l): Listener | null => {
        const app = str(l.app), port = num(l.port, 0, 65535);
        return app && port !== undefined ? { proto: oneOf(l.proto, ['tcp', 'udp'] as const, 'tcp'), port, address: str(l.address) ?? '', app, exposed: l.exposed === true, service: str(l.service) } : null;
      }),
    },
  };
}
