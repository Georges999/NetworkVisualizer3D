import { Radar } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { rate, bytes } from '../format.ts';
import { place, type Rate } from '../data/model.ts';
import { model, send, useStore, type Selection } from '../data/store.ts';
import type { Moment } from './hooks.ts';
import { AppIcon, DeviceIcon, deviceLabel } from './icons.tsx';

interface Row { sel: NonNullable<Selection>; icon?: ReactNode; name: string; sub: string; live?: Rate; total: number; dim?: boolean }

/** The scene's contents as a list. What it lists follows the view. */
export function SideList({ moment }: { moment: Moment }) {
  const { view, selection, set } = useStore();
  const [order, setOrder] = useState<'now' | 'total'>('now');
  const rows = useMemo(() => {
    const links = moment.links.filter((l) => l.app !== 'nv3d' && model.hosts.get(l.ip)?.kind !== 'multicast');
    if (view === 'lan')
      return model.devices.map((d): Row => ({
        sel: { kind: 'device', id: d.ip }, icon: <DeviceIcon type={d.type} />, name: d.self ? 'This computer' : d.name ?? d.vendor ?? d.ip,
        sub: d.online ? [deviceLabel(d.type), d.vendor].filter((x, i, a) => x && a.indexOf(x) === i).join(', ') : 'Offline', live: moment.rates.hosts.get(d.ip), total: 0, dim: !d.online,
      })).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const by = Map.groupBy(links.filter((l) => view === 'apps' || model.hosts.get(l.ip)?.kind === 'internet'), (l) => (view === 'apps' ? l.app : l.ip));
    const out = [...by].map(([id, ls]): Row => {
      const total = ls.reduce((s, l) => s + l.down + l.up, 0);
      if (view === 'apps') {
        const a = model.apps.get(id), hosts = new Set(ls.map((l) => l.ip)).size;
        return { sel: { kind: 'app', id }, icon: <AppIcon app={a} />, name: a?.name ?? id, sub: `${hosts} ${hosts === 1 ? 'host' : 'hosts'}, ${bytes(total)}`, live: moment.rates.apps.get(id), total };
      }
      const h = model.hosts.get(id);
      return { sel: { kind: 'host', id }, name: model.hostName(id), sub: (model.reach(id)?.possible === false ? 'Near you' : place(h?.geo)) || h?.org || 'Unknown place', live: moment.rates.hosts.get(id), total };
    });
    // Large services answer from several addresses under one name; tell them apart.
    const names = new Map<string, number>();
    for (const r of out) names.set(r.name, (names.get(r.name) ?? 0) + 1);
    if (view === 'world') for (const r of out) if (names.get(r.name)! > 1 && r.name !== r.sel.id) r.sub += `, ${r.sel.id}`;
    const now = (r: Row) => (r.live ? r.live[0] + r.live[1] : 0);
    return out.sort((a, b) => (order === 'now' ? bucket(now(b)) - bucket(now(a)) : 0) || b.total - a.total);
  }, [moment, view, order]);

  const { scan, self } = model;
  return (
    <section className="side" aria-label={view === 'apps' ? 'Apps' : view === 'lan' ? 'Devices' : 'Hosts'}>
      <div className="side-head">
        <h2>{view === 'apps' ? `${rows.length} apps online` : view === 'lan' ? `${rows.length} devices` : `${rows.length} hosts`}</h2>
        {view === 'lan'
          ? <button className="text-button" disabled={scan.running || useStore.getState().source === 'recording'} onClick={() => send({ type: 'scan' })} title={`Look for every device on ${self.ip}/${self.prefix ?? 24}`}>
              <Radar size={15} aria-hidden />{scan.running ? `Scanning ${Math.round((scan.done / Math.max(1, scan.total)) * 100)}%` : 'Scan'}
            </button>
          : <div className="order" role="group" aria-label="Sort by">
              <button aria-pressed={order === 'now'} onClick={() => setOrder('now')}>Busiest</button>
              <button aria-pressed={order === 'total'} onClick={() => setOrder('total')}>Most data</button>
            </div>}
      </div>
      {rows.length === 0 && <p className="empty">{view === 'lan' ? 'No devices found yet. Scan to look for them.' : 'No connections right now. Open a website and it will appear here.'}</p>}
      <ul onPointerLeave={() => set({ hover: null })}>
        {rows.map((r) => {
          const on = selection?.kind === r.sel.kind && selection.id === r.sel.id;
          return (
            <li key={r.sel.id}>
              <button className="row" aria-pressed={on} data-dim={r.dim || undefined} onClick={() => set({ selection: on ? null : r.sel })} onPointerEnter={() => set({ hover: r.sel })}>
                {r.icon}
                <span className="row-text"><b title={r.name}>{r.name}</b><small>{r.sub}</small></span>
                <Live value={r.live} />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** This computer, the router, then the rest, with offline devices last. */
function rank(r: Row): number {
  const d = model.devices.find((x) => x.ip === r.sel.id);
  return d?.self ? 0 : d?.gateway ? 1 : r.dim ? 3 : 2;
}

/** Coarse steps, so rows don't swap places on every flicker. */
const bucket = (n: number) => (n < 200 ? 0 : Math.floor(Math.log10(n) * 1.5));

export function Live({ value }: { value?: Rate }) {
  if (!value || value[0] + value[1] < 1) return null;
  const main = value[0] >= value[1] ? 0 : 1;
  return <span className={`live ${main ? 'up' : 'down'}`} title={`${rate(value[0])} down, ${rate(value[1])} up`}>{main ? '↑' : '↓'} {rate(value[main])}</span>;
}
