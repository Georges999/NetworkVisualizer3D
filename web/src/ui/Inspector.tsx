import { Check, Copy as CopyIcon, Route, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Link } from '../../../shared/types.ts';
import { ago, bytes, km, ms, rate } from '../format.ts';
import { place } from '../data/model.ts';
import { EVERYWHERE_KM } from '../data/physics.ts';
import { model, send, useStore, type Selection } from '../data/store.ts';
import { AppIcon, DeviceIcon, deviceLabel } from './icons.tsx';
import type { Moment } from './hooks.ts';

const NAME_SOURCE = {
  dns: 'from a name lookup', tls: 'from the secure handshake', quic: 'from the QUIC handshake', cache: 'from the system name cache',
  ptr: 'from the address owner', lan: 'announced by the device',
};

export function Inspector({ moment, selection }: { moment: Moment; selection: NonNullable<Selection> }) {
  const set = useStore((s) => s.set);
  const panel = useRef<HTMLElement>(null);
  // With the keyboard, move into the panel, and back to where you were when it closes.
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null, el = panel.current!;
    if (from?.matches(':focus-visible')) el.focus();
    return () => { if (el.contains(document.activeElement) && from?.isConnected) from.focus(); };
  }, []);
  return (
    <aside className="inspector" aria-label="Details" ref={panel} tabIndex={-1}>
      <button className="icon-button close" onClick={() => set({ selection: null })} aria-label="Close details" title="Close (Esc)"><X size={18} /></button>
      {selection.kind === 'app' ? <AppDetails id={selection.id} moment={moment} /> : selection.kind === 'host' ? <HostDetails ip={selection.id} moment={moment} /> : <DeviceDetails ip={selection.id} moment={moment} />}
    </aside>
  );
}

function Title({ icon, name, children }: { icon?: ReactNode; name: string; children?: ReactNode }) {
  return <div className="title">{icon}<div><h2>{name}</h2>{children && <p>{children}</p>}</div></div>;
}
/** Text with a button that copies it. */
function Copy({ text, children }: { text: string; children?: ReactNode }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1500); return () => clearTimeout(t); }, [done]);
  return (
    <span className="copy">{children ?? text}
      <button onClick={() => void navigator.clipboard?.writeText(text).then(() => setDone(true), () => {})} aria-label={done ? 'Copied' : `Copy ${text}`} title={done ? 'Copied' : 'Copy'}>{done ? <Check size={13} /> : <CopyIcon size={13} />}</button>
    </span>
  );
}

