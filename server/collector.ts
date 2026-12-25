/** Combines packets, sockets, processes and lookups into one picture, and reports changes. */
import { reverse } from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces, platform, release } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  HISTORY_FRAMES, TICK_MS,
  type Activity, type App, type CaptureStatus, type Frame, type Geo, type Host, type Link, type Listener, type NameSource,
  type Self, type ServerMessage, type Snapshot, type Trace,
} from '../shared/types.ts';
import { hostKind, isLoopback } from '../shared/ip.ts';
import { isPlaintext, knownService, serviceName } from '../shared/services.ts';
import { TCP, UDP } from './capture/packet.ts';
import type { FlowReport, WorkerMessage } from './capture/worker.ts';
import { locate, timezoneGeo } from './geo.ts';
import { LanDiscovery } from './lan/index.ts';
import { readDnsCache } from './os/dns-cache.ts';
import { ping, trace } from './os/icmp.ts';
import { Processes } from './os/processes.ts';
import { currentRoute, type Route } from './os/route.ts';
import { listSockets, type Socket } from './os/sockets.ts';
import { CACHE_DIR } from './paths.ts';
import { queue } from './queue.ts';
import { Memory } from './memory.ts';
import { AwayWatch } from './away.ts';
import { idleMs } from './os/idle.ts';

const HOME_FILE = path.join(CACHE_DIR, 'home.json');
/** Wait this long for the owner of new traffic to show up in the socket list. */
const OWNER_GRACE_MS = 1500;
/** Longer when the process is known and only its name is missing. */
const NAME_GRACE_MS = 8000;
/** UDP has no connections; treat a flow as open while it is this fresh. */
const UDP_OPEN_MS = 10_000;
const LINK_KEEP_MS = 30 * 60_000;
const MAX_LINKS = 3000, MAX_FLOWS = 20_000;
const MAX_TRACES = 3;
const NAME_RANK: Record<NameSource, number> = { ptr: 0, cache: 1, dns: 2, lan: 3, tls: 4, quic: 4 };

interface Flow {
  proto: 'tcp' | 'udp' | 'other';
  rip: string; lport: number; rport: number; lip: string;
  first: number; last: number;
  /** This computer has sent something, so it isn't just someone knocking. */
  sent?: boolean;
  link?: Link;
  pending: Activity;
  rtt?: number;
}

export class Collector extends EventEmitter<{ message: [ServerMessage] }> {
  private readonly started = Date.now();
  private worker?: Worker;
  private route: Route | null = null;
  private capture: CaptureStatus = { mode: 'connections', reason: 'Starting', dropped: 0 };
  private self: Self = { hostname: hostname(), os: osName(), ip: '', geo: timezoneGeo(), geoFrom: 'timezone' };
  private hosts = new Map<string, Host>();
  private links = new Map<string, Link>();
  private flows = new Map<string, Flow>();
  private services: Listener[] = [];
  private history: Frame[] = [];
  private owners = { tcp: new Map<string, Socket>(), udp: new Map<string, Socket>() };
  private act: Record<string, Activity> = {};
  private changed = { apps: new Set<App>(), hosts: new Set<Host>(), links: new Set<Link>(), capture: false };
  private timers: NodeJS.Timeout[] = [];
  private lastTick = Date.now();
  private tracing = new Set<string>();
  private lan = new LanDiscovery();
  private processes = new Processes((a) => { this.changed.apps.add(a); });
  private away = new AwayWatch();
  private memory = new Memory();
  private polling = false;
  private restartAt = 0;
  private probingUntil = 0;

  async start() {
    this.lan.on('change', () => {
      const found = this.lan.devices(), router = found.find((d) => d.gateway)?.mac;
      for (const d of found) if (d.mac && !d.self) this.memory.meet(d.mac, router, Date.now());
      this.sendDevices();
    });
    for (const { ip, name } of await readDnsCache()) this.cachedNames.set(ip, name);
    await this.checkRoute();
    await this.pollSockets();
    this.lan.start();
    this.every(TICK_MS, () => this.tick());
    // Often, because a short connection leaves the table (and loses its owner) as soon as it closes.
    this.every(100, () => this.pollSockets());
    this.every(5000, () => this.checkRoute());
    this.every(30_000, () => { this.prune(); this.memory.save(); this.sendMemory(); });
  }

