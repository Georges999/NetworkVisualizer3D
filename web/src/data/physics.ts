import type { Geo } from '../../../shared/types.ts';

const EARTH_KM = 6371;
/** Light in glass covers about 200 km per ms, so a round trip reaches at most 100 km per ms. */
export const KM_PER_RTT_MS = 100;
/** Allowance for our own position being approximate. */
const SLACK_KM = 400;

export function distanceKm(a: Geo, b: Geo): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2
    + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Beyond this, light could have reached anywhere on Earth and back. */
export const EVERYWHERE_KM = Math.PI * EARTH_KM - SLACK_KM;

export interface Reach { km: number; fastestMs: number; possible: boolean; limitKm?: number }

/** Could a host at `there` really answer in `rtt` ms? */
export function reach(here: Geo, there: Geo, rtt?: number): Reach {
  const km = distanceKm(here, there);
  const limitKm = rtt === undefined ? undefined : rtt * KM_PER_RTT_MS;
  return { km, fastestMs: km / KM_PER_RTT_MS, limitKm, possible: limitKm === undefined || km <= limitKm + SLACK_KM };
}

export type Vec = [x: number, y: number, z: number];

export function direction(lat: number, lon: number): Vec {
  const a = (lat * Math.PI) / 180, b = (lon * Math.PI) / 180;
  return [Math.cos(a) * Math.cos(b), Math.sin(a), -Math.cos(a) * Math.sin(b)];
}

/** Point `km` away from a position, along a compass bearing in radians. */
export function offset(g: Geo, km: number, bearing: number): Geo {
  const r = Math.PI / 180, d = km / EARTH_KM, la = g.lat * r;
  const lat = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(bearing));
  const lon = g.lon * r + Math.atan2(Math.sin(bearing) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(lat));
  return { lat: lat / r, lon: ((lon / r + 540) % 360) - 180 };
}

/** Unit vector toward the point where the sun is overhead. */
export function sunDirection(t: number): Vec {
  const d = new Date(t);
  const day = (t - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000;
  const lat = -23.44 * Math.cos((2 * Math.PI * (day + 10)) / 365.25);
  return direction(lat, 180 - (d.getUTCHours() + d.getUTCMinutes() / 60) * 15);
}
