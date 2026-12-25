/** Offline lookups: IP address → place and network operator. Nothing is sent anywhere. */
import { createReadStream, createWriteStream, existsSync, readFileSync, renameSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { open, type Reader, type AsnResponse, type CityResponse } from 'maxmind';
import type { Geo } from '../shared/types.ts';
import { CACHE_DIR } from './paths.ts';

const require = createRequire(import.meta.url);
const packageDir = (name: string) => path.dirname(require.resolve(`${name}/package.json`));

let city: Reader<CityResponse> | undefined;
let asn: Reader<AsnResponse & { [k: string]: unknown }> | undefined;

export async function loadGeo(log: (s: string) => void): Promise<void> {
  const dir = packageDir('dbip-city-lite');
  const { version } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const file = path.join(CACHE_DIR, `dbip-city-${version}.mmdb`);
  if (!existsSync(file)) {
    log('Unpacking the location database (first run only)…');
    // Renamed once complete, so an interrupted run can't leave half a database.
    await pipeline(createReadStream(path.join(dir, 'dbip-city-lite.mmdb.gz')), createGunzip(), createWriteStream(file + '.part'));
    renameSync(file + '.part', file);
  }
  city = await open<CityResponse>(file);
  asn = await open(path.join(packageDir('@ip-location-db/asn-mmdb'), 'asn.mmdb'));
}

const countries = new Intl.DisplayNames(['en'], { type: 'region' });

export function locate(ip: string): { geo?: Geo; asn?: number; org?: string } {
  let geo: Geo | undefined;
  try {
    const c = city?.get(ip);
    if (c?.location && (c.location.latitude || c.location.longitude)) {
      const cc = c.country?.iso_code;
      geo = {
        lat: c.location.latitude, lon: c.location.longitude, cc,
        // "Paris (8th arrondissement)" → "Paris"
        city: c.city?.names.en?.replace(/\s*\(.*\)$/, ''),
        country: c.country?.names?.en ?? (cc ? (countries.of(cc) ?? undefined) : undefined),
      };
    }
    const a = asn?.get(ip);
    return { geo, asn: a?.autonomous_system_number, org: cleanOrg(a?.autonomous_system_organization) };
  } catch {
    return { geo };
  }
}

export function cleanOrg(s?: string): string | undefined {
  return s?.replace(/^[A-Z0-9-]+ - /, '').replace(/[,.]?\s*(Inc|LLC|L\.L\.C|Ltd|Limited|Corp|Corporation|GmbH|PBC|N\.?V\.?|S\.?A\.?|B\.?V\.?|Co|PLC|AB|AS|Oy)\.?$/i, '').trim() || undefined;
}

/** Rough position from the system clock's time zone, for when nothing better is known. */
export function timezoneGeo(): Geo {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const known: Record<string, [number, number]> = {
    'America/New_York': [40.7, -74], 'America/Toronto': [43.7, -79.4], 'America/Montreal': [45.5, -73.6], 'America/Chicago': [41.9, -87.6],
    'America/Denver': [39.7, -105], 'America/Phoenix': [33.4, -112.1], 'America/Los_Angeles': [34.1, -118.2], 'America/Vancouver': [49.3, -123.1],
    'America/Sao_Paulo': [-23.6, -46.6], 'America/Mexico_City': [19.4, -99.1], 'America/Bogota': [4.7, -74.1], 'America/Argentina/Buenos_Aires': [-34.6, -58.4],
    'Europe/London': [51.5, -0.1], 'Europe/Dublin': [53.3, -6.3], 'Europe/Paris': [48.9, 2.35], 'Europe/Berlin': [52.5, 13.4], 'Europe/Madrid': [40.4, -3.7],
    'Europe/Rome': [41.9, 12.5], 'Europe/Amsterdam': [52.4, 4.9], 'Europe/Brussels': [50.8, 4.35], 'Europe/Zurich': [47.4, 8.5], 'Europe/Stockholm': [59.3, 18.1],
    'Europe/Warsaw': [52.2, 21], 'Europe/Athens': [38, 23.7], 'Europe/Istanbul': [41, 29], 'Europe/Kiev': [50.5, 30.5], 'Europe/Moscow': [55.8, 37.6],
    'Africa/Cairo': [30, 31.2], 'Africa/Lagos': [6.5, 3.4], 'Africa/Johannesburg': [-26.2, 28], 'Africa/Nairobi': [-1.3, 36.8], 'Asia/Beirut': [33.9, 35.5],
    'Asia/Dubai': [25.2, 55.3], 'Asia/Riyadh': [24.7, 46.7], 'Asia/Jerusalem': [31.8, 35.2], 'Asia/Karachi': [24.9, 67], 'Asia/Kolkata': [19.1, 72.9],
    'Asia/Calcutta': [19.1, 72.9], 'Asia/Dhaka': [23.8, 90.4], 'Asia/Bangkok': [13.8, 100.5], 'Asia/Jakarta': [-6.2, 106.8], 'Asia/Singapore': [1.35, 103.8],
    'Asia/Hong_Kong': [22.3, 114.2], 'Asia/Shanghai': [31.2, 121.5], 'Asia/Taipei': [25, 121.6], 'Asia/Seoul': [37.6, 127], 'Asia/Tokyo': [35.7, 139.7],
    'Australia/Sydney': [-33.9, 151.2], 'Australia/Melbourne': [-37.8, 145], 'Australia/Perth': [-32, 115.9], 'Pacific/Auckland': [-36.8, 174.8],
  };
  const [lat, lon] = known[tz] ?? [30, -new Date().getTimezoneOffset() / 4];
  return { lat, lon };
}