  stop() {
    this.timers.forEach(clearInterval);
    this.worker?.postMessage('stop');
    this.lan.stop();
    this.memory.save();
  }

  /** Found devices, under the names given by the user where there are any. */
  private devices() {
    return this.lan.devices().map((d) => { const name = this.memory.nickname(d.mac); return name ? { ...d, name, renamed: true } : d; });
  }
  private sendDevices() {
    const devices = this.devices();
    for (const d of devices) if (d.name) this.setName(d.ip, d.name, 'lan');
    this.send({ type: 'devices', devices, scan: this.lan.status() });
  }
  private sendMemory() { this.send({ type: 'memory', memory: this.memory.view() }); }

  rename(mac: string, name: string) {
    if (!this.lan.devices().some((d) => d.mac === mac)) return;
    this.memory.rename(mac, name.replace(/\s+/g, ' ').trim().slice(0, 40));
    for (const d of this.devices()) {
      const h = this.hosts.get(d.ip);
      if (d.mac !== mac || d.name || h?.nameFrom !== 'lan') continue;
      delete h.name;
      delete h.nameFrom;
      this.changed.hosts.add(h);
    }
    this.sendDevices();
  }
  remember(on: boolean) { this.memory.forget(on); this.sendMemory(); }
  forget() { this.memory.forget(); this.sendMemory(); }

  private cachedNames = new Map<string, string>();

  private every(ms: number, fn: () => unknown) {
    this.timers.push(setInterval(async () => {
      try { await fn(); } catch (e) { console.error('collector:', (e as Error).message); }
    }, ms));
  }

  private send(m: ServerMessage) { this.emit('message', m); }

  // --- Network path and capture

  private async checkRoute() {
    const r = await currentRoute();
    const moved = r?.ip !== this.route?.ip || r?.gateway !== this.route?.gateway;
    if (moved) {
      this.route = r;
      this.self = { ...this.self, ip: r?.ip ?? '', gateway: r?.gateway, prefix: r?.prefix };
      if (r) this.lan.setNetwork({ ...r, hostname: hostname() });
      this.startCapture();
      this.send({ type: 'self', self: this.self });
      void this.findHome();
    } else if (this.capture.mode === 'connections' && r && Date.now() > this.restartAt) this.startCapture();
  }

  private startCapture() {
    this.worker?.postMessage('stop');
    this.worker = undefined;
    this.restartAt = Date.now() + 30_000;
    if (!this.route) return this.setCapture({ mode: 'connections', reason: 'No network connection', dropped: 0 });
    const w = new Worker(new URL('./capture/worker.ts', import.meta.url), { workerData: { ip: this.route.ip } });
    this.worker = w;
    const failed = (reason: string) => {
      if (this.worker !== w) return;
      this.worker = undefined;
      this.setCapture({ mode: 'connections', reason, dropped: 0 });
    };
    w.on('message', (m: WorkerMessage) => {
      if (this.worker !== w) return;
      if (m.type === 'error') return failed(m.reason);
      if (m.type === 'ready') return this.setCapture({ mode: 'packets', adapter: m.adapter, dropped: 0 });
      if (m.type !== 'flows') return; // Node's watch mode sends messages of its own here.
      if (m.dropped !== this.capture.dropped) this.setCapture({ ...this.capture, dropped: m.dropped });
      for (const n of m.names) this.setName(n.ip, n.name, n.from);
      for (const n of m.neighbors) this.lan.noteNeighbor(n.ip, n.mac);
      for (const f of m.flows) this.addTraffic(f);
    });
    w.on('error', (e) => failed((e as Error).message));
  }

  private setCapture(c: CaptureStatus) {
    this.capture = c;
    this.changed.capture = true;
  }

