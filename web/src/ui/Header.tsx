import { AppWindow, ChartColumn, Globe, House, Lightbulb, Minus, Plus, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { findings } from '../data/findings.ts';
import { model, openLive, useStore, type View } from '../data/store.ts';
import type { Engine } from '../scene/engine.ts';
import type { Moment } from './hooks.ts';

const VIEWS: [View, string, typeof Globe][] = [['world', 'World', Globe], ['apps', 'Apps', AppWindow], ['lan', 'Home network', House]];

export function Header({ engine, moment }: { engine: Engine | null; moment: Moment }) {
  const { view, setView, source, set } = useStore();
  return (
    <header>
      <div className="brand">
        <h1>NetworkVisualizer3D</h1>
        <Status />
      </div>
      <nav aria-label="View">
        {VIEWS.map(([id, name, Icon], i) => (
          <button key={id} aria-pressed={view === id} onClick={() => setView(id)} title={`${name} (${i + 1})`}>
            <Icon size={16} strokeWidth={1.8} aria-hidden />{name}
          </button>
        ))}
      </nav>
      <div className="tools">
        {(source === 'demo' || source === 'recording') && !import.meta.env.VITE_DEMO && <button className="text-button" onClick={openLive}>Go live</button>}
        {import.meta.env.VITE_DEMO && <a className="text-button get" href="https://github.com/Georges999/NetworkVisualizer3D#start">Get the app</a>}
        {moment.index >= 0 && <Findings rev={moment.rev} />}
        {model.memory && <button className="icon-button" onClick={() => set({ usage: true, selection: null, summary: null })} title="Data used per app" aria-label="Data used per app"><ChartColumn size={18} /></button>}
        <button className="icon-button" onClick={() => set({ palette: true })} title="Search (Ctrl K)" aria-label="Search"><Search size={18} /></button>
        <button className="icon-button zoom" onClick={() => engine?.zoom(0.75)} title="Zoom in (+)" aria-label="Zoom in"><Plus size={18} /></button>
        <button className="icon-button zoom" onClick={() => engine?.zoom(1.33)} title="Zoom out (-)" aria-label="Zoom out"><Minus size={18} /></button>
      </div>
    </header>
  );
}

function Status() {
  const source = useStore((s) => s.source);
  useStore((s) => s.rev);
  const c = model.capture;
  const [kind, text, title] =
    source === 'demo' ? ['demo', 'Demo data, not your network'] :
    source === 'recording' ? ['demo', model.demo ? 'Playing a recording of demo data' : 'Playing a recording'] :
    source === 'lost' ? ['bad', 'Collector stopped. Reconnecting…'] :
    source !== 'live' ? ['wait', 'Connecting…'] :
    c.mode === 'packets' ? ['good', 'Live, every packet counted', `Reading packet headers from ${c.adapter}`] :
    ['limited', 'Live, connections only', c.reason];
  return <p className={`status ${kind}`} role="status" title={title}>{text}</p>;
}

function Findings({ rev }: { rev: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const select = useStore((s) => s.select), view = useStore((s) => s.view), setView = useStore((s) => s.setView), set = useStore((s) => s.set);
  const slow = Math.floor(rev / 6);
  const list = useMemo(() => findings(model), [slow]);
  const look = list.filter((f) => f.level === 'look').length;
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as globalThis.Node)) setOpen(false); };
    addEventListener('pointerdown', close);
    addEventListener('keydown', close);
    return () => { removeEventListener('pointerdown', close); removeEventListener('keydown', close); };
  }, [open]);
  return (
    <div className="findings" ref={ref}>
      <button className="text-button" aria-label={`Findings${look ? `, ${look} to look at` : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Lightbulb size={16} strokeWidth={1.8} aria-hidden /><span className="label-text">Findings</span>{look > 0 && <span className="count">{look}</span>}
      </button>
      {open && (
        <div className="popover">
          {list.length === 0 && <p className="empty">Nothing stands out right now.</p>}
          {list.map((f) => (
            <button key={f.id} className={`finding level-${f.level}`} disabled={!f.select && !f.summary && !f.href} onClick={() => {
              if (f.href) window.open(f.href, '_blank', 'noreferrer');
              else if (f.summary) set({ summary: f.summary });
              else if (f.select?.kind === 'device') setView('lan');
              else if (f.select?.kind === 'host' || view === 'lan') setView(f.select?.kind === 'host' ? 'world' : 'apps');
              select(f.select ?? null);
              setOpen(false);
            }}>
              <b>{f.title}</b><span>{f.detail}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
