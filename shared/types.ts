/** Contract between the collector (server/), the demo simulator and the web app. */

export type HostKind = 'internet' | 'lan' | 'gateway' | 'multicast';
export type NameSource = 'dns' | 'tls' | 'quic' | 'cache' | 'ptr' | 'lan';

export interface Geo {
  lat: number;
  lon: number;
  city?: string;
  country?: string;
  /** ISO 3166-1 alpha-2 */
  cc?: string;
}

/** A remote machine, identified by IP address. */
export interface Host {
  ip: string;
  kind: HostKind;
  name?: string;
  nameFrom?: NameSource;
  geo?: Geo;
  asn?: number;
  org?: string;
}

/** A program on this computer. All processes sharing an executable are one app. */
export interface App {
  id: string;
  name: string;
  exe?: string;
  path?: string;
  /** PNG data URL */
  icon?: string;
}

/** Everything one app exchanges with one host. */
export interface Link {
  /** `${app}|${ip}` */
  id: string;
  app: string;
  ip: string;
  proto: 'tcp' | 'udp' | 'mixed' | 'other';
  /** Remote ports, most recently used first. */
  ports: number[];
  /** e.g. "HTTPS", "HTTPS over QUIC", "DNS" */
  service: string;
  /** Connections currently open. */
  open: number;
  /** Bytes since the collector started. 0 when packet capture is unavailable. */
  down: number;
  up: number;
  /** Smallest TCP handshake round trip seen, in ms. */
  rtt?: number;
  first: number;
  last: number;
  /** True when the protocol sends its contents unencrypted. */
  plaintext?: boolean;
}

/** Activity in one tick: bytes down, bytes up, packets down, packets up. */
export type Activity = [down: number, up: number, packetsDown: number, packetsUp: number];

export type DeviceType =
  | 'router' | 'computer' | 'phone' | 'tablet' | 'tv' | 'speaker' | 'printer'
  | 'camera' | 'console' | 'storage' | 'iot' | 'network' | 'unknown';

/** A machine on the local network. */
export interface Device {
  ip: string;
  mac?: string;
  vendor?: string;
  name?: string;
  model?: string;
  type: DeviceType;
  /** Short, human-readable reasons for the type guess, e.g. "Announces a Google Cast service". */
  evidence: string[];
  /** Friendly names of advertised services, e.g. "Google Cast", "AirPlay", "Printing". */
  services: string[];
  first: number;
  last: number;
  online: boolean;
  rtt?: number;
  self?: boolean;
  gateway?: boolean;
  /** Locally administered MAC: the device hides its real hardware address. */
  privateMac?: boolean;
  /** `name` was typed in by the user. */
  renamed?: boolean;
}

export interface Listener {
  proto: 'tcp' | 'udp';
  port: number;
  address: string;
  app: string;
  /** Bound to an address other devices can reach (a firewall may still block it). */
  exposed: boolean;
  service?: string;
}

export interface Hop {
  ttl: number;
  ip?: string;
  rtt?: number;
  name?: string;
  geo?: Geo;
  org?: string;
}

export interface Trace {
  ip: string;
  hops: Hop[];
  done: boolean;
  reached: boolean;
  error?: string;
}

export interface CaptureStatus {
  /** packets: every packet is counted. connections: only the connection list is known. */
  mode: 'packets' | 'connections';
  adapter?: string;
  reason?: string;
  dropped: number;
}

export interface Self {
  hostname: string;
  os: string;
  ip: string;
  gateway?: string;
  /** CIDR prefix length of the local network */
  prefix?: number;
  geo: Geo;
  geoFrom: 'manual' | 'route' | 'ipv6' | 'timezone' | 'demo';
}

export interface ScanStatus {
  running: boolean;
  done: number;
  total: number;
  last?: number;
}

/** The last stretch of at least five minutes without keyboard or mouse input. */
export interface Away {
  from: number;
  to: number;
  /** Bytes received and sent, by link ID. */
  links: Record<string, [down: number, up: number]>;
}

/** What the collector remembers between runs. */
export interface Memory {
  on: boolean;
  /** Bytes received and sent by app name, oldest day first. Days are local dates, YYYY-MM-DD. */
  days: { day: string; apps: Record<string, [down: number, up: number]> }[];
  /** Network operators an app (by name) used for the first time in the last day. */
  news: { app: string; org: string; t: number }[];
  /** Hardware addresses first seen in the last day. */
  newDevices: string[];
}

export interface Snapshot {
  t: number;
  started: number;
  demo: boolean;
  self: Self;
  capture: CaptureStatus;
  apps: App[];
  hosts: Host[];
  links: Link[];
  devices: Device[];
  listeners: Listener[];
  scan: ScanStatus;
  away?: Away;
  memory?: Memory;
}

/** One history sample. */
export interface Frame {
  t: number;
  /** Length of the sample in ms. */
  dt: number;
  act: Record<string, Activity>;
  /** Links with an open connection, whether or not they moved data. */
  open: string[];
}

export type ServerMessage =
  | { type: 'hello'; snapshot: Snapshot; history: Frame[] }
  | {
      type: 'tick';
      frame: Frame;
      /** Only new or changed records. */
      apps?: App[];
      hosts?: Host[];
      links?: Link[];
      capture?: CaptureStatus;
    }
  | { type: 'devices'; devices: Device[]; scan: ScanStatus }
  | { type: 'listeners'; listeners: Listener[] }
  | { type: 'self'; self: Self }
  | { type: 'away'; away: Away }
  | { type: 'memory'; memory: Memory }
  | { type: 'trace'; trace: Trace };

export type ClientMessage =
  | { type: 'scan' }
  | { type: 'trace'; ip: string }
  | { type: 'setHome'; lat: number; lon: number }
  | { type: 'clearHome' }
  | { type: 'rename'; mac: string; name: string }
  | { type: 'forget' }
  | { type: 'remember'; on: boolean };

export const TICK_MS = 500;
/** History kept for the timeline: 10 minutes. */
export const HISTORY_FRAMES = (10 * 60 * 1000) / TICK_MS;
