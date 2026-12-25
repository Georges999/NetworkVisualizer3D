/** Turns traffic into quiet notes: low for received, high for sent. Off until asked for. */
import type { Frame } from '../../../shared/types.ts';

/** A pentatonic scale, so any combination sounds fine. */
const SCALE = [0, 2, 4, 7, 9], MAX_NOTES = 4;
let ctx: AudioContext | undefined, out: GainNode | undefined;

const pitch = (id: string) => { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return SCALE[h % 5] + 12 * ((h >>> 4) % 2); };

export function setSound(on: boolean) {
  if (!on) { void ctx?.suspend(); return; }
  if (!ctx) {
    ctx = new AudioContext();
    out = ctx.createGain();
    out.gain.value = 0.16;
    const soft = ctx.createBiquadFilter();
    soft.type = 'lowpass';
    soft.frequency.value = 1800;
    out.connect(soft).connect(ctx.destination);
  }
  void ctx.resume();
}

/** The busiest apps of one sample, one note each, spread over its length. */
export function play(f: Frame) {
  if (!ctx || !out || ctx.state !== 'running' || document.hidden) return;
  const apps = new Map<string, [number, number]>();
  for (const id in f.act) {
    const app = id.slice(0, id.lastIndexOf('|')), v = apps.get(app) ?? [0, 0];
    v[0] += f.act[id][0]; v[1] += f.act[id][1];
    apps.set(app, v);
  }
  const busy = [...apps].filter(([, v]) => v[0] + v[1] > 400).sort((a, b) => b[1][0] + b[1][1] - a[1][0] - a[1][1]).slice(0, MAX_NOTES);
  busy.forEach(([app, [down, up]], i) => {
    const at = ctx!.currentTime + (i / MAX_NOTES) * Math.min(0.5, f.dt / 1000), loud = Math.min(1, Math.log10(down + up) / 6.5);
    const o = ctx!.createOscillator(), g = ctx!.createGain();
    o.type = up > down ? 'triangle' : 'sine';
    o.frequency.value = 110 * 2 ** ((pitch(app) + (up > down ? 24 : 0)) / 12);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(loud * 0.5, at + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0008, at + 0.9);
    o.connect(g).connect(out!);
    o.start(at);
    o.stop(at + 1);
  });
}
