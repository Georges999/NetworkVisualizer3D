/**
 * Bakes Natural Earth coastlines and borders into a distance-field texture, which stays
 * crisp at any zoom. Red: distance to the coast, 128 = shoreline, brighter inland.
 * Green: distance to the nearest border. Blue: distance out to sea, over a longer range.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PNG } from 'pngjs';
import { feature, mesh } from 'topojson-client';

const require = createRequire(import.meta.url);
const atlas = (f: string) => JSON.parse(readFileSync(require.resolve(`world-atlas/${f}`), 'utf8'));
const land = atlas('land-50m.json'), countries = atlas('countries-50m.json');

const S = 2, W = 2048 * S, H = 1024 * S, PAD = 256;
const X = (lon: number) => ((lon + 180) / 360) * W, Y = (lat: number) => ((90 - lat) / 180) * H;

const inside = new Uint8Array(W * H);
const rings: number[][][] = [];
for (const f of (feature(land, land.objects.land) as any).features ?? [feature(land, land.objects.land)])
  for (const poly of f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates) rings.push(...poly.map(unwrap));

/** Makes longitudes continuous across the antimeridian, and closes Antarctica through the pole. */
function unwrap(r: number[][]): number[][] {
  let shift = 0;
  const out = r.map(([x, y], i) => {
    if (i && Math.abs(x - r[i - 1][0]) > 180) shift += x < r[i - 1][0] ? 360 : -360;
    return [x + shift, y];
  });
  if (shift) out.push([out.at(-1)![0], -90], [out[0][0], -90], out[0]);
  return out;
}
for (let y = 0; y < H; y++) {
  const lat = 90 - ((y + 0.5) / H) * 180, xs: number[] = [];
  for (const r of rings)
    for (let i = 1; i < r.length; i++) {
      const [x0, y0] = r[i - 1], [x1, y1] = r[i];
      if (y0 > lat !== y1 > lat) xs.push(X(x0 + ((lat - y0) / (y1 - y0)) * (x1 - x0)));
    }
  xs.sort((a, b) => a - b);
  for (let i = 0; i + 1 < xs.length; i += 2)
    for (let x = Math.ceil(xs[i] - 0.5); x < xs[i + 1] - 0.5; x++) inside[y * W + ((x % W) + W) % W] = 1;
}

const border = new Uint8Array(W * H);
for (const line of (mesh(countries, countries.objects.countries, (a: unknown, b: unknown) => a !== b) as any).coordinates)
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = [X(line[i - 1][0]), Y(line[i - 1][1])], [bx, by] = [X(line[i][0]), Y(line[i][1])];
    const n = Math.ceil(Math.max(Math.abs(ax - bx), Math.abs(ay - by))) + 1;
    if (Math.abs(ax - bx) < W / 2)
      for (let k = 0; k <= n; k++) {
        const x = Math.min(W - 1, Math.floor(ax + ((bx - ax) * k) / n)), y = Math.min(H - 1, Math.floor(ay + ((by - ay) * k) / n));
        border[y * W + x] = 1;
      }
  }

/** Exact Euclidean distance to the nearest set pixel (Felzenszwalb & Huttenlocher), wrapping east–west. */
function distance(set: (i: number) => boolean): Float32Array {
  const w = W + PAD * 2, g = new Float32Array(w * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < w; x++) g[y * w + x] = set(y * W + ((x - PAD + W) % W)) ? 0 : 1e12;
  const pass = (n: number, at: (i: number) => number) => {
    const f = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) f[i] = g[at(i)];
    let k = 0;
    z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      let s: number;
      do { const p = v[k]; s = (f[q] + q * q - f[p] - p * p) / (2 * q - 2 * p); } while (s <= z[k] && --k >= 0);
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    for (let q = 0, j = 0; q < n; q++) { while (z[j + 1] < q) j++; g[at(q)] = (q - v[j]) ** 2 + f[v[j]]; }
  };
  for (let x = 0; x < w; x++) pass(H, (i) => i * w + x);
  for (let y = 0; y < H; y++) pass(w, (i) => y * w + i);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = Math.sqrt(g[y * w + x + PAD]);
  return out;
}

const toLand = distance((i) => !!inside[i]), toSea = distance((i) => !inside[i]), toBorder = distance((i) => !!border[i]);
const png = new PNG({ width: W / S, height: H / S, colorType: 2 });
const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
for (let y = 0; y < H / S; y++)
  for (let x = 0; x < W / S; x++) {
    let a = 0, b = 0, c = 0;
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const k = (y * S + j) * W + x * S + i;
      a += toSea[k] - toLand[k]; b += toBorder[k]; c += toLand[k];
    }
    const n = S * S * S, o = (y * (W / S) + x) * 4;
    png.data[o] = byte(128 + (a / n) * 16);
    png.data[o + 1] = byte((b / n) * 32);
    png.data[o + 2] = byte((c / n) * 4);
    png.data[o + 3] = 255;
  }
mkdirSync(new URL('../web/public/', import.meta.url), { recursive: true });
writeFileSync(new URL('../web/public/earth-sdf.png', import.meta.url), PNG.sync.write(png, { colorType: 2 }));
