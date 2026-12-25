/** Decides what each view shows and where. Pure: data in, node and edge lists out. */
import type { Device, Frame, Geo, Link } from '../../../shared/types.ts';
import { direction, offset, type Vec } from '../data/physics.ts';
import type { Model, Rates } from '../data/model.ts';
import { place } from '../data/model.ts';
import type { Selection, View } from '../data/store.ts';

/** `alt`: height above the ground, in globe radii */
export type Spot = { on: 'globe'; dir: Vec; alt?: number } | { on: 'space'; at: Vec };
export type NodeKind = 'self' | 'app' | 'host' | 'device' | 'gateway' | 'hop' | 'group';

export interface SceneNode {
  id: string;
  kind: NodeKind;
  spot: Spot;
  visible: boolean;
  /** 0–1, how much data it has moved relative to others */
  weight: number;
  label: string;
  sub?: string;
  icon?: string;
  deviceType?: Device['type'];
  select?: Selection;
  dim?: boolean;
}
export interface SceneEdge {
  id: string;
  from: string;
  /** A node, or the globe itself */
  to: string | 'globe';
  visible: boolean;
  style: 'link' | 'trunk' | 'spoke' | 'route';
}
export interface Scene {
  nodes: SceneNode[];
  edges: SceneEdge[];
  /** Everything outside the focus is dimmed. */
  focus: { nodes: Set<string>; edges: Set<string> } | null;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
export const MAX_LINKS = 500;

export const nodeId = {
  self: 'self', app: (id: string) => `a:${id}`, host: (ip: string) => `h:${ip}`, device: (ip: string) => `d:${ip}`, hop: (ttl: number) => `hop:${ttl}`,
};

const weigh = (bytes: number) => Math.min(1, Math.max(0, Math.log10(bytes + 1) - 2.5) / 6);

/** A stable number in [0, 1) for a string, so things don't move between updates. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/** Where a host is, or null when that is unknown or its listed location is impossible. */
export function hostPosition(m: Model, ip: string): Geo | null {
  const geo = m.hosts.get(ip)?.geo;
  return geo && m.reach(ip)!.possible ? geo : null;
}

const NEAR_ALT = 0.24;

export function buildScene(m: Model, view: View, links: Link[], sel: Selection): Scene {
  const nodes: SceneNode[] = [], edges: SceneEdge[] = [];
  const homeDir = direction(m.self.geo.lat, m.self.geo.lon);
  links = links.filter((l) => l.app !== 'nv3d' && m.hosts.get(l.ip)?.kind !== 'multicast');
  if (links.length > MAX_LINKS) links = [...links].sort((a, b) => b.last - a.last).slice(0, MAX_LINKS);

  // --- Apps: a sphere of programs around this computer, each with its hosts fanned out behind it
  const byApp = Map.groupBy(links, (l) => l.app);
  const total = (ls: Link[]) => ls.reduce((s, l) => s + l.down + l.up, 0);
  const apps = [...byApp].sort((a, b) => a[0].localeCompare(b[0]));
  const appSpot = new Map<string, Vec>(), hostSpot = new Map<string, Vec>();
  const biggest = new Map<string, Link>();
  for (const l of links) {
    const b = biggest.get(l.ip);
    if (!b || l.down + l.up > b.down + b.up) biggest.set(l.ip, l);
  }
  apps.forEach(([app], i) => {
    const y = apps.length === 1 ? 0 : 1 - (2 * (i + 0.5)) / apps.length, r = Math.sqrt(1 - y * y), a = i * GOLDEN;
    const d: Vec = [Math.cos(a) * r, y * 0.72, Math.sin(a) * r];
    const len = Math.hypot(...d), u = d.map((v) => v / len) as Vec;
    const reachOut = 3 + (i % 3) * 0.45;
    appSpot.set(app, u.map((v) => v * reachOut) as Vec);
    const own = byApp.get(app)!.filter((l) => biggest.get(l.ip) === l).sort((a, b) => a.ip.localeCompare(b.ip));
    const side = normalize(cross(u, Math.abs(u[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0])), up = cross(side, u);
    const spread = Math.min(1.9, 0.42 * Math.sqrt(own.length));
    own.forEach((l, k) => {
      const rr = own.length === 1 ? 0 : spread * Math.sqrt((k + 0.5) / own.length), t = k * GOLDEN;
      const out = reachOut + 2.1 - rr * rr * 0.22;
      hostSpot.set(l.ip, [0, 1, 2].map((n) => u[n] * out + side[n] * Math.cos(t) * rr + up[n] * Math.sin(t) * rr) as Vec);
    });
  });

  // --- Home network: the gateway in the middle, devices grouped by type around it
  const gateway = m.devices.find((d) => d.gateway);
  const ring = m.devices.filter((d) => !d.gateway).sort((a, b) => Number(b.online) - Number(a.online) || a.type.localeCompare(b.type) || hash(a.ip) - hash(b.ip));
  const deviceSpot = new Map<string, Vec>();
  const perRing = 16;
  ring.forEach((d, i) => {
    const row = Math.floor(i / perRing), n = Math.min(perRing, ring.length - row * perRing);
    const a = ((i % perRing) / n) * Math.PI * 2 + row * 0.2 + Math.PI / 2, r = 4.1 + row * 1.7;
    deviceSpot.set(d.ip, [Math.cos(a) * r, 0.12, Math.sin(a) * r]);
  });
  const selfDevice = m.devices.find((d) => d.self);
  const selfSpot: Spot = view === 'world' ? { on: 'globe', dir: homeDir } : { on: 'space', at: view === 'apps' ? [0, 0, 0] : (selfDevice && deviceSpot.get(selfDevice.ip)) ?? [4.1, 0.12, 0] };

  nodes.push({
    id: nodeId.self, kind: 'self', spot: selfSpot, visible: true, weight: 1, label: 'This computer',
    sub: view === 'world' ? place(m.self.geo) || undefined : m.self.hostname === 'demo' ? undefined : m.self.hostname,
    select: selfDevice && view === 'lan' ? { kind: 'device', id: selfDevice.ip } : undefined,
  });

  for (const [app, ls] of apps) {
    const a = m.apps.get(app);
    nodes.push({
      id: nodeId.app(app), kind: 'app', spot: view === 'apps' ? { on: 'space', at: appSpot.get(app)! } : selfSpot, visible: view === 'apps',
      weight: weigh(total(ls)), label: a?.name ?? app, icon: a?.icon, select: { kind: 'app', id: app },
    });
    edges.push({ id: `t:${app}`, from: nodeId.self, to: nodeId.app(app), visible: view === 'apps', style: 'trunk' });
  }

  // Hosts that answer too fast to be where they're listed are close by, but nobody knows where.
  // They hover over this computer instead of being pinned to a made-up place.
  const near = [...biggest.keys()].filter((ip) => m.hosts.get(ip)?.geo && !m.reach(ip)!.possible).sort((a, b) => hash(a) - hash(b));
  const nearSpot = new Map(near.map((ip, i): [string, Spot] => {
    const p = offset(m.self.geo, 110 * Math.sqrt(i + 0.6), i * GOLDEN);
    return [ip, { on: 'globe', dir: direction(p.lat, p.lon), alt: NEAR_ALT - i * 0.0008 }];
  }));
  if (near.length && view === 'world') {
    const p = offset(m.self.geo, 110 * Math.sqrt(near.length) + 60, Math.PI / 2);
    nodes.push({
      id: 'near', kind: 'group', spot: { on: 'globe', dir: direction(p.lat, p.lon), alt: NEAR_ALT }, visible: true, weight: 1,
      label: `${near.length} ${near.length === 1 ? 'server' : 'servers'} near you`, sub: 'Exact place unknown',
    });
  }

  for (const [ip, top] of biggest) {
    const h = m.hosts.get(ip), at = hostPosition(m, ip), mapped: Spot | undefined = at ? { on: 'globe', dir: direction(at.lat, at.lon) } : nearSpot.get(ip);
    const spot: Spot = view === 'apps' ? { on: 'space', at: hostSpot.get(ip)! } : mapped ?? { on: 'space', at: [0, 0, 0] };
    nodes.push({
      id: nodeId.host(ip), kind: 'host', spot, visible: view === 'apps' || (!!mapped && h?.kind === 'internet' && (view === 'world' || !!at)), weight: weigh(top.down + top.up),
      label: m.hostName(ip), sub: view === 'world' ? (m.reach(ip)?.possible === false ? 'Near you' : place(h?.geo)) : h?.org !== m.hostName(ip) ? h?.org : place(h?.geo) || undefined, select: { kind: 'host', id: ip },
    });
  }
  for (const l of links) {
    const internet = m.hosts.get(l.ip)?.kind === 'internet' && !!m.hosts.get(l.ip)?.geo;
    edges.push({ id: l.id, from: nodeId.app(l.app), to: nodeId.host(l.ip), visible: view === 'apps' || (view === 'world' && internet), style: 'link' });
  }

  for (const d of m.devices) {
    if (d.self) continue;
    const id = nodeId.device(d.ip);
    nodes.push({
      id, kind: d.gateway ? 'gateway' : 'device', visible: view === 'lan', weight: 0.5, dim: !d.online,
      spot: view === 'lan' ? { on: 'space', at: d.gateway ? [0, 0.12, 0] : deviceSpot.get(d.ip)! } : selfSpot,
      label: d.name ?? d.vendor ?? d.ip, sub: d.name ? d.vendor : d.vendor ? d.ip : undefined, deviceType: d.type, select: { kind: 'device', id: d.ip },
    });
    if (gateway && !d.gateway) edges.push({ id: `s:${d.ip}`, from: nodeId.device(gateway.ip), to: id, visible: view === 'lan' && d.online, style: 'spoke' });
    if (links.some((l) => l.ip === d.ip) && !d.gateway) edges.push({ id: `l:${d.ip}`, from: nodeId.self, to: id, visible: view === 'lan', style: 'link' });
  }
  if (gateway) {
    edges.push({ id: 'gw', from: nodeId.self, to: nodeId.device(gateway.ip), visible: view === 'lan', style: 'trunk' });
    edges.push({ id: 'net', from: nodeId.device(gateway.ip), to: 'globe', visible: view === 'lan', style: 'trunk' });
  }

  // --- A followed route
  const trace = sel?.kind === 'host' ? m.traces.get(sel.id) : undefined;
  const routeNodes: string[] = [], routeEdges: string[] = [];
  if (trace && view === 'world') {
    let prev = nodeId.self, prevDir = homeDir;
    for (const hop of trace.hops) {
      const end = hop.ip === trace.ip;
      // A destination of unknown place ends the line at the last router that has one.
      const at = end ? hostPosition(m, trace.ip) : hop.geo && plausible(m, hop.geo, hop.rtt) ? hop.geo : null;
      if (!at) continue;
      const dir = direction(at.lat, at.lon);
      // Several routers in one city read as a single stop.
      if (!end && dir[0] * prevDir[0] + dir[1] * prevDir[1] + dir[2] * prevDir[2] > 0.99995) continue;
      const id = end ? nodeId.host(trace.ip) : nodeId.hop(hop.ttl);
      if (!end) nodes.push({ id, kind: 'hop', spot: { on: 'globe', dir }, visible: true, weight: 0.3, label: hop.geo?.city ?? hop.org ?? hop.ip!, sub: `Stop ${hop.ttl}` + (hop.rtt !== undefined ? `, ${Math.round(hop.rtt)} ms` : ''), select: sel });
      edges.push({ id: `r:${hop.ttl}`, from: prev, to: id, visible: true, style: 'route' });
      routeNodes.push(id); routeEdges.push(`r:${hop.ttl}`);
      prev = id; prevDir = dir;
    }
  }

  let focus: Scene['focus'] = null;
  if (sel) {
    const ns = new Set([nodeId.self, ...routeNodes]), es = new Set(routeEdges);
    if (sel.kind === 'device') {
      ns.add(nodeId.device(sel.id)); es.add(`l:${sel.id}`); es.add(`s:${sel.id}`);
      if (sel.id === gateway?.ip) { es.add('gw'); es.add('net'); }
    }
    for (const l of links)
      if ((sel.kind === 'app' && l.app === sel.id) || (sel.kind !== 'app' && l.ip === sel.id)) {
        ns.add(nodeId.app(l.app)); ns.add(nodeId.host(l.ip)); ns.add(nodeId.device(l.ip));
        es.add(l.id); es.add(`t:${l.app}`); es.add(`l:${l.ip}`);
        if (m.hosts.get(l.ip)?.kind === 'internet') { es.add('gw'); es.add('net'); if (gateway) ns.add(nodeId.device(gateway.ip)); }
      }
    focus = { nodes: ns, edges: es };
  }
  return { nodes, edges, focus };
}

function plausible(m: Model, geo: Geo, rtt?: number): boolean {
  const a = direction(m.self.geo.lat, m.self.geo.lon), b = direction(geo.lat, geo.lon);
  const km = Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 6371;
  return rtt === undefined || km <= rtt * 100 + 400;
}

export type EdgeFlow = Map<string, { down: number; up: number; packetsDown: number; packetsUp: number }>;

/** Adds one frame's traffic up along the edges the current view draws. */
export function flowByEdge(m: Model, view: View, f: Frame, sel: Selection = null): EdgeFlow {
  const out: EdgeFlow = new Map();
  const add = (id: string, [down, up, pd, pu]: readonly number[]) => {
    const e = out.get(id) ?? { down: 0, up: 0, packetsDown: 0, packetsUp: 0 };
    e.down += down; e.up += up; e.packetsDown += pd; e.packetsUp += pu;
    out.set(id, e);
  };
  for (const id in f.act) {
    const cut = id.lastIndexOf('|'), app = id.slice(0, cut), ip = id.slice(cut + 1), kind = m.hosts.get(ip)?.kind;
    // The line to the router is shared; with something selected, show only its part.
    if (view === 'lan' && sel && kind !== 'lan' && sel.kind !== 'device' && sel.id !== (sel.kind === 'app' ? app : ip)) continue;
    if (view !== 'lan') { add(id, f.act[id]); add(`t:${app}`, f.act[id]); }
    else if (kind === 'internet') { add('gw', f.act[id]); add('net', f.act[id]); }
    else if (kind === 'gateway') add('gw', f.act[id]);
    else add(`l:${ip}`, f.act[id]);
  }
  return out;
}

/** Rate of an edge, for its steady brightness. */
export function edgeRate(id: string, r: Rates, sel: Selection = null): number {
  const shared = sel?.kind === 'app' ? r.apps.get(sel.id) : sel?.kind === 'host' ? r.hosts.get(sel.id) : r.total;
  const v = r.links.get(id) ?? (id.startsWith('t:') ? r.apps.get(id.slice(2)) : id.startsWith('l:') ? r.hosts.get(id.slice(2)) : id === 'gw' || id === 'net' ? shared : undefined);
  return v ? v[0] + v[1] : 0;
}

function cross(a: Vec, b: Vec): Vec { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function normalize(a: Vec): Vec { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
