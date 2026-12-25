import { Pause, Play, Square, Timer } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { HISTORY_FRAMES } from '../../../shared/types.ts';
import { clock, rate } from '../format.ts';
import { goTo, model, toggleMeasuring, togglePlay, useStore } from '../data/store.ts';
import { COLOR } from '../palette.ts';
import type { Moment } from './hooks.ts';

/** Ten minutes of traffic, received above the line and sent below. Click to look back, drag to sum up a stretch. */
export function Timeline({ moment }: { moment: Moment }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { cursor, playing, source, summary, measuring, set } = useStore();
  const drag = useRef<{ x: number; t: number; mode: 'press' | 'scrub' | 'range' } | null>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const n = model.frames.length;
  // Recordings fill the width; live data grows in from the right.
  const span = source === 'recording' ? Math.max(2, n) : HISTORY_FRAMES;

  useEffect(() => {
    const o = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    o.observe(canvas.current!);
    return () => o.disconnect();
  }, []);

  useEffect(() => {
    const c = canvas.current!, dpr = Math.min(2, devicePixelRatio), H = 48;
    if (!width) return;
    if (c.width !== Math.round(width * dpr)) { c.width = Math.round(width * dpr); c.height = H * dpr; }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, H);
    // Columns group the same samples every time, so the shape slides without shimmering.
    const perBar = Math.max(1, Math.round((span / width) * 3)), BAR = (width / (span - 1)) * perBar;
    const cols = new Map<number, [number, number, number]>();
    const column = (i: number) => (model.dropped + i) / perBar, end = column(n - 1);
    model.frames.forEach((f, i) => {
      const k = Math.floor(column(i)), v = cols.get(k) ?? [0, 0, 0];
      for (const id in f.act) { v[0] += f.act[id][0]; v[1] += f.act[id][1]; }
      v[2] += f.dt;
      cols.set(k, v);
    });
    let max = 20_000;
    for (const v of cols.values()) max = Math.max(max, (v[0] / v[2]) * 1000, (v[1] / v[2]) * 1000);
    const mid = Math.round(H * 0.62), h = (v: number[], i: number, room: number) => Math.sqrt(((v[i] / v[2]) * 1000) / max) * room;
    const at = cursor === null ? Infinity : Math.floor(column(cursor));
    for (const [k, v] of cols) {
      const x = width - (end - k) * BAR;
      if (x < -BAR) continue;
      g.globalAlpha = k > at ? 0.3 : 1;
      g.fillStyle = COLOR.down;
      const w = Math.max(1, BAR * 0.7);
      if (v[0]) g.fillRect(x, mid - Math.max(1, h(v, 0, mid - 2)), w, Math.max(1, h(v, 0, mid - 2)));
      g.fillStyle = COLOR.up;
      if (v[1]) g.fillRect(x, mid + 1, w, Math.max(1, h(v, 1, H - mid - 2)));
    }
    g.globalAlpha = 0.35;
    g.fillStyle = COLOR.mist;
    g.fillRect(0, mid, width, 1);
  }, [moment, width, cursor, n, span]);

  const indexAt = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return Math.round(n - 1 - ((r.right - e.clientX) / r.width) * (span - 1));
  };
  const seek = (i: number) => goTo(i >= n - 2 && source !== 'recording' ? null : i, false);
  const time = (i: number) => model.frames[Math.max(0, Math.min(n - 1, i))].t;
  /** The marked stretch, as positions along the track. */
  const span0 = summary?.kind === 'span' ? [summary.from, summary.to] : measuring !== null ? [measuring, moment.frame?.t ?? measuring] : null;
  const mark = span0 && [Math.min(...span0), Math.max(...span0)].map((t) => { const i = model.frames.findIndex((f) => f.t >= t); return i < 0 ? n - 1 : i; });
  const x = (i: number) => `${100 - ((n - 1 - i) / (span - 1)) * 100}%`;
  const total = moment.rates.total, measured = model.capture.mode === 'packets';
  const speed = (v: number) => measured ? <b>{rate(v)}</b> : <b className="unknown">Not measured</b>;
  const shown = hover !== null && hover >= 0 && hover < n ? hover : null;

  return (
    <footer>
      <button className="icon-button play" onClick={togglePlay} aria-label={cursor === null ? 'Pause' : playing ? 'Pause' : 'Play'} title="Pause or play (Space)">
        {cursor === null || playing ? <Pause size={18} /> : <Play size={18} />}
      </button>
      <button className="icon-button play" onClick={toggleMeasuring} aria-pressed={measuring !== null} aria-label={measuring === null ? 'Measure what happens next' : 'Stop measuring'} title={measuring === null ? 'Measure what happens next (M)' : 'Stop and show what happened (M)'}>
        {measuring === null ? <Timer size={18} /> : <Square size={14} fill="currentColor" />}
      </button>
      <div className="totals">
        <span className="down" title="Receiving"><i>↓ <span>Received</span></i>{speed(total[0])}</span>
        <span className="up" title="Sending"><i>↑ <span>Sent</span></i>{speed(total[1])}</span>
      </div>
      <div
        className="track" role="slider" tabIndex={0} aria-label="Timeline" aria-valuemin={0} aria-valuemax={Math.max(0, n - 1)} aria-valuenow={cursor ?? n - 1}
        aria-valuetext={cursor === null ? 'Live' : clock(model.frames[cursor]?.t ?? 0)}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const i = indexAt(e), px = width / (span - 1);
          drag.current = { x: e.clientX, t: time(i), mode: cursor !== null && Math.abs(i - cursor) * px < 9 ? 'scrub' : 'press' };
        }}
        onPointerMove={(e) => {
          const i = indexAt(e), d = drag.current;
          setHover(i);
          if (!d) return;
          if (d.mode === 'press' && measuring === null && Math.abs(e.clientX - d.x) > (e.pointerType === 'mouse' ? 5 : 12)) { d.mode = 'range'; set({ selection: null }); }
          if (d.mode === 'scrub') seek(i);
          else if (d.mode === 'range') set({ summary: model.span(d.t, time(i)) });
        }}
        onPointerUp={(e) => { if (drag.current?.mode === 'press') seek(indexAt(e)); drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
        onPointerLeave={() => setHover(null)}
        onKeyDown={(e) => {
          const d = { ArrowLeft: -4, ArrowRight: 4, PageUp: -60, PageDown: 60 }[e.key];
          if (d) { e.preventDefault(); const i = (cursor ?? n - 1) + d; goTo(i >= n - 1 && source !== 'recording' ? null : i, false); }
          if (e.key === 'Home') goTo(0, false);
          if (e.key === 'End') goTo(source === 'recording' ? n - 1 : null);
        }}
      >
        {mark && <span className="mark" style={{ left: `max(0%, ${x(mark[0])})`, right: `calc(100% - ${x(mark[1])})` }} />}
        <canvas ref={canvas} />
        {shown !== null && <span className="tip" style={{ left: `clamp(32px, ${x(shown)}, calc(100% - 32px))` }}>{clock(model.frames[shown].t)}</span>}
        {cursor !== null && <span className="cursor" style={{ left: x(cursor) }} />}
      </div>
      {source === 'recording'
        ? <span className="now">{clock(moment.frame?.t ?? 0)}</span>
        : <button className="now" aria-pressed={cursor === null} onClick={() => goTo(null)} title="Follow the present (L)">{cursor === null ? 'Live' : <>{clock(moment.frame?.t ?? 0)}<small>Back to live</small></>}</button>}
    </footer>
  );
}