  // --- Flows → links

  /** Undefined when there are already too many. */
  private flow(proto: Flow['proto'], lip: string, lport: number, rip: string, rport: number): Flow | undefined {
    const key = `${proto}|${lip}|${lport}|${rip}|${rport}`;
    let f = this.flows.get(key);
    if (!f && this.flows.size >= MAX_FLOWS) return;
    if (!f) this.flows.set(key, (f = { proto, lip, lport, rip, rport, first: Date.now(), last: 0, pending: [0, 0, 0, 0] }));
    return f;
  }

  private addTraffic(r: FlowReport) {
    if (isLoopback(r.rip)) return;
    // Replies to our own pings and traces come from routers all over; they aren't the user's traffic.
    if (r.proto !== TCP && r.proto !== UDP && Date.now() < this.probingUntil) return;
    const f = this.flow(r.proto === TCP ? 'tcp' : r.proto === UDP ? 'udp' : 'other', r.lip, r.lport, r.rip, r.rport);
    if (!f) return;
    f.last = Date.now();
    f.sent ||= r.pu > 0;
    f.pending[0] += r.down; f.pending[1] += r.up; f.pending[2] += r.pd; f.pending[3] += r.pu;
    if (r.rtt) f.rtt = r.rtt;
    this.settle(f);
  }

  /** Credits a flow's traffic to an app, once the app is known. */
  private settle(f: Flow) {
    // Links are dropped after long silence; traffic on an old connection starts a new one.
    if (f.link && this.links.get(f.link.id) !== f.link) f.link = undefined;
    f.link ??= this.assign(f);
    const l = f.link;
    if (!l) return;
    if (f.rtt !== undefined) {
      l.rtt = Math.min(l.rtt ?? Infinity, f.rtt);
      f.rtt = undefined;
    }
    const [down, up, pd, pu] = f.pending;
    if (!pd && !pu) return;
    l.down += down; l.up += up; l.last = f.last;
    const a = (this.act[l.id] ??= [0, 0, 0, 0]);
    a[0] += down; a[1] += up; a[2] += pd; a[3] += pu;
    f.pending = [0, 0, 0, 0];
    this.changed.links.add(l);
  }

  private assign(f: Flow): Link | undefined {
    // Unanswered packets from outside aren't connections.
    if (f.proto !== 'tcp' && !f.sent) return;
    const s = this.owner(f);
    let app = s && s.pid > 0 ? this.processes.resolve(s.pid, s.exe) : undefined;
    if (!app) {
      if (f.proto !== 'other' && Date.now() - f.first < (s ? NAME_GRACE_MS : OWNER_GRACE_MS)) return;
      app = this.processes.unknown(f.rport);
    }
    // On a connection someone else opened, the meaningful port is ours.
    const port = f.proto !== 'other' && knownService(f.lport) && !knownService(f.rport) ? f.lport : f.rport;
    const id = `${app}|${f.rip}`;
    let l = this.links.get(id);
    if (!l) {
      if (this.links.size >= MAX_LINKS) return;
      const now = Date.now();
      l = { id, app, ip: f.rip, proto: f.proto, ports: [], service: serviceName(f.proto, port), open: 0, down: 0, up: 0, first: f.first, last: now };
      this.links.set(id, l);
      this.addHost(f.rip);
    }
    if (l.proto !== f.proto) l.proto = 'mixed';
    if (l.ports[0] !== port) {
      l.ports = [port, ...l.ports.filter((p) => p !== port)].slice(0, 8);
      l.service = serviceName(f.proto, port);
    }
    l.plaintext = l.plaintext || isPlaintext(f.proto, port) || undefined;
    this.changed.links.add(l);
    return l;
  }

  private owner(f: Flow): Socket | undefined {
    const { tcp, udp } = this.owners;
    if (f.proto === 'tcp') return tcp.get(`${f.lip}|${f.lport}|${f.rip}|${f.rport}`) ?? tcp.get(`${f.lport}`);
    if (f.proto === 'udp') return udp.get(`${f.lip}|${f.lport}`) ?? udp.get(`${f.lport}`);
  }

