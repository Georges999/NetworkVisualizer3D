import { X } from 'lucide-react';
import { SLOTS, type Summary as Data, type SummaryLink } from '../data/model.ts';
import { model, useStore } from '../data/store.ts';
import { bytes, clock, duration } from '../format.ts';
import { AppIcon } from './icons.tsx';

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What happened between two moments: which apps talked, to whom, and in what order. */
export function Summary({ data }: { data: Data }) {
  const set = useStore((s) => s.set), setView = useStore((s) => s.setView);
  const { links } = data, down = links.reduce((s, l) => s + l.down, 0), up = links.reduce((s, l) => s + l.up, 0);
  const group = (key: 'app' | 'ip') => {
    const out = new Map<string, SummaryLink & { with: Set<string> }>();
    for (const l of links) {
      const g = out.get(l[key]);
      if (!g) out.set(l[key], { ...l, slots: [...l.slots], with: new Set([key === 'app' ? l.ip : l.app]) });
      else { g.down += l.down; g.up += l.up; g.fresh &&= l.fresh; l.slots.forEach((v, i) => { g.slots[i] += v; }); g.with.add(key === 'app' ? l.ip : l.app); }
    }
    return [...out.values()];
  };
  const size = (l: SummaryLink) => l.down + l.up, began = (l: SummaryLink) => l.slots.findIndex((v) => v > 0);
  const apps = group('app').sort((a, b) => size(b) - size(a));
  const hosts = group('ip').sort((a, b) => (data.kind === 'span' ? began(a) - began(b) : 0) || size(b) - size(a));
  const outside = hosts.filter((h) => model.hosts.get(h.ip)?.kind === 'internet');
  const networks = new Set(outside.map((h) => model.hosts.get(h.ip)?.org).filter(Boolean)).size;
  const countries = new Set(outside.filter((h) => model.reach(h.ip)?.possible).map((h) => model.hosts.get(h.ip)?.geo?.country).filter(Boolean)).size;
  const fresh = hosts.filter((h) => h.fresh).length, most = Math.max(1, ...hosts.flatMap((h) => h.slots));
  const sender = [...apps].sort((a, b) => b.up - a.up)[0];

  return (
    <aside className="inspector" aria-label={data.kind === 'away' ? 'While you were away' : 'What happened'}>
      <button className="icon-button close" onClick={() => set({ summary: null })} aria-label="Close summary" title="Close (Esc)"><X size={18} /></button>
      <div className="title"><div>
        <h2>{data.kind === 'away' ? 'While you were away' : `What happened in ${duration(data.to - data.from)}`}</h2>
        <p>{clock(data.from)} to {clock(data.to)}</p>
      </div></div>
      {!links.length ? <p className="hint">Nothing was sent or received.</p> : (
        <>
          <p className="lead">
            {data.kind === 'away' && <>No keyboard or mouse input for {duration(data.to - data.from)}. </>}
            {count(apps.length, 'app')} talked to {count(hosts.length, 'host')}{networks > 0 && <> on {count(networks, 'network')}</>}{countries > 0 && <> in {count(countries, 'country', 'countries')}</>}.
            {data.kind === 'away' && sender?.up > 0 && <> {model.apps.get(sender.app)?.name ?? sender.app} sent the most, {bytes(sender.up)}.</>}
            {data.hasBefore && fresh > 0 && <> {fresh === hosts.length ? 'None of the hosts were' : `${fresh} of the hosts ${fresh === 1 ? 'was' : 'were'} not`} in contact in the minutes before.</>}
          </p>
          <div className="pair"><span className="down">↓ {bytes(down)}<small>received</small></span><span className="up">↑ {bytes(up)}<small>sent</small></span></div>
          <h3>Apps</h3>
          <ul className="links">
            {apps.slice(0, 12).map((a) => (
              <li key={a.app}><button className="row" onClick={() => { setView('apps'); set({ selection: { kind: 'app', id: a.app } }); }}>
                <AppIcon app={model.apps.get(a.app)} />
                <span className="row-text"><b>{model.apps.get(a.app)?.name ?? a.app}</b><small>{count(a.with.size, 'host')}</small></span>
                <span className="live">{bytes(size(a))}</span>
              </button></li>
            ))}
          </ul>
          <h3>{data.kind === 'span' ? 'Hosts, in order of contact' : 'Hosts'}</h3>
          <ul className="links">
            {hosts.slice(0, 60).map((h) => (
              <li key={h.ip}><button className="row fall" onClick={() => {
                const inside = model.hosts.get(h.ip)?.kind !== 'internet';
                setView(inside ? 'lan' : 'world');
                set({ selection: { kind: inside ? 'device' : 'host', id: h.ip } });
              }}>
                <span className="row-text">
                  <b>{model.hostName(h.ip)}</b>
                  {h.slots.length > 0 && (
                    <svg viewBox={`0 0 ${SLOTS} 10`} preserveAspectRatio="none" aria-hidden>
                      {h.slots.map((v, i) => v > 0 && <rect key={i} x={i} width={0.85} y={10 - Math.max(2, Math.sqrt(v / most) * 10)} height={10} />)}
                    </svg>
                  )}
                  <small>{[...h.with].slice(0, 2).map((a) => model.apps.get(a)?.name ?? a).join(', ')}{data.hasBefore && h.fresh && ', new'}</small>
                </span>
                <span className="live">{bytes(size(h))}</span>
              </button></li>
            ))}
          </ul>
          {data.cut && <p className="hint">Only the last ten minutes are kept, so the beginning is missing.</p>}
          {data.kind === 'span' && <p className="hint">Other apps may have been busy at the same time, so not everything here belongs to one action.</p>}
        </>
      )}
    </aside>
  );
}
