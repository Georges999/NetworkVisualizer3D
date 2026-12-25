/** The app's copy of what the collector knows, plus everything derived from it. */
import {
  HISTORY_FRAMES,
  type Activity, type App, type Away, type CaptureStatus, type Device, type Frame, type Geo, type Host, type Link, type Listener, type Memory,
  type ScanStatus, type Self, type ServerMessage, type Snapshot, type Trace,
} from '../../../shared/types.ts';
import { reach, type Reach } from './physics.ts';

/** Links stay in view this long after their last activity. */
export const RECENT_MS = 3 * 60_000;
/** Longer than the collector's own limit: it won't resend details it thinks we still have. */
const FORGET_MS = 40 * 60_000;

export type Rate = [down: number, up: number];
/** Traffic between two moments, link by link. */
export interface Summary {
  kind: 'span' | 'away';
  from: number;
  to: number;
  links: SummaryLink[];
  /** False when nothing is known about the time before, so nothing can be called new. */
  hasBefore: boolean;
  /** Part of the stretch had already dropped out of the history. */
  cut?: boolean;
}
export interface SummaryLink {
  id: string; app: string; ip: string; down: number; up: number;
  /** Not in contact earlier in the history */
  fresh: boolean;
  /** Bytes in each of SLOTS equal parts; empty when unknown */
  slots: number[];
}
export const SLOTS = 48;
const split = (id: string) => { const cut = id.lastIndexOf('|'); return { id, app: id.slice(0, cut), ip: id.slice(cut + 1) }; };

export interface Rates { links: Map<string, Rate>; apps: Map<string, Rate>; hosts: Map<string, Rate>; total: Rate }

export class Model {
  started = 0;
  self: Self = { hostname: '', os: '', ip: '', geo: { lat: 30, lon: 0 }, geoFrom: 'timezone' };
  capture: CaptureStatus = { mode: 'packets', dropped: 0 };
  scan: ScanStatus = { running: false, done: 0, total: 0 };
  apps = new Map<string, App>();
  hosts = new Map<string, Host>();
  links = new Map<string, Link>();
  devices: Device[] = [];
  listeners: Listener[] = [];
  traces = new Map<string, Trace>();
  frames: Frame[] = [];
  /** Samples that have dropped off the front, so positions in time stay stable. */
  dropped = 0;
  demo = false;
  away?: Away;
  memory?: Memory;
  private rtts = new Map<string, number>();

  apply(m: ServerMessage) {
    switch (m.type) {
      case 'hello': {
        const s = m.snapshot;
        this.started = s.started;
        this.self = s.self; this.capture = s.capture; this.scan = s.scan;
        this.devices = s.devices; this.listeners = s.listeners;
        this.apps = new Map(s.apps.map((a) => [a.id, a]));
        this.hosts = new Map(s.hosts.map((h) => [h.ip, h]));
        this.links = new Map();
        this.rtts.clear();
        this.traces.clear();
        s.links.forEach((l) => this.addLink(l));
        this.frames = m.history;
        this.dropped = 0;
        this.demo = s.demo;
        this.away = s.away;
        this.memory = s.memory;
        break;
      }
      case 'tick':
        m.apps?.forEach((a) => this.apps.set(a.id, a));
        m.hosts?.forEach((h) => this.hosts.set(h.ip, h));
        m.links?.forEach((l) => this.addLink(l));
        if (m.capture) this.capture = m.capture;
        this.frames.push(m.frame);
        if (this.frames.length > HISTORY_FRAMES) { this.frames.shift(); this.dropped++; }
        if ((this.dropped + this.frames.length) % 120 === 0) this.forget(m.frame.t);
        break;
      case 'devices': this.devices = m.devices; this.scan = m.scan; break;
      case 'listeners': this.listeners = m.listeners; break;
      case 'away': this.away = m.away; break;
      case 'memory': this.memory = m.memory; break;
      case 'self': this.self = m.self; break;
      case 'trace': this.traces.set(m.trace.ip, m.trace); break;
    }
  }

  private addLink(l: Link) {
    this.links.set(l.id, l);
    if (l.rtt !== undefined) this.rtts.set(l.ip, Math.min(l.rtt, this.rtts.get(l.ip) ?? Infinity));
  }

  private forget(now: number) {
    for (const l of this.links.values()) if (!l.open && now - l.last > FORGET_MS) this.links.delete(l.id);
    // A long absence's report may refer to hosts that went quiet hours ago.
    const used = new Set([...this.links.values()].map((l) => l.ip).concat(Object.keys(this.away?.links ?? {}).map((id) => split(id).ip)));
    for (const ip of this.hosts.keys()) if (!used.has(ip)) { this.hosts.delete(ip); this.rtts.delete(ip); }
  }

  /** Fastest reply seen from a host, across all apps. */
  rtt(ip: string): number | undefined { return this.rtts.get(ip); }

  /** How believable a host's looked-up location is. */
  reach(ip: string): Reach | undefined {
    const geo = this.hosts.get(ip)?.geo;
    return geo && reach(this.self.geo, geo, this.rtts.get(ip));
  }