  private async pollSockets() {
    if (this.polling) return;
    this.polling = true;
    try {
      const sockets = await listSockets();
      const tcp = new Map<string, Socket>(), udp = new Map<string, Socket>();
      const open = new Map<Link, number>();
      const now = Date.now();
      for (const s of sockets) {
        // Look the process up now: it may be gone by the time its traffic is counted.
        if (s.pid > 0) this.processes.resolve(s.pid, s.exe);
        if (s.proto === 'udp') {
          udp.set(`${s.lip}|${s.lport}`, s);
          if (!udp.has(`${s.lport}`)) udp.set(`${s.lport}`, s);
        } else if (s.pid > 0) {
          if (s.state === 'listen') tcp.set(`${s.lport}`, s);
          else tcp.set(`${s.lip}|${s.lport}|${s.rip}|${s.rport}`, s);
        }
      }
      // A socket that closed since the last poll may still have unclaimed traffic.
      for (const [k, s] of this.owners.tcp) if (!tcp.has(k) && k.includes('|') && !gone.has(s)) { gone.add(s); tcp.set(k, s); }
      this.owners = { tcp, udp };
      for (const s of sockets) {
        if (s.proto !== 'tcp' || s.state !== 'open' || !s.rip || isLoopback(s.rip) || s.rip === s.lip) continue;
        const f = this.flow('tcp', s.lip, s.lport, s.rip, s.rport);
        if (!f) continue;
        f.last ||= now;
        // The owner's name can turn up after its traffic was filed under "Unidentified".
        if (f.link?.app === 'unidentified' && this.processes.resolve(s.pid, s.exe)) f.link = undefined;
        this.settle(f);
        if (f.link) open.set(f.link, (open.get(f.link) ?? 0) + 1);
      }
      for (const f of this.flows.values()) {
        if (!f.link) this.settle(f);
        if (f.proto !== 'tcp' && f.link && now - f.last < UDP_OPEN_MS) open.set(f.link, (open.get(f.link) ?? 0) + 1);
      }
      for (const l of this.links.values()) {
        const n = open.get(l) ?? 0;
        if (this.capture.mode === 'connections' && n) l.last = now;
        if (n !== l.open) {
          if (!n) l.last = now;
          l.open = n; this.changed.links.add(l); }
      }
      this.updateListeners(sockets);
    } finally {
      this.polling = false;
    }
  }

  private updateListeners(sockets: Socket[]) {
    const seen = new Map<string, Listener>();
    for (const s of sockets) {
      // UDP sockets are mostly outgoing; only well-known ports are really services.
      if (s.state !== 'listen' || (s.proto === 'udp' && (!knownService(s.lport) || s.lport === 443))) continue;
      const app = this.processes.resolve(s.pid, s.exe);
      if (!app) continue;
      const exposed = !isLoopback(s.lip);
      const key = `${s.proto}|${s.lport}|${app}`;
      const old = seen.get(key);
      if (old) old.exposed ||= exposed;
      else seen.set(key, { proto: s.proto, port: s.lport, address: s.lip, app, exposed, service: knownService(s.lport) });
    }
    const next = [...seen.values()].sort((a, b) => a.port - b.port || a.app.localeCompare(b.app));
    if (JSON.stringify(next) === JSON.stringify(this.services)) return;
    this.services = next;
    this.send({ type: 'listeners', listeners: next });
  }

  // --- Hosts

