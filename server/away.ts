/** Adds up the traffic of each stretch without input, so it can be shown when someone is back. */
import type { Away, Frame } from '../shared/types.ts';

/** Shorter breaks aren't worth a report. */
export const AWAY_MS = 5 * 60_000;
const MAX_LINKS = 2000;

export class AwayWatch {
  private current: Away | null = null;
  last?: Away;

  /** Call for every sample. Returns a report when a stretch has just ended. */
  sample(frame: Frame, idle: number | undefined, history: Frame[]): Away | undefined {
    if (idle === undefined) return;
    const since = frame.t - idle;
    // Someone was here since the last sample seen, for instance while capture was down.
    if (this.current && idle >= AWAY_MS && since > this.current.to) {
      const done = this.current;
      this.current = null;
      return (this.last = done);
    }
    if (this.current) {
      if (idle >= AWAY_MS) { this.add(frame); this.current.to = frame.t; return; }
      const done = this.current;
      this.current = null;
      return (this.last = done);
    }
    if (idle < AWAY_MS || !history.length) return;
    // It took five quiet minutes to be sure, so count those too.
    this.current = { from: Math.max(since, history[0].t), to: frame.t, links: {} };
    for (const f of history) if (f.t > this.current.from) this.add(f);
  }

  /** Hosts that reports still refer to. */
  hosts(): Set<string> {
    return new Set([this.current, this.last].flatMap((a) => Object.keys(a?.links ?? {}).map((id) => id.slice(id.lastIndexOf('|') + 1))));
  }

  private add(f: Frame) {
    const links = this.current!.links;
    for (const id in f.act) {
      if (id.startsWith('nv3d|')) continue;
      const l = links[id];
      if (l) { l[0] += f.act[id][0]; l[1] += f.act[id][1]; }
      else if (Object.keys(links).length < MAX_LINKS) links[id] = [f.act[id][0], f.act[id][1]];
    }
  }
}
