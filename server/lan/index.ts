/**
 * Finds and describes the devices on the local network, without administrator rights.
 *
 * When is a device online? When there was direct evidence of it in the last ONLINE_MS: a packet from it,
 * an answer to a probe, or its entry newly appearing in the OS neighbour table. An entry that merely stays
 * in the table proves nothing, since Windows keeps stale ones for a long time. The exceptions are entries
 * Linux marks REACHABLE, the gateway (we talk to it constantly), and entries that survive a scan: the
 * datagram we send makes the OS re-check them and drop the dead ones within seconds.
 */
import dgram from 'node:dgram';
import { Resolver } from 'node:dns/promises';
import { EventEmitter, setMaxListeners } from 'node:events';
import tcp from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Device, ScanStatus } from '../../shared/types.ts';
import { normalizeMac, readNeighbors } from './arp.ts';
import { classify, serviceLabels } from './classify.ts';
import type { Signals } from './classify.ts';
import { buildQuery, MDNS_GROUP, MDNS_PORT, parseDns, readMdnsFacts } from './mdns.ts';
import { cleanText, ipToInt, isLanHost, limiter, networkBase, sweepTargets } from './net.ts';
import { buildNodeStatus, NETBIOS_PORT, parseNodeStatus } from './netbios.ts';
import { buildSearch, fetchDescription, parseSsdp, safeLocation, SSDP_GROUP, SSDP_PORT } from './ssdp.ts';
import { isPrivateMac, lookupVendor } from './vendor.ts';

export interface LanNet { ip: string; prefix: number; gateway?: string; mac?: string; hostname: string }

const ONLINE_MS = 5 * 60_000;
const TABLE_MS = 15_000;
const QUERY_MS = 60_000;
const EMIT_MS = 500;
const MAX_DEVICES = 1024;
const MAX_SERVICES = 48;
const MAX_FETCHES_PER_DEVICE = 6;
/** One hardware address answering for more than this many IPs is a router speaking for others (proxy ARP). */
const MAX_IPS_PER_MAC = 32;

const PROBE_PORTS = [80, 443, 22, 445, 548, 554, 631, 8009, 9100, 62078];
const PROBE_MS = 400;
/** Windows takes about 8 s to give up on a neighbour that no longer answers. */
const VERIFY_MS = 10_000;

const QUERY_NAMES = [
  '_services._dns-sd._udp', '_googlecast._tcp', '_airplay._tcp', '_raop._tcp', '_androidtvremote2._tcp',
  '_amzn-wplay._tcp', '_spotify-connect._tcp', '_sonos._tcp', '_ipp._tcp', '_printer._tcp', '_hap._tcp',
  '_matter._tcp', '_esphomelib._tcp', '_shelly._tcp', '_hue._tcp', '_rtsp._tcp', '_companion-link._tcp',
  '_workstation._tcp', '_smb._tcp', '_ssh._tcp', '_adisk._tcp', '_device-info._tcp',
].map((n) => `${n}.local`);

type NameSource = 'friendly' | 'mdns' | 'netbios' | 'noted' | 'ptr';
const NAME_ORDER: NameSource[] = ['friendly', 'mdns', 'netbios', 'noted', 'ptr'];

interface Entry {
  ip: string;
  mac?: string;
  first: number;
  last: number;
  rtt?: number;
  names: Partial<Record<NameSource, string>>;
  friendlyRank: number;
  model?: string;
  manufacturer?: string;
  homekitCategory?: number;
  mdns: Set<string>;
  ssdp: Set<string>;
  ports: Set<number>;
  fetched: Set<string>;
}

/** Drops local suffixes, and names that only repeat an address or an identifier. */
export function cleanHostname(raw: string): string | undefined {
  const name = cleanText(raw)
    .replace(/\.$/, '')
    .replace(/\.(local|lan|home|localdomain|internal|home\.arpa|fritz\.box|box)$/i, '');
  if (!name || /^(localhost|android|unknown)$/i.test(name) || /\d{1,3}([.-])\d{1,3}\1\d{1,3}\1\d{1,3}/.test(name)) return undefined;
  if (/^[0-9a-f-]{12,}$/i.test(name) || /[0-9a-f]{8}-?([0-9a-f]{4}-?){3}[0-9a-f]{12}/i.test(name)) return undefined;
  return name;
}