/** The device's name, which can be changed when there is a hardware address to remember it by. */
function Rename({ mac, name, renamed }: { mac: string; name: string; renamed?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  if (text === null) return <button className="link" onClick={() => setText(renamed ? name : '')}>{renamed ? 'Change name' : 'Give it a name'}</button>;
  return (
    <form className="rename" onSubmit={(e) => { e.preventDefault(); send({ type: 'rename', mac, name: text }); setText(null); }}>
      <input autoFocus maxLength={40} value={text} placeholder={name} aria-label="Device name" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setText(null); } }} />
      <button className="link">Save</button>
    </form>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return <dl>{rows.map(([k, v]) => v !== undefined && v !== '' && v !== null && <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

/** The last two minutes of traffic, mirrored: received above the line, sent below. */
function Flow({ moment, match, links }: { moment: Moment; match: (app: string, ip: string) => boolean; links: Link[] }) {
  const N = 60, STEP = 4;
  const bars = useMemo(() => {
    const out: [number, number][] = [];
    // Aligned to whole groups of frames, so bars scroll instead of flickering.
    const end = moment.frame ? Math.floor(moment.frame.t / 2000) : 0;
    const groups = new Map<number, [number, number]>();
    for (let i = moment.index; i >= 0 && i > moment.index - N * STEP - STEP; i--) {
      const f = model.frames[i], g = groups.get(Math.floor(f.t / 2000)) ?? [0, 0];
      for (const id in f.act) {
        const cut = id.lastIndexOf('|');
        if (match(id.slice(0, cut), id.slice(cut + 1))) { g[0] += f.act[id][0]; g[1] += f.act[id][1]; }
      }
      groups.set(Math.floor(f.t / 2000), g);
    }
    for (let k = end - N + 1; k <= end; k++) out.push(groups.get(k) ?? [0, 0]);
    return out;
  }, [moment, match]);
  const max = Math.max(1000, ...bars.flat()), h = (v: number) => Math.sqrt(v / max) * 30;
  const down = links.reduce((s, l) => s + l.down, 0), up = links.reduce((s, l) => s + l.up, 0);
  const live = links.reduce((s, l) => { const r = moment.rates.links.get(l.id); return r ? [s[0] + r[0], s[1] + r[1]] : s; }, [0, 0]);
  if (model.capture.mode === 'connections') return <p className="hint">Traffic can't be measured without packet capture. Install Npcap to see it.</p>;
  return (
    <div className="flow">
      <div className="flow-row down"><span>Received</span><b>{bytes(down)}</b><span>{rate(live[0])}</span></div>
      <svg viewBox={`0 0 ${N * 5} 62`} preserveAspectRatio="none" role="img" aria-label="Traffic over the last two minutes">
        {bars.map(([d, u], i) => <g key={i}>{d > 0 && <rect className="d" x={i * 5} width={3.6} y={30 - h(d)} height={Math.max(0.8, h(d))} />}{u > 0 && <rect className="u" x={i * 5} width={3.6} y={32} height={Math.max(0.8, h(u))} />}</g>)}
      </svg>
      <div className="flow-row up"><span>Sent</span><b>{bytes(up)}</b><span>{rate(live[1])}</span></div>
    </div>
  );
}

function Links({ links, by, moment }: { links: Link[]; by: 'app' | 'host'; moment: Moment }) {
  const set = useStore((s) => s.set);
  if (!links.length) return null;
  const sorted = [...links].sort((a, b) => b.down + b.up - a.down - a.up);
  return (
    <>
      <h3>{by === 'host' ? `Talks to ${links.length} ${links.length === 1 ? 'host' : 'hosts'}` : 'Used by'}</h3>
      <ul className="links" onPointerLeave={() => set({ hover: null })}>
        {sorted.slice(0, 80).map((l) => {
          const h = model.hosts.get(l.ip), a = model.apps.get(l.app);
          return (
            <li key={l.id}>
              <button className="row" onPointerEnter={() => set({ hover: by === 'host' ? { kind: 'host', id: l.ip } : { kind: 'app', id: l.app } })}
                onClick={() => set({ selection: by === 'host' ? { kind: h?.kind === 'internet' ? 'host' : 'device', id: l.ip } : { kind: 'app', id: l.app } })}>
                {by === 'app' && <AppIcon app={a} />}
                <span className="row-text"><b title={h?.name ?? l.ip}>{by === 'host' ? model.hostName(l.ip) : a?.name ?? l.app}</b><small className={l.plaintext ? 'plain' : undefined}>{l.service}{l.plaintext && ', not encrypted'}</small></span>
                <span className="live">{bytes(l.down + l.up)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function AppDetails({ id, moment }: { id: string; moment: Moment }) {
  const app = model.apps.get(id);
  const links = moment.links.filter((l) => l.app === id);
  const match = useMemo(() => (a: string) => a === id, [id]);
  const listening = model.listeners.filter((l) => l.app === id && l.exposed);
  const date = new Date().toLocaleDateString('sv'), today = model.memory?.days.find((d) => d.day === date)?.apps, todayUsed = app && today && Object.hasOwn(today, app.name) ? today[app.name] : undefined;
  const countries = new Set(links.filter((l) => model.reach(l.ip)?.possible).map((l) => model.hosts.get(l.ip)?.geo?.country).filter(Boolean));
  return (
    <>
      <Title icon={<AppIcon app={app} size={36} />} name={app?.name ?? id}>{app?.exe}</Title>
      <Flow moment={moment} match={match} links={links} />
      <Facts rows={[
        ['Today', todayUsed && bytes(todayUsed[0] + todayUsed[1])],
        ['Open connections', links.reduce((s, l) => s + l.open, 0)],
        ['Countries', countries.size ? [...countries].slice(0, 6).join(', ') + (countries.size > 6 ? ` and ${countries.size - 6} more` : '') : undefined],
        ['Accepts connections on', listening.length ? listening.slice(0, 6).map((l) => (l.service ? `${l.service} (${l.port})` : l.port)).join(', ') : undefined],
        ['Location on disk', app?.path && <Copy text={app.path}><span className="path">{app.path}</span></Copy>],
      ]} />
      <Links links={links} by="host" moment={moment} />
    </>
  );
}

function HostDetails({ ip, moment }: { ip: string; moment: Moment }) {
  const { view, setView, source } = useStore();
  const h = model.hosts.get(ip), links = moment.all.filter((l) => l.ip === ip);
  const match = useMemo(() => (_: string, x: string) => x === ip, [ip]);
  const rtt = model.rtt(ip), r = model.reach(ip), trace = model.traces.get(ip);
  if (!h) return <Title name={ip}>No longer connected</Title>;
  return (
    <>
      <Title name={model.hostName(ip)}>{r && !r.possible ? 'Near you' : place(h.geo) || 'Location unknown'}</Title>
      <Flow moment={moment} match={match} links={links} />
      {r && rtt !== undefined && <Distance {...r} rtt={rtt} listed={place(h.geo)} />}
      <Facts rows={[
        ['Address', <Copy text={ip} />],
        ['Host name', h.name && <Copy text={h.name}>{h.name} <small>{NAME_SOURCE[h.nameFrom!]}</small></Copy>],
        ['Network', h.org && `${h.org}${h.asn ? ` (AS${h.asn})` : ''}`],
        ['Service', [...new Set(links.map((l) => l.service))].join(', ')],
        ['Last active', links.length ? ago((moment.frame?.t ?? Date.now()) - Math.max(...links.map((l) => l.last))) : undefined],
      ]} />
      {source !== 'recording' && (
        <button className="action" disabled={!!trace && !trace.done} onClick={() => { if (view !== 'world') setView('world'); send({ type: 'trace', ip }); }}>
          <Route size={16} aria-hidden />{trace && !trace.done ? 'Tracing route…' : trace ? 'Trace route again' : 'Trace route'}
        </button>
      )}
      {trace && (
        <>
          <ol className="hops">
            {trace.hops.map((hop) => (
              <li key={hop.ttl} value={hop.ttl}>
                <span className="ttl">{hop.ttl}</span>
                {hop.ip ? <span className="row-text"><b title={hop.name ?? hop.ip}>{hop.name ?? hop.ip}</b><small>{[hop.org, hop.geo?.city].filter(Boolean).join(', ') || 'Private address'}</small></span> : <span className="row-text"><small>Didn't answer</small></span>}
                {hop.rtt !== undefined && <span className="live">{hop.rtt < 1 ? '<1 ms' : `${Math.round(hop.rtt)} ms`}</span>}
              </li>
            ))}
          </ol>
          {trace.done && (trace.error || !trace.reached) && <p className="hint">{trace.error ?? "The host itself didn't answer. Many servers ignore these probes."}</p>}
        </>
      )}
      <Links links={links} by="app" moment={moment} />
      {h.geo && source !== 'demo' && <p className="credit"><a href="https://db-ip.com" target="_blank" rel="noreferrer">IP geolocation by DB-IP</a></p>}
    </>
  );
}

/** Compares the measured round trip with the fastest one physics allows. */
function Distance({ km: d, fastestMs, possible, rtt, limitKm, listed }: { km: number; fastestMs: number; possible: boolean; rtt: number; limitKm?: number; listed: string }) {
  if (!possible)
    return <p className="note">Listed in {listed}, {km(d)} away. But it answers in {ms(rtt)}, and light in fibre needs {ms(fastestMs)} to get there and back. The server is really within about {km(Math.max(100, limitKm!))} of you: somewhere inside the circle on the globe.</p>;
  const share = Math.min(1, fastestMs / rtt), anywhere = limitKm! >= EVERYWHERE_KM;
  return (
    <div className="distance">
      <div className="flow-row"><span>Round trip</span><b>{ms(rtt)}</b><span>{km(d)}</span></div>
      <div className="bar" role="img" aria-label={`Light takes ${ms(fastestMs)} of the ${ms(rtt)}`}><i style={{ width: `${Math.max(1, share * 100)}%` }} /></div>
      <p>Light in fibre needs at least {ms(fastestMs)}. The rest is detours and equipment. {anywhere ? 'In that time it could have reached anywhere on Earth.' : 'The circle on the globe is as far as it could have gone.'}</p>
    </div>
  );
}

function DeviceDetails({ ip, moment }: { ip: string; moment: Moment }) {
  const source = useStore((s) => s.source);
  const d = model.devices.find((x) => x.ip === ip), links = moment.all.filter((l) => l.ip === ip && l.app !== 'nv3d');
  const match = useMemo(() => (a: string, x: string) => x === ip && a !== 'nv3d', [ip]);
  if (!d) return <><Title name={model.hostName(ip)}>{ip}</Title><Flow moment={moment} match={match} links={links} /><Links links={links} by="app" moment={moment} /></>;
  const listening = model.listeners.filter((l) => l.exposed);
  return (
    <>
      <Title icon={<span className="device-icon"><DeviceIcon type={d.type} size={24} /></span>} name={d.self ? 'This computer' : d.name ?? d.vendor ?? d.ip}>{deviceLabel(d.type)}{!d.online && ', offline'}</Title>
      {d.mac && !d.self && source === 'live' && <p className="under"><Rename key={d.mac} mac={d.mac} name={d.name ?? ''} renamed={d.renamed} /></p>}
      {d.evidence.length > 0 && !d.self && <div className="note"><b>Why we think so</b><ul>{d.evidence.map((e) => <li key={e}>{e}</li>)}</ul></div>}
      {!d.self && links.length > 0 && <Flow moment={moment} match={match} links={links} />}
      <Facts rows={[
        ['Name', d.self ? model.self.hostname : undefined],
        ['System', d.self ? model.self.os : undefined],
        ['Address', <Copy text={d.ip} />],
        ['Hardware address', d.mac && <Copy text={d.mac}>{d.mac}{d.privateMac && ' (private)'}</Copy>],
        ['Made by', d.vendor], ['Model', d.model],
        ['Offers', d.services.join(', ')],
        ['Response time', d.rtt !== undefined && !d.self ? ms(d.rtt) : undefined],
        ['Last seen', d.self ? undefined : ago(Date.now() - d.last)],
      ]} />
      {!d.self && links.length === 0 && <p className="hint">This computer isn't talking to it. Traffic between other devices isn't visible from here.</p>}
      {d.self && listening.length > 0 && (
        <>
          <h3>Accepts connections on {listening.length} {listening.length === 1 ? 'port' : 'ports'}</h3>
          <ul className="links">{listening.map((l) => (
            <li key={`${l.proto}${l.port}${l.app}`}><div className="row"><AppIcon app={model.apps.get(l.app)} /><span className="row-text"><b>{model.apps.get(l.app)?.name ?? l.app}</b><small>{l.service ?? 'Unknown service'}</small></span><span className="live">{l.port} {l.proto.toUpperCase()}</span></div></li>
          ))}</ul>
        </>
      )}
      <Links links={links} by="app" moment={moment} />
    </>
  );
}