  /** Every link with its totals as they stood at frame `i`. */
  allLinksAt(i: number): Link[] {
    const now = this.frames[i];
    if (!now || i >= this.frames.length - 1) return [...this.links.values()];
    const later = new Map<string, Rate>(), last = new Map<string, number>();
    this.frames.forEach((f, k) => {
      for (const id in f.act) {
        if (k <= i) { last.set(id, f.t); continue; }
        const v = later.get(id) ?? [0, 0];
        v[0] += f.act[id][0]; v[1] += f.act[id][1];
        later.set(id, v);
      }
    });
    const open = new Set(now.open);
    return [...this.links.values()].filter((l) => l.first <= now.t || last.has(l.id) || open.has(l.id)).map((l) => {
      const [down, up] = later.get(l.id) ?? [0, 0];
      return { ...l, down: Math.max(0, l.down - down), up: Math.max(0, l.up - up), last: last.get(l.id) ?? Math.min(l.first, now.t), open: open.has(l.id) ? Math.max(1, l.open) : 0 };
    });
  }

  /** The ones in view at frame `i`: open, or active shortly before. */
  linksAt(i: number, all = this.allLinksAt(i)): Link[] {
    const t = this.frames[i]?.t ?? Date.now();
    return all.filter((l) => l.open || t - l.last < RECENT_MS);
  }

  /** Bytes per second around frame `i`, averaged over the last few samples. */
  ratesAt(i: number): Rates {
    const r: Rates = { links: new Map(), apps: new Map(), hosts: new Map(), total: [0, 0] };
    const frames = this.frames.slice(Math.max(0, i - 3), i + 1);
    const seconds = frames.reduce((s, f) => s + f.dt, 0) / 1000 || 1;
    const add = (m: Map<string, Rate>, k: string, a: Activity) => {
      const v = m.get(k) ?? [0, 0];
      v[0] += a[0] / seconds; v[1] += a[1] / seconds;
      m.set(k, v);
    };
    for (const f of frames)
      for (const id in f.act) {
        const a = f.act[id], cut = id.lastIndexOf('|');
        add(r.links, id, a); add(r.apps, id.slice(0, cut), a); add(r.hosts, id.slice(cut + 1), a);
        r.total[0] += a[0] / seconds; r.total[1] += a[1] / seconds;
      }
    return r;
  }

  /** What moved after `from`, up to and including `to`. */
  span(a: number, b: number): Summary {
    const first = this.frames[0]?.t ?? 0, from = Math.max(first, Math.min(a, b)), to = Math.max(a, b, from + 1);
    const before = new Set<string>(), links = new Map<string, SummaryLink>();
    for (const f of this.frames) {
      if (f.t > to) break;
      if (f.t <= from) { for (const id in f.act) before.add(id); f.open.forEach((id) => before.add(id)); continue; }
      for (const id in f.act) {
        const [down, up] = f.act[id];
        let l = links.get(id);
        if (!l) links.set(id, (l = { ...split(id), down: 0, up: 0, fresh: !before.has(id), slots: Array(SLOTS).fill(0) }));
        l.down += down; l.up += up;
        l.slots[Math.min(SLOTS - 1, Math.floor(((f.t - from) / (to - from)) * SLOTS))] += down + up;
      }
    }
    return { kind: 'span', from, to, cut: from - Math.min(a, b) > 2000, hasBefore: from - first >= 10_000, links: [...links.values()].filter((l) => l.app !== 'nv3d') };
  }

  awaySummary(): Summary | null {
    const a = this.away;
    return a ? { kind: 'away', from: a.from, to: a.to, hasBefore: false, links: Object.entries(a.links).map(([id, [down, up]]) => ({ ...split(id), down, up, fresh: false, slots: [] })) } : null;
  }

  appByName(name: string): App | undefined {
    for (const a of this.apps.values()) if (a.name === name) return a;
  }

  hostName(ip: string): string {
    const h = this.hosts.get(ip);
    if (h?.name && !(h.nameFrom === 'ptr' && isMachineName(h.name, ip))) return h.name;
    return h?.org ?? h?.name ?? this.devices.find((d) => d.ip === ip)?.name ?? ip;
  }

  toHello(): Extract<ServerMessage, { type: 'hello' }> {
    const snapshot: Snapshot = {
      t: this.frames.at(-1)?.t ?? Date.now(), started: this.started, demo: this.demo, self: this.self, capture: this.capture,
      apps: [...this.apps.values()], hosts: [...this.hosts.values()], links: [...this.links.values()],
      devices: this.devices, listeners: this.listeners, scan: this.scan, away: this.away,
    };
    return { type: 'hello', snapshot, history: this.frames };
  }
}

/** Reverse names such as "165.66.149.34.bc.example.com" only repeat the address. */
export function isMachineName(name: string, ip: string): boolean {
  const parts = ip.split('.');
  return parts.length === 4 ? parts.filter((p) => new RegExp(`(^|\\D)0*${p}(\\D|$)`).test(name)).length >= 3 : /\d{3,}|(-[0-9a-f]+){3}/.test(name) || name.endsWith('.1e100.net');
}

export function place(g?: Geo): string {
  return [g?.city, g?.country].filter(Boolean).join(', ');
}