export class LanDiscovery extends EventEmitter {
  #net: LanNet | undefined;
  #entries = new Map<string, Entry>();
  #started = false;
  /** Aborted to tear down every socket, timer, process and request of the current session. */
  #session: AbortController | undefined;
  #mdnsSockets: { socket: dgram.Socket; unicast: boolean }[] = [];
  #ssdpSocket: dgram.Socket | undefined;
  #scan: ScanStatus = { running: false, done: 0, total: 0 };
  #scanning: Promise<void> | undefined;
  #emitTimer: NodeJS.Timeout | undefined;
  #lastEmit = 0;
  #onlineBefore = '';
  #fetchSlot = limiter(4);

  setNetwork(net: LanNet): void {
    const old = this.#net;
    if (old && JSON.stringify(old) === JSON.stringify(net)) return;
    this.#net = { ...net, mac: net.mac && normalizeMac(net.mac) };
    const moved = !old || old.prefix !== net.prefix || networkBase(old.ip, old.prefix) !== networkBase(net.ip, net.prefix);
    if (moved) this.#entries.clear();
    else if (old.ip !== net.ip) this.#entries.delete(old.ip);
    this.#entry(net.ip);
    if (net.gateway) this.#entry(net.gateway);
    if (old?.ip !== net.ip || moved) {
      this.#close();
      if (this.#started) this.#open();
    }
    this.#changed();
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    if (this.#net && !this.#session) this.#open();
  }

  stop(): void {
    this.#started = false;
    this.#close();
    clearTimeout(this.#emitTimer);
    this.#emitTimer = undefined;
  }

  scan(): Promise<void> {
    if (this.#scanning) return this.#scanning;
    if (!this.#net) return Promise.resolve();
    if (!this.#session) this.#open();
    const { signal } = this.#session!;
    const run = this.#sweep(this.#net, signal)
      .catch((err: unknown) => {
        if (!signal.aborted) console.error('Network scan failed:', err);
      })
      .finally(() => {
        // After a network change a newer scan may already own these.
        if (this.#scanning !== run) return;
        this.#scanning = undefined;
        this.#scan = { ...this.#scan, running: false };
        if (!this.#started) this.#close();
        this.#changed();
      });
    this.#scanning = run;
    return run;
  }

  noteNeighbor(ip: string, rawMac: string): void {
    const mac = normalizeMac(rawMac);
    if (mac) this.#setMac(ip, mac, true);
  }

  noteName(ip: string, name: string): void {
    const entry = this.#entry(ip);
    if (entry) this.#setName(entry, 'noted', name);
  }

  devices(): Device[] {
    const net = this.#net;
    if (!net) return [];
    const now = Date.now();
    return [...this.#entries.values()]
      .sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip))
      .map((e) => {
        const self = e.ip === net.ip;
        const gateway = e.ip === net.gateway;
        const mac = self ? (net.mac ?? e.mac) : e.mac;
        const privateMac = !!mac && isPrivateMac(mac);
        const vendor = mac && !privateMac ? lookupVendor(mac) : undefined;
        const name = self ? net.hostname : NAME_ORDER.map((s) => e.names[s]).find(Boolean);
        const signals: Signals = {
          self, gateway, vendor, privateMac, name,
          model: e.model, manufacturer: e.manufacturer, homekitCategory: e.homekitCategory,
          mdns: [...e.mdns], ssdp: [...e.ssdp], openPorts: [...e.ports], netbios: !!e.names.netbios,
        };
        return {
          ip: e.ip, mac, vendor: vendor ?? e.manufacturer, name, model: e.model,
          ...classify(signals),
          services: serviceLabels(signals),
          first: e.first,
          last: self ? now : e.last,
          online: self || now - e.last < ONLINE_MS,
          rtt: e.rtt,
          ...(self && { self }), ...(gateway && { gateway }), ...(privateMac && { privateMac }),
        };
      });
  }

  status(): ScanStatus {
    return { ...this.#scan };
  }

  // --- Records ---------------------------------------------------------------------------------------------

  /** Finds or creates the record for an address; undefined if it cannot be a device on this network. */
  #entry(ip: string): Entry | undefined {
    const known = this.#entries.get(ip);
    if (known) return known;
    if (!this.#net || !isLanHost(ip, this.#net)) return undefined;
    const now = Date.now();
    if (this.#entries.size >= MAX_DEVICES) {
      const oldest = [...this.#entries.values()]
        .filter((e) => e.ip !== this.#net!.ip && e.ip !== this.#net!.gateway)
        .reduce((a, b) => (b.last < a.last ? b : a));
      if (now - oldest.last < ONLINE_MS) return undefined;
      this.#entries.delete(oldest.ip);
    }
    const entry: Entry = {
      ip, first: now, last: now, names: {}, friendlyRank: Infinity,
      mdns: new Set(), ssdp: new Set(), ports: new Set(), fetched: new Set(),
    };
    this.#entries.set(ip, entry);
    this.#changed();
    return entry;
  }

  #seen(ip: string): Entry | undefined {
    const entry = this.#entry(ip);
    if (!entry) return undefined;
    const now = Date.now();
    if (now - entry.last > 30_000) this.#changed();
    entry.last = now;
    return entry;
  }

  #setMac(ip: string, mac: string, sighting: boolean): void {
    // A different machine took over this address: forget what we knew about the previous one.
    const old = this.#entries.get(ip);
    if (old?.mac && old.mac !== mac && ip !== this.#net?.ip) this.#entries.delete(ip);
    const entry = this.#entry(ip);
    if (!entry) return;
    if (entry.mac !== mac) {
      entry.mac = mac;
      sighting = true;
      this.#changed();
    }
    if (sighting) this.#seen(ip);
  }

  #setName(entry: Entry, source: NameSource, raw: string): void {
    const name = source === 'friendly' ? cleanText(raw) : cleanHostname(raw);
    if (!name || entry.names[source] === name) return;
    entry.names[source] = name;
    this.#changed();
  }

  #setFriendly(entry: Entry, raw: string, rank: number): void {
    // Several services may offer a name; a worse one must not replace a better one.
    if (rank > entry.friendlyRank) return;
    // Sonos: "192.168.1.20 - Sonos Play:1".
    const name = raw.replace(/^\d+(\.\d+){3}\s*-\s*/, '');
    if (!cleanHostname(name)) return;
    entry.friendlyRank = rank;
    this.#setName(entry, 'friendly', name);
  }

  #describe(entry: Entry, facts: { model?: string; manufacturer?: string; homekitCategory?: number }): void {
    for (const k of ['model', 'manufacturer'] as const) {
      const text = facts[k] && cleanText(facts[k]);
      if (!text || entry[k]) continue;
      entry[k] = text;
      this.#changed();
    }
    entry.homekitCategory ??= facts.homekitCategory;
  }

  #addTo<T>(set: Set<T>, value: T): void {
    if (set.has(value) || set.size >= MAX_SERVICES) return;
    set.add(value);
    this.#changed();
  }

  #changed(): void {
    if (this.#emitTimer) return;
    const wait = Math.max(50, this.#lastEmit + EMIT_MS - Date.now());
    this.#emitTimer = setTimeout(() => {
      this.#emitTimer = undefined;
      this.#lastEmit = Date.now();
      this.emit('change');
    }, wait);
    this.#emitTimer.unref();
  }

  // --- Session ---------------------------------------------------------------------------------------------

  #open(): void {
    const net = this.#net!;
    const session = (this.#session = new AbortController());
    const { signal } = session;
    setMaxListeners(0, signal);
    const every = (ms: number, task: () => void): void => {
      const timer = setInterval(task, ms);
      signal.addEventListener('abort', () => clearInterval(timer));
    };
    const join = (socket: dgram.Socket, group: string): void => {
      socket.addMembership(group, net.ip);
      // The OS forgets memberships when Wi-Fi drops; joining again fails harmlessly if it did not.
      every(QUERY_MS, () => {
        try { socket.addMembership(group, net.ip); } catch { /* still a member */ }
      });
    };

    const ephemeral = this.#socket(0, signal, (msg, from) => this.#onMdns(msg, from), () => {
      this.#mdnsSockets.push({ socket: ephemeral, unicast: true });
    }, net.ip);
    // The shared port also hears announcements. If it is taken, the ephemeral socket alone still gets replies.
    const shared = this.#socket(MDNS_PORT, signal, (msg, from) => this.#onMdns(msg, from), () => {
      join(shared, MDNS_GROUP);
      this.#mdnsSockets.push({ socket: shared, unicast: false });
    });
    const search = this.#socket(0, signal, (msg, from) => this.#onSsdp(msg, from), () => {
      this.#ssdpSocket = search;
    }, net.ip);
    const notify = this.#socket(SSDP_PORT, signal, (msg, from) => this.#onSsdp(msg, from), () => {
      join(notify, SSDP_GROUP);
    });

    if (!this.#started) return;
    void this.#readTable(signal);
    every(TABLE_MS, () => void this.#readTable(signal));
    const first = setTimeout(() => this.#query(), 300);
    signal.addEventListener('abort', () => clearTimeout(first));
    every(QUERY_MS, () => this.#query());
  }

  #close(): void {
    this.#session?.abort();
    this.#session = undefined;
    this.#mdnsSockets = [];
    this.#ssdpSocket = undefined;
    this.#scanning = undefined;
    if (this.#scan.running) this.#scan = { ...this.#scan, running: false };
  }

  /** A UDP socket that swallows its own errors and closes with the session. */
  #socket(
    port: number, signal: AbortSignal, onMessage: (msg: Buffer, from: string) => void, ready: () => void, address?: string,
  ): dgram.Socket {
    const ip = this.#net!.ip;
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: port !== 0 });
    const close = (): void => {
      signal.removeEventListener('abort', close);
      try { socket.close(); } catch { /* already closed */ }
    };
    let bound = false;
    socket.on('error', () => { if (!bound) close(); });
    socket.on('message', (msg, from) => { if (!signal.aborted) onMessage(msg, from.address); });
    signal.addEventListener('abort', close);
    // Elsewhere than on Windows, a socket bound to a unicast address never receives multicast.
    socket.bind(port, address ?? (process.platform === 'win32' ? ip : undefined), () => {
      bound = true;
      if (signal.aborted) return;
      try {
        socket.setMulticastInterface(ip);
        socket.setMulticastTTL(port === MDNS_PORT ? 255 : 4);
        ready();
      } catch {
        close();
      }
    });
    return socket;
  }

  #send(socket: dgram.Socket, msg: Buffer, port: number, ip: string): void {
    try { socket.send(msg, port, ip, () => {}); } catch { /* closed meanwhile */ }
  }

  #query(names = QUERY_NAMES): void {
    for (const { socket, unicast } of this.#mdnsSockets) this.#send(socket, buildQuery(names, unicast), MDNS_PORT, MDNS_GROUP);
    if (names === QUERY_NAMES && this.#ssdpSocket) this.#send(this.#ssdpSocket, buildSearch(), SSDP_PORT, SSDP_GROUP);
  }

  async #readTable(signal: AbortSignal, verified = false): Promise<void> {
    const net = this.#net!;
    const table = await readNeighbors(net.ip, signal);
    if (signal.aborted) return;
    const perMac = new Map<string, number>();
    for (const { mac } of table) perMac.set(mac, (perMac.get(mac) ?? 0) + 1);
    for (const { ip, mac, confirmed } of table) {
      if (ip === net.ip || (perMac.get(mac)! > MAX_IPS_PER_MAC && ip !== net.gateway)) continue;
      this.#setMac(ip, mac, verified || !!confirmed || ip === net.gateway);
    }
    const online = this.devices().filter((d) => d.online).map((d) => d.ip).join();
    if (online !== this.#onlineBefore) this.#changed();
    this.#onlineBefore = online;
  }

  // --- What devices say ------------------------------------------------------------------------------------

  #onMdns(msg: Buffer, from: string): void {
    const packet = parseDns(msg);
    if (!packet || !this.#seen(from)) return;
    for (const [ip, facts] of readMdnsFacts(packet, from)) {
      // A device may speak for others (sleep proxies do), but not bring new ones into existence.
      const entry = this.#entries.get(ip);
      if (!entry) continue;
      for (const type of facts.services) this.#addTo(entry.mdns, type);
      if (facts.hostname) this.#setName(entry, 'mdns', facts.hostname);
      if (facts.name) this.#setFriendly(entry, facts.name.text, facts.name.rank);
      this.#describe(entry, facts);
    }
  }

  #onSsdp(msg: Buffer, from: string): void {
    const message = parseSsdp(msg);
    const entry = message && this.#seen(from);
    if (!entry || message.kind !== 'announce') return;
    if (message.target && !/^(uuid:|upnp:rootdevice)/i.test(message.target)) this.#addTo(entry.ssdp, message.target);
    const net = this.#net!;
    const url = message.location && from !== net.ip && safeLocation(message.location, from);
    if (!url || entry.fetched.has(url.href) || entry.fetched.size >= MAX_FETCHES_PER_DEVICE) return;
    entry.fetched.add(url.href);
    const { signal } = this.#session!;
    void this.#fetchSlot(async () => {
      const d = signal.aborted ? undefined : await fetchDescription(url, net.ip, signal);
      if (!d || signal.aborted) return;
      if (d.name) this.#setFriendly(entry, d.name, 3);
      if (d.deviceType) this.#addTo(entry.ssdp, d.deviceType);
      this.#describe(entry, d);
    });
  }

  // --- Active scan -----------------------------------------------------------------------------------------

  async #sweep(net: LanNet, signal: AbortSignal): Promise<void> {
    const targets = sweepTargets(net);
    const total = targets.length;
    // The first half of the progress is the sweep, the second half the questions to the devices found.
    const progress = (part: number): void => {
      const done = Math.min(total, Math.floor(part * total));
      if (done <= this.#scan.done && this.#scan.running) return;
      this.#scan = { ...this.#scan, running: true, done, total };
      this.#changed();
    };
    progress(0);

    const udp = this.#socket(0, signal, (msg, from) => {
      const name = parseNodeStatus(msg);
      const entry = name && this.#entries.has(from) && this.#seen(from);
      if (entry) this.#setName(entry, 'netbios', name);
    }, () => {}, net.ip);
    await sleep(50, undefined, { signal });
    this.#query();

    // Sending anything makes the OS look up the hardware address, which every live device must answer.
    const knock = async (ips: string[], from: number, to: number): Promise<void> => {
      for (let i = 0; i < ips.length; i += 16) {
        for (const ip of ips.slice(i, i + 16)) this.#send(udp, Buffer.of(0), 9, ip);
        progress(from + ((to - from) * i) / ips.length);
        await sleep(20, undefined, { signal });
      }
    };
    await knock(targets, 0, 0.3);
    const knocked = Date.now();
    await sleep(1000, undefined, { signal });
    await this.#readTable(signal);
    // Phones asleep on Wi-Fi often miss the first call.
    await knock(targets.filter((ip) => !this.#entries.get(ip)?.mac), 0.3, 0.45);
    await sleep(1800, undefined, { signal });
    await this.#readTable(signal);
    progress(0.5);

    const found = [...this.#entries.values()].filter((e) => e.ip !== net.ip);
    const askNames = found.slice(0, 64).map((e) => `${e.ip.split('.').reverse().join('.')}.in-addr.arpa`);
    for (let i = 0; i < askNames.length; i += 16) this.#query(askNames.slice(i, i + 16));

    const resolver = new Resolver({ timeout: 1000, tries: 1 });
    // The router knows local names; asking a public server would only leak them.
    if (net.gateway) resolver.setServers([net.gateway]);
    const cancel = (): void => resolver.cancel();
    signal.addEventListener('abort', cancel);
    const slot = limiter(48);
    let finished = 0;
    await Promise.all(found.map(async (entry, i) => {
      this.#send(udp, buildNodeStatus(i + 1), NETBIOS_PORT, entry.ip);
      await Promise.all([
        slot(async () => {
          if (signal.aborted) return;
          const names = await resolver.reverse(entry.ip).catch(() => []);
          if (names[0]) this.#setName(entry, 'ptr', names[0]);
        }),
        ...PROBE_PORTS.map((port) => slot(() => this.#probe(entry, port, net.ip, signal))),
      ]);
      progress(0.5 + (0.5 * ++finished) / found.length);
    }));
    signal.removeEventListener('abort', cancel);
    signal.throwIfAborted();
    // Leaves late NetBIOS and multicast answers a moment to arrive.
    await sleep(300, undefined, { signal });
    this.#scan = { running: false, done: total, total, last: Date.now() };
    try { udp.close(); } catch { /* already closed */ }

    if (!this.#started) return;
    const verify = setTimeout(() => void this.#readTable(signal, true), Math.max(0, knocked + VERIFY_MS - Date.now()));
    signal.addEventListener('abort', () => clearTimeout(verify));
  }

  /** Accepted and refused connections both prove the device is there and time the round trip. */
  #probe(entry: Entry, port: number, localAddress: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const started = performance.now();
      const socket = tcp.connect({ host: entry.ip, port, localAddress });
      const finish = (answered: boolean, open: boolean): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        socket.destroy();
        if (answered && !signal.aborted) {
          const rtt = Math.round((performance.now() - started) * 10) / 10;
          entry.rtt = Math.min(entry.rtt ?? Infinity, rtt);
          this.#seen(entry.ip);
          if (open) this.#addTo(entry.ports, port);
        }
        resolve();
      };
      const abort = (): void => finish(false, false);
      const timer = setTimeout(abort, PROBE_MS);
      signal.addEventListener('abort', abort);
      socket.on('connect', () => finish(true, true));
      socket.on('error', (err: NodeJS.ErrnoException) => finish(err.code === 'ECONNREFUSED', false));
    });
  }
}
