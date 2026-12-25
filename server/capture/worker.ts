/**
 * Runs in its own thread: pulls packets from the adapter, adds them up per flow and
 * posts a summary a few times a second. Contents are never kept or sent on; only
 * sizes, addresses and the host names found in DNS, TLS and QUIC handshakes are.
 */
import { networkInterfaces } from 'node:os';
import { parentPort, workerData } from 'node:worker_threads';
import { parseDnsResponse } from './dns.ts';
import { ACK, ARP, decodePacket, FIN, ICMP, ICMP6, ipv4, ipv6, RST, SYN, supportsLinkType, TCP, UDP, type Packet } from './packet.ts';
import { findAdapter, Pcap } from './pcap.ts';
import { QuicHello } from './quic.ts';
import { parseTlsRecords } from './tls.ts';
import type { NameSource } from '../../shared/types.ts';

export interface FlowReport {
  proto: number;
  lip: string; lport: number;
  rip: string; rport: number;
  down: number; up: number; pd: number; pu: number;
  rtt?: number;
}
export type WorkerMessage =
  | { type: 'ready'; adapter: string }
  | { type: 'error'; reason: string }
  | {
      type: 'flows';
      flows: FlowReport[];
      names: { ip: string; name: string; from: NameSource }[];
      neighbors: { ip: string; mac: string }[];
      dropped: number;
    };

interface Flow extends FlowReport {
  seen: number;
  synAt?: number;
  /** Start of the client's stream, kept only until the ClientHello is read. */
  tls?: { next: number; buf: Buffer } | null;
  quic?: QuicHello | null;
  /** When a QUIC handshake began; cleared once answered. */
  asked?: number;
  /** This computer has sent something on this flow. */
  sent?: boolean;
}

const FLUSH_MS = 200, IDLE_MS = 120_000, HEADER_BYTES = 128;
/** Limits, so forged addresses can't exhaust memory. */
const MAX_FLOWS = 20_000, MAX_INDEX = 100_000;
const port = parentPort!;
const post = (m: WorkerMessage) => port.postMessage(m);

const flows = new Map<string, Flow>();
/** Raw address+port bytes → flow and direction, so each packet costs one lookup. */
const index = new Map<string, { flow: Flow; up: boolean } | null>();
const dirty = new Set<Flow>();
let names: Extract<WorkerMessage, { type: 'flows' }>['names'] = [];
const neighbors = new Map<string, string>();
let local = new Set<string>();

function refreshLocal() {
  local = new Set(Object.values(networkInterfaces()).flatMap((a) => a ?? []).map((a) => a.address));
}

function lookup(b: Buffer, p: Packet) {
  const n = p.v6 ? 32 : 8;
  const key = String.fromCharCode(p.proto) + b.toString('latin1', p.addr, p.addr + n) + String.fromCharCode(p.sport, p.dport);
  let hit = index.get(key);
  if (hit !== undefined) return hit;
  const text = p.v6 ? ipv6 : ipv4;
  const src = text(b, p.addr), dst = text(b, p.addr + n / 2);
  const up = local.has(src);
  // Traffic between other devices (broadcasts, mostly) isn't ours to count.
  if (!up && !local.has(dst)) hit = null;
  else {
    const f = up
      ? { proto: p.proto, lip: src, lport: p.sport, rip: dst, rport: p.dport }
      : { proto: p.proto, lip: dst, lport: p.dport, rip: src, rport: p.sport };
    const id = `${f.proto}|${f.lip}|${f.lport}|${f.rip}|${f.rport}`;
    let flow = flows.get(id);
    if (!flow && flows.size >= MAX_FLOWS) return null;
    if (!flow) flows.set(id, (flow = { ...f, down: 0, up: 0, pd: 0, pu: 0, seen: 0 }));
    hit = { flow, up };
  }
  if (index.size >= MAX_INDEX) index.clear();
  index.set(key, hit);
  return hit;
}