  private addHost(ip: string) {
    if (this.hosts.has(ip)) return;
    const kind = hostKind(ip, this.route?.gateway);
    const h: Host = { ip, kind, ...(kind === 'internet' ? locate(ip) : {}) };
    this.hosts.set(ip, h);
    this.changed.hosts.add(h);
    const cached = this.cachedNames.get(ip);
    if (cached) this.setName(ip, cached, 'cache');
    const early = this.earlyNames.get(ip);
    if (early) this.setName(ip, early.name, early.from);
    // Ask for a reverse name only when nothing better turned up.
    if (kind === 'internet')
      setTimeout(() => {
        if (this.hosts.get(ip) !== h) return;
        // Connections older than the collector have no handshake to time, so time one ping instead.
        const links = [...this.links.values()].filter((l) => l.ip === ip);
        if (links.length && links.every((l) => l.rtt === undefined))
          this.pings(() => this.probed(ping(ip)).then((rtt) => {
            if (rtt !== undefined) for (const l of links) { l.rtt ??= rtt; this.changed.links.add(l); }
          }));
        if (!h.name) this.lookups(() => reverse(ip).then((n) => { if (n[0]) this.setName(ip, n[0], 'ptr'); }));
      }, 5000).unref();
  }

  /** A DNS answer usually arrives before the first packet to that host. */
  private earlyNames = new Map<string, { name: string; from: NameSource }>();

  private setName(ip: string, name: string, from: NameSource) {
    const h = this.hosts.get(ip);
    if (!h) {
      if (this.earlyNames.size > 5000) this.earlyNames.clear();
      this.earlyNames.set(ip, { name, from });
      return;
    }
    if (h.nameFrom && NAME_RANK[from] < NAME_RANK[h.nameFrom]) return;
    if (h.name === name) return;
    h.name = name;
    h.nameFrom = from;
    this.changed.hosts.add(h);
  }

  // --- Output

  private tick() {
    const now = Date.now();
    const frame: Frame = {
      t: now, dt: Math.max(1, now - this.lastTick), act: this.act,
      open: [...this.links.values()].filter((l) => l.open).map((l) => l.id),
    };
    this.lastTick = now;
    this.act = {};
    this.history.push(frame);
    if (this.history.length > HISTORY_FRAMES) this.history.shift();
    this.memory.count(frame.act, now, (id) => ({ name: this.processes.apps.get(id)?.name ?? id, final: this.processes.named(id) }), (ip) => this.hosts.get(ip)?.org);
    const away = this.capture.mode === 'packets' && this.away.sample(frame, idleMs(), this.history);
    if (away) {
      // Pages may have dropped hosts that were quiet for long.
      for (const ip of this.away.hosts()) { const h = this.hosts.get(ip); if (h) this.changed.hosts.add(h); }
      this.send({ type: 'away', away });
    }
    const c = this.changed;
    this.changed = { apps: new Set(), hosts: new Set(), links: new Set(), capture: false };
    this.send({
      type: 'tick', frame,
      ...(c.apps.size && { apps: [...c.apps] }),
      ...(c.hosts.size && { hosts: [...c.hosts] }),
      ...(c.links.size && { links: [...c.links] }),
      ...(c.capture && { capture: this.capture }),
    });
  }

  private prune() {
    const now = Date.now();
    for (const [k, f] of this.flows) if (now - f.last > 60_000 && !(f.proto === 'tcp' && this.owners.tcp.has(k.slice(4)))) this.flows.delete(k);
    const idle = [...this.links.values()].filter((l) => !l.open).sort((a, b) => a.last - b.last);
    for (const l of idle) {
      if (now - l.last < LINK_KEEP_MS && this.links.size <= MAX_LINKS) break;
      this.links.delete(l.id);
    }
    const used = new Set([...[...this.links.values()].map((l) => l.ip), ...this.away.hosts()]);
    for (const ip of this.hosts.keys()) if (!used.has(ip)) this.hosts.delete(ip);
  }

  snapshot(): Snapshot {
    return {
      t: Date.now(), started: this.started, demo: false, self: this.self, capture: this.capture,
      apps: [...this.processes.apps.values()], hosts: [...this.hosts.values()], links: [...this.links.values()],
      devices: this.devices(), listeners: this.services, scan: this.lan.status(), away: this.away.last, memory: this.memory.view(),
    };
  }

  hello(): ServerMessage { return { type: 'hello', snapshot: this.snapshot(), history: this.history }; }

  // --- Requests from the app

  scan() { void this.lan.scan().catch((e) => console.error('scan:', e.message)); }

