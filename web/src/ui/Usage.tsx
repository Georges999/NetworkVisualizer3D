import { X } from 'lucide-react';
import { useState } from 'react';
import { model, send, useStore } from '../data/store.ts';
import { bytes } from '../format.ts';
import { AppIcon } from './icons.tsx';

const RANGES = [['Today', 1], ['7 days', 7], ['30 days', 30]] as const;
const dayName = (day: string) => new Date(`${day}T12:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });

/** The local calendar days ending today, oldest first. */
function lastDays(n: number, end = new Date()): string[] {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (n - 1 - i));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
}

/** Data used per app over days, from what the collector remembers. */
export function Usage() {
  const { set, setView, source } = useStore();
  useStore((s) => s.rev);
  const [range, setRange] = useState<number>(7);
  const m = model.memory;
  const byDay = new Map(m?.days.map((d) => [d.day, d.apps])), days = lastDays(range), totals = new Map<string, [number, number]>();
  const bars = days.map((day) => {
    let down = 0, up = 0;
    for (const [app, [d, u]] of Object.entries(byDay.get(day) ?? {})) {
      const t = totals.get(app) ?? [0, 0];
      totals.set(app, [t[0] + d, t[1] + u]);
      down += d; up += u;
    }
    return { day, down, up, known: byDay.has(day) };
  });
  const apps = [...totals].sort((a, b) => b[1][0] + b[1][1] - a[1][0] - a[1][1]), most = apps.length ? apps[0][1][0] + apps[0][1][1] : 1;
  const top = Math.max(1, ...bars.map((b) => b.down + b.up)), sum = bars.reduce((s, b) => [s[0] + b.down, s[1] + b.up], [0, 0]), missing = bars.filter((b) => !b.known).length;
  return (
    <aside className="inspector" aria-label="Data used">
      <button className="icon-button close" onClick={() => set({ usage: false })} aria-label="Close data used" title="Close (Esc)"><X size={18} /></button>
      <div className="title"><div><h2>Data used</h2></div></div>
      {!m?.on ? (
        <>
          <p className="hint">Daily totals are off, so there is nothing to show.</p>
          {source === 'live' && <button className="action" onClick={() => send({ type: 'remember', on: true })}>Turn on daily totals</button>}
        </>
      ) : (
        <>
          <div className="order ranges">{RANGES.map(([name, n]) => <button key={n} aria-pressed={range === n} onClick={() => setRange(n)}>{name}</button>)}</div>
          <div className="pair"><span className="down">↓ {bytes(sum[0])}<small>received</small></span><span className="up">↑ {bytes(sum[1])}<small>sent</small></span></div>
          {range > 1 && (
            <div className="days" role="img" aria-label={`Data per day, most on ${dayName(bars.reduce((a, b) => (b.down + b.up > a.down + a.up ? b : a)).day)}`}>
              {bars.map((b) => <span key={b.day} title={`${dayName(b.day)}: ${b.known ? `${bytes(b.down)} received, ${bytes(b.up)} sent` : 'not running'}`} data-off={!b.known || undefined}><i className="u" style={{ height: `${(b.up / top) * 100}%` }} /><i className="d" style={{ height: `${(b.down / top) * 100}%` }} /></span>)}
            </div>
          )}
          <h3>Apps</h3>
          <ul className="links">
            {apps.slice(0, 60).map(([app, [d, u]]) => {
              const known = model.appByName(app);
              return (
                <li key={app}><button className="row" disabled={!known} onClick={() => { setView('apps'); set({ selection: { kind: 'app', id: known!.id } }); }}>
                  <AppIcon app={known ?? { name: app }} />
                  <span className="row-text"><b>{app}</b><span className="share"><i style={{ width: `${Math.max(0.5, ((d + u) / most) * 100)}%` }} /></span></span>
                  <span className="live">{bytes(d + u)}</span>
                </button></li>
              );
            })}
          </ul>
          <p className="hint">Counted only while the collector runs{missing > 0 && range > 1 ? `; ${missing} of these ${range} days have no data` : ''}. Kept on this computer: totals and network operators per app for a month, and the hardware addresses of devices seen, to recognise new ones. No sites or IP addresses.</p>
          {source === 'live' && <p className="hint"><button className="link" onClick={() => send({ type: 'forget' })}>Forget all of this</button> or <button className="link" onClick={() => send({ type: 'remember', on: false })}>turn it off</button>. Names you gave to devices stay either way.</p>}
        </>
      )}
    </aside>
  );
}