function handle(cap: Pcap, now: number) {
  let b = cap.bytes(HEADER_BYTES);
  const p = decodePacket(b, cap.linkType, cap.len);
  if (!p) return;
  if (p.proto === ARP) {
    const ip = ipv4(b, p.addr + 14);
    if (ip !== '0.0.0.0') neighbors.set(ip, [...b.subarray(p.addr + 8, p.addr + 14)].map((x) => x.toString(16).padStart(2, '0')).join(':'));
    return;
  }
  if (p.proto !== TCP && p.proto !== UDP && p.proto !== ICMP && p.proto !== ICMP6) return;
  const hit = lookup(b, p);
  if (!hit) return;
  const { flow, up } = hit;
  if (up) { flow.up += cap.len; flow.pu++; flow.sent = true; } else { flow.down += cap.len; flow.pd++; }
  flow.seen = now;
  dirty.add(flow);

  if (p.proto === TCP) {
    if (p.tcpFlags & SYN) {
      if (up && !(p.tcpFlags & ACK)) {
        // A retransmitted SYN would make the round trip look too short.
        flow.synAt = flow.synAt === undefined ? cap.time : NaN;
        flow.tls = { next: (p.seq + 1) >>> 0, buf: Buffer.alloc(0) };
      } else if (!up && flow.synAt) {
        const rtt = cap.time - flow.synAt;
        if (rtt > 0) flow.rtt = rtt;
        flow.synAt = undefined;
      }
    } else if (up && flow.tls && p.payloadLen > 0) {
      if (p.seq !== flow.tls.next) return;
      b = cap.bytes(4096);
      const chunk = b.subarray(p.payload, p.payload + p.payloadLen);
      flow.tls.buf = Buffer.concat([flow.tls.buf, chunk]);
      flow.tls.next = (p.seq + p.payloadLen) >>> 0;
      const r = parseTlsRecords(flow.tls.buf);
      if (r.state === 'ok' && r.name) names.push({ ip: flow.rip, name: r.name, from: 'tls' });
      if (r.state !== 'more' || chunk.length < p.payloadLen || flow.tls.buf.length > 16384) flow.tls = null;
    } else if (p.tcpFlags & (FIN | RST)) flow.tls = null;
  } else if (p.proto === UDP) {
    // The server answers a QUIC handshake at once, so the first reply times the round trip.
    const handshake = !!(b[p.payload] & 0x80);
    if (!up && flow.asked && handshake) {
      const rtt = cap.time - flow.asked;
      if (rtt > 0) flow.rtt = rtt;
      flow.asked = undefined;
    }
    if (!up && p.sport === 53 && flow.sent) {
      b = cap.bytes(4096);
      const a = parseDnsResponse(b.subarray(p.payload, p.payload + p.payloadLen));
      if (a) for (const ip of a.ips) names.push({ ip, name: a.name, from: 'dns' });
    } else if (up && p.dport === 443 && flow.quic !== null && handshake) {
      if (!flow.quic) flow.asked = cap.time;
      b = cap.bytes(4096);
      flow.quic ??= new QuicHello();
      const r = flow.quic.push(b.subarray(p.payload, p.payload + p.payloadLen));
      if (r.state === 'ok' && r.name) names.push({ ip: flow.rip, name: r.name, from: 'quic' });
      if (r.state !== 'more') flow.quic = null;
    }
  }
}

function flush(cap: Pcap) {
  const out: FlowReport[] = [];
  for (const f of dirty) {
    const { proto, lip, lport, rip, rport, down, up, pd, pu, rtt } = f;
    out.push({ proto, lip, lport, rip, rport, down, up, pd, pu, rtt });
    f.down = f.up = f.pd = f.pu = 0;
    f.rtt = undefined;
  }
  dirty.clear();
  post({ type: 'flows', flows: out, names, neighbors: [...neighbors].map(([ip, mac]) => ({ ip, mac })), dropped: cap.dropped() });
  names = [];
  neighbors.clear();
}

function prune(now: number) {
  for (const [id, f] of flows) if (now - f.seen > IDLE_MS) flows.delete(id);
  // Rebuilt on demand; clearing also picks up address changes.
  index.clear();
  refreshLocal();
}

function run() {
  const { ip } = workerData as { ip: string };
  const found = findAdapter(ip);
  if (!found) throw new Error(`No capture adapter has the address ${ip}`);
  const cap = new Pcap(found.name, 'ip or ip6 or arp');
  if (!supportsLinkType(cap.linkType)) {
    cap.close();
    throw new Error(`Adapter uses an unsupported link type (${cap.linkType})`);
  }
  refreshLocal();
  post({ type: 'ready', adapter: found.description });
  let flushed = Date.now(), pruned = flushed, stopping = false;
  port.on('message', () => { stopping = true; });

  const loop = () => {
    try {
      if (stopping) {
        cap.close();
        process.exit(0);
      }
      const now = Date.now();
      for (let i = 0; i < 2000 && cap.next(); i++) handle(cap, now);
      if (now - flushed >= FLUSH_MS) { flush(cap); flushed = now; }
      if (now - pruned >= 15_000) { prune(now); pruned = now; }
      setImmediate(loop);
    } catch (e) {
      cap.close();
      post({ type: 'error', reason: (e as Error).message });
      port.close();
    }
  };
  loop();
}

try {
  run();
} catch (e) {
  post({ type: 'error', reason: (e as Error).message });
  port.close();
}
