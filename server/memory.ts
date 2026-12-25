/**
 * What the app remembers between runs: bytes per app per day and which network operators each app has
 * used, for a month; and the hardware addresses of devices and routers seen, until told to forget.
 * Never host names or IP addresses, so it isn't a browsing history.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Activity, Memory as Shared } from '../shared/types.ts';
import { CACHE_DIR } from './paths.ts';

const KEEP_DAYS = 31, MAX_PAIRS = 5000, MAX_DEVICES = 2000;
/** Days on record before a first contact is worth mentioning. */
const LEARN_DAYS = 7;
const DAY_MS = 86_400_000;

interface Saved {
  version: 2;
  on: boolean;
  /** Bytes received and sent, by local date and app name. Names, unlike IDs, are the same on every run. */
  days: Record<string, Record<string, [number, number]>>;
  /** When an app first used an operator; 0 while still learning. */
  pairs: Record<string, number>;
  /** When a hardware address was first seen; 0 while still learning. */
  devices: Record<string, number>;
  /** When this computer first used a network, by its router's hardware address. */
  networks: Record<string, number>;
  nicknames: Record<string, string>;
}
/** An empty object without a prototype */
const record = () => Object.create(null) as Record<string, never>;
const empty = (): Saved => ({ version: 2, on: true, days: record(), pairs: record(), devices: record(), networks: record(), nicknames: record() });

export const dayOf = (t: number) => {
  const d = new Date(t), two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

export class Memory {
  private data = empty();
  private dirty = false;
  private file: string;

  constructor(file = path.join(CACHE_DIR, 'memory.json')) {
    this.file = file;
    try {
      const d = JSON.parse(readFileSync(file, 'utf8'));
      if (d?.version !== 2) return;
      this.data.on = d.on !== false;
      for (const k of ['pairs', 'devices', 'networks', 'nicknames'] as const) Object.assign(this.data[k], d[k]);
      // Without a prototype, a program called "constructor" is just another key.
      for (const day in d.days) this.data.days[day] = Object.assign(record(), d.days[day]);
      this.expire(Date.now());
    } catch { /* first run, or unreadable: start fresh */ }
  }

  /** Drops days over a month old, and whatever is known about apps that no longer appear in any. */
  private expire(now: number) {
    const { days, pairs } = this.data, d = new Date(now);
    const first = dayOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() - KEEP_DAYS + 1).getTime());
    const old = Object.keys(days).filter((day) => day < first);
    if (!old.length) return;
    for (const day of old) delete days[day];
    const kept = new Set(Object.values(days).flatMap((apps) => Object.keys(apps)));
    for (const pair in pairs) if (!kept.has(pair.slice(0, pair.lastIndexOf('|')))) delete pairs[pair];
    this.dirty = true;
  }

  /** `about` gives an app's name, and whether that name is final. */
  count(act: Record<string, Activity>, now: number, about: (id: string) => { name: string; final: boolean }, org: (ip: string) => string | undefined) {
    if (!this.data.on) return;
    const { days, pairs } = this.data, key = dayOf(now);
    let today = days[key];
    for (const id in act) {
      const cut = id.lastIndexOf('|'), app = id.slice(0, cut);
      if (app === 'nv3d') continue;
      if (!today) {
        today = days[key] = record() as Record<string, [number, number]>;
        this.expire(now);
      }
      const { name, final } = about(app), operator = org(id.slice(cut + 1))?.replaceAll('|', ' ');
      const total = (today[name] ??= [0, 0]);
      total[0] += act[id][0]; total[1] += act[id][1];
      this.dirty = true;
      if (!operator || !final || app === 'unidentified') continue;
      const pair = `${name}|${operator}`;
      if (pairs[pair] === undefined && Object.keys(pairs).length < MAX_PAIRS) pairs[pair] = Object.keys(days).length > LEARN_DAYS ? now : 0;
    }
  }

  /** Notes a device on the network behind `router`. On a network's first day everything there is new, so nothing is news. */
  meet(mac: string, router: string | undefined, now: number) {
    const { on, devices, networks } = this.data;
    if (!on || !router) return;
    if (networks[router] === undefined) { networks[router] = now; this.dirty = true; }
    if (devices[mac] !== undefined || Object.keys(devices).length >= MAX_DEVICES) return;
    devices[mac] = now - networks[router] > DAY_MS ? now : 0;
    this.dirty = true;
  }

  nickname(mac?: string): string | undefined { return mac ? this.data.nicknames[mac] : undefined; }
  rename(mac: string, name: string) {
    if (name) this.data.nicknames[mac] = name; else delete this.data.nicknames[mac];
    this.dirty = true;
    this.save();
  }

  /** Erases everything except names someone typed in. */
  forget(on = this.data.on) {
    this.data = { ...empty(), on, nicknames: this.data.nicknames };
    this.dirty = true;
    try { rmSync(this.file, { force: true }); } catch { /* replaced below */ }
    this.save();
  }

  view(now = Date.now()): Shared {
    const { on, days, pairs, devices } = this.data, recent = (t: number) => t > now - DAY_MS;
    return {
      on,
      days: Object.keys(days).sort().map((day) => ({ day, apps: { ...days[day] } })),
      news: Object.entries(pairs).filter(([, t]) => recent(t)).map(([k, t]) => { const cut = k.lastIndexOf('|'); return { app: k.slice(0, cut), org: k.slice(cut + 1), t }; }),
      newDevices: Object.keys(devices).filter((m) => recent(devices[m])),
    };
  }

  save() {
    if (!this.dirty) return;
    // Written beside the old file, then swapped, so a crash can't leave half a file.
    try {
      writeFileSync(`${this.file}.new`, JSON.stringify(this.data));
      renameSync(`${this.file}.new`, this.file);
      this.dirty = false;
    } catch (e) { console.error('memory:', (e as Error).message); }
  }
}