  async trace(ip: string) {
    // Only follow routes to hosts already on screen, so a page can't aim probes elsewhere.
    if (!this.hosts.has(ip) || this.tracing.has(ip) || this.tracing.size >= MAX_TRACES) return;
    this.tracing.add(ip);
    const t: Trace = { ip, hops: [], done: false, reached: false };
    const push = () => this.send({ type: 'trace', trace: { ...t, hops: [...t.hops].sort((a, b) => a.ttl - b.ttl) } });
    push();
    try {
      const names: Promise<unknown>[] = [];
      t.reached = await this.probed(trace(ip, (h) => {
        const hop = { ttl: h.ttl, ip: h.ip, rtt: h.rtt, ...(h.ip && hostKind(h.ip) === 'internet' ? pickHop(h.ip) : {}) } as Trace['hops'][0];
        t.hops.push(hop);
        if (h.ip) names.push(reverse(h.ip).then((n) => { hop.name = n[0]; }, () => {}));
        push();
      }));
      await Promise.race([Promise.all(names), new Promise((r) => setTimeout(r, 2000))]);
    } catch (e) {
      t.error = (e as Error).message;
    }
    t.done = true;
    this.tracing.delete(ip);
    push();
  }

  /** Marks a stretch of time in which ICMP traffic is our own. */
  private async probed<T>(work: Promise<T>): Promise<T> {
    this.probingUntil = Infinity;
    this.probes++;
    try { return await work; } finally { if (--this.probes === 0) this.probingUntil = Date.now() + 1500; }
  }
  private probes = 0;
  /** Each ping holds one of Node's few worker threads, so only two run at once. */
  private pings = queue(2, 60);
  private lookups = queue(4, 300);

  /** Raised whenever the location is decided anew, so a slow earlier answer can't replace it. */
  private homeRound = 0;

  setHome(lat: number, lon: number) {
    this.homeRound++;
    writeFileSync(HOME_FILE, JSON.stringify({ lat, lon }));
    this.updateHome({ lat, lon }, 'manual');
  }

  clearHome() {
    rmSync(HOME_FILE, { force: true });
    void this.findHome();
  }

  private updateHome(geo: Geo, geoFrom: Self['geoFrom']) {
    this.self = { ...this.self, geo, geoFrom };
    this.send({ type: 'self', self: this.self });
  }

  /**
   * Works out roughly where this computer is without asking an outside service:
   * its own public IPv6 address, else the first public router on the way out.
   */
  private async findHome() {
    const round = ++this.homeRound;
    try {
      const { lat, lon } = JSON.parse(readFileSync(HOME_FILE, 'utf8'));
      return this.updateHome({ lat, lon }, 'manual');
    } catch { /* not set */ }
    if (!this.route) return;
    for (const a of networkInterfaces()[this.route.name] ?? []) {
      const geo = a.family === 'IPv6' && hostKind(a.address) === 'internet' && locate(a.address).geo;
      if (geo) return this.updateHome(geo, 'ipv6');
    }
    const hops: { ttl: number; geo: Geo }[] = [];
    try {
      await this.probed(trace('1.1.1.1', (h) => {
        const geo = h.ip && !h.reached && hostKind(h.ip) === 'internet' && locate(h.ip).geo;
        if (geo) hops.push({ ttl: h.ttl, geo });
      }, 8));
    } catch { /* keep the time zone guess */ }
    if (round !== this.homeRound) return;
    const first = hops.sort((a, b) => a.ttl - b.ttl)[0];
    if (first) this.updateHome(first.geo, 'route');
    else this.updateHome(timezoneGeo(), 'timezone');
  }
}

const gone = new WeakSet<Socket>();

function pickHop(ip: string) {
  const { geo, org } = locate(ip);
  return { geo, org };
}

function osName(): string {
  if (platform() === 'win32') return Number(release().split('.')[2]) >= 22000 ? 'Windows 11' : 'Windows 10';
  return platform() === 'darwin' ? 'macOS' : 'Linux';
}
