import { useEffect, useMemo, useRef, useState } from 'react';
import { model, onFrame, openRecording, send, useStore, goTo, toggleMeasuring, togglePlay, type Selection } from './data/store.ts';
import { hostPosition, buildScene, edgeRate, flowByEdge, type SceneNode } from './scene/layout.ts';
import { Engine } from './scene/engine.ts';
import { Header } from './ui/Header.tsx';
import { useMoment } from './ui/hooks.ts';
import { AppIcon, DeviceIcon } from './ui/icons.tsx';
import { Inspector } from './ui/Inspector.tsx';
import { Palette } from './ui/Palette.tsx';
import { Picture } from './ui/Picture.tsx';
import { Summary } from './ui/Summary.tsx';
import { EVERYWHERE_KM } from './data/physics.ts';
import { SideList } from './ui/SideList.tsx';
import { Timeline } from './ui/Timeline.tsx';
import { Usage } from './ui/Usage.tsx';
import { Welcome } from './ui/Welcome.tsx';

const same = (a: Selection, b: Selection) => a?.kind === b?.kind && a?.id === b?.id;

/** 0 when most hosts are close to home, 1 when they are spread over the world. Sets how near the camera starts. */
function spread(): number {
  const km = [...model.hosts.values()].filter((h) => h.kind === 'internet').map((h) => { const r = model.reach(h.ip); return r?.possible ? r.km : 0; }).sort((a, b) => a - b);
  return Math.min(1, (km[Math.floor(km.length * 0.7)] ?? 9000) / 8000);
}

export function App() {
  const box = useRef<HTMLDivElement>(null);
  const [engine, setEngine] = useState<Engine | null>(null);
  const [broken, setBroken] = useState(false);
  const moment = useMoment();
  const { view, selection, hover, source, settingHome, palette, notice, summary, ambient, picture, usage, set } = useStore();
  const ready = moment.index >= 0;

  useEffect(() => {
    let e: Engine;
    try {
      e = new Engine(box.current!, {
        onHover: (n) => set({ hover: n?.select ? { ...n.select } : null }),
        onPick: (n) => { const s = useStore.getState().selection; set({ selection: n?.select && !same(n.select, s) ? n.select : null }); },
        onGlobe: (lat, lon) => { send({ type: 'setHome', lat, lon }); set({ settingHome: false }); },
      });
    } catch {
      setBroken(true);
      return;
    }
    setEngine(e);
    if (import.meta.env.DEV) Object.assign(window, { engine: e, model, store: useStore });
    return () => { e.dispose(); setEngine(null); };
  }, [set]);

  // First data: turn the globe to home.
  const greeted = useRef<unknown>(null);
  const key = `${source === 'demo' || source === 'recording' ? source : 'live'}:${model.self.geo.lat},${model.self.geo.lon}`;
  useEffect(() => {
    if (!engine || !ready || greeted.current === key + 'e') return;
    engine.lookAt(model.self.geo, undefined, spread(), greeted.current === null);
    greeted.current = key + 'e';
  }, [engine, ready, key]);

  const scene = useMemo(() => buildScene(model, view, moment.links, selection), [view, moment, selection]);

  useEffect(() => {
    if (!engine || !ready) return;
    engine.setView(view);
    engine.now = moment.frame!.t;
    engine.setScene(scene, (id) => edgeRate(id, moment.rates, selection));
  }, [engine, scene, moment, view, ready, selection]);

  useEffect(() => {
    if (engine) return onFrame((f) => engine.pulse(flowByEdge(model, useStore.getState().view, f, useStore.getState().selection), Math.min(1000, f.dt) / 1000));
  }, [engine]);

  const lastView = useRef(view);
  // Turn toward what was selected, and back home when returning to the globe.
  useEffect(() => {
    if (!engine || view !== 'world' || !greeted.current) return;
    const arrived = lastView.current !== view;
    lastView.current = view;
    const at = selection?.kind === 'host' ? hostPosition(model, selection.id) : null;
    if (at) engine.lookAt(model.self.geo, at);
    else if (!selection || selection.kind === 'host' || arrived) engine.lookAt(model.self.geo, undefined, selection?.kind === 'host' ? 0 : spread());
  }, [engine, selection, view]);
  useEffect(() => { lastView.current = view; }, [view]);

  const limit = selection?.kind === 'host' ? model.reach(selection.id)?.limitKm : undefined;
  useEffect(() => { engine?.setReach(null); }, [engine, selection]);
  useEffect(() => { if (engine && limit !== undefined && limit < EVERYWHERE_KM) engine.setReach(model.self.geo, limit); }, [engine, selection, limit]);
  useEffect(() => { engine?.setAmbient(ambient); }, [engine, ambient]);

  useEffect(() => {
    if (!engine) return;
    const node = scene.nodes.find((n) => n.select && same(n.select, hover));
    engine.setHover(node?.id ?? null);
  }, [engine, hover, scene]);
  useEffect(() => { if (engine) engine.pickingPlace = settingHome; }, [engine, settingHome]);

  useEffect(() => {
    if (!engine) return;
    const update = () => {
      const w = innerWidth, wide = w > 860;
      const open = selection || summary || usage;
      if (ambient) engine.setInsets({ left: 0, right: 0, top: 0, bottom: 0 });
      else engine.setInsets(wide ? { left: 296, right: open ? 348 : 0, top: 60, bottom: 96 } : { left: 0, right: 0, top: 100, bottom: open ? innerHeight * 0.48 + 60 : innerHeight * 0.26 + 72 });
    };
    update();
    addEventListener('resize', update);
    return () => removeEventListener('resize', update);
  }, [engine, selection, summary, usage, ambient]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); return set({ palette: !s.palette }); }
      if (e.key === 'Escape') {
        if (s.palette) return set({ palette: false });
        if (s.picture) return set({ picture: false });
        if (s.ambient) return set({ ambient: false });
        if (s.settingHome) return set({ settingHome: false });
        if (s.summary && !s.selection) return set({ summary: null });
        if (s.usage && !s.selection) return set({ usage: false });
        return set({ selection: null, notice: null });
      }
      const el = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || s.palette || s.picture || el.matches('input, textarea')) return;
      if (e.key === '1') s.setView('world');
      else if (e.key === '2') s.setView('apps');
      else if (e.key === '3') s.setView('lan');
      else if (e.key === '/') { e.preventDefault(); set({ palette: true }); }
      else if (e.key === ' ' && !el.matches('button')) { e.preventDefault(); togglePlay(); }
      else if (e.key === 'l') goTo(null);
      else if (e.key === 'm') toggleMeasuring();
      else if (e.key === 'f') set({ ambient: !s.ambient });
      else if (e.key === '+' || e.key === '=') engine?.zoom(0.75);
      else if (e.key === '-') engine?.zoom(1.33);
      else if (e.key === '0') engine?.reset();
    };
    // A button keeps focus after a mouse click, and Space would press it again instead of pausing.
    const onClick = (e: MouseEvent) => { if (e.detail > 0) (e.target as Element).closest?.<HTMLElement>('button')?.blur(); };
    addEventListener('keydown', onKey);
    addEventListener('click', onClick);
    return () => { removeEventListener('keydown', onKey); removeEventListener('click', onClick); };
  }, [engine, set]);

  return (
    <div
      className="shell" data-view={view} data-ambient={ambient || undefined}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) void openRecording(f); }}
    >
      <div className="scene" ref={box} aria-hidden />
      {engine && ready && <Labels engine={engine} nodes={scene.nodes} />}
      {broken && <p className="broken">This browser can't show 3D graphics. Turn on hardware acceleration, or try another browser. The lists still work.</p>}
      <Header engine={engine} moment={moment} />
      {ready && <SideList moment={moment} />}
      {ready && selection && <Inspector moment={moment} selection={selection} />}
      {ready && !selection && summary && <Summary data={summary} />}
      {ready && !selection && !summary && usage && <Usage />}
      {ready && <Timeline moment={moment} />}
      {!ready && <Welcome />}
      {palette && <Palette moment={moment} engine={engine} />}
      {picture && engine && <Picture engine={engine} />}
      {ambient && <button className="leave" onClick={() => set({ ambient: false })}>Show panels (Esc)</button>}
      {settingHome && <div className="banner" role="status">Click the globe where you are. <button onClick={() => set({ settingHome: false })}>Cancel</button></div>}
      {notice && <div className="banner" role="alert">{notice} <button onClick={() => set({ notice: null })}>Dismiss</button></div>}
    </div>
  );
}

const MAX_HOST_LABELS = 60;

/** Labels are ordinary HTML for sharp text and real icons; the engine moves them. */
function Labels({ engine, nodes }: { engine: Engine; nodes: SceneNode[] }) {
  const { hover, set } = useStore();
  const shown = useMemo(() => {
    const hosts = nodes.filter((n) => n.kind === 'host' && n.visible).sort((a, b) => b.weight - a.weight);
    const keep = new Set(hosts.slice(0, MAX_HOST_LABELS));
    return nodes.filter((n) => n.visible && (n.kind !== 'host' || keep.has(n) || same(n.select ?? null, hover)));
  }, [nodes, hover]);
  return (
    <div className="labels" aria-hidden>
      {shown.map((n) => (
        <div
          key={n.id} className={`label ${n.kind}`}
          ref={(el) => { if (!el) return; engine.labels.set(n.id, el); return () => { engine.labels.delete(n.id); }; }}
          onPointerEnter={() => n.select && set({ hover: n.select })}
          onPointerLeave={() => set({ hover: null })}
          onClick={() => n.select && set({ selection: same(n.select, useStore.getState().selection) ? null : n.select })}
        >
          <span className="glyph">
            {n.kind === 'app' ? <AppIcon app={{ name: n.label, icon: n.icon }} size={22} /> : n.deviceType ? <DeviceIcon type={n.deviceType} size={n.kind === 'gateway' ? 24 : 19} /> : n.kind === 'self' && <span className="lan-only"><DeviceIcon type="computer" size={19} /></span>}
          </span>
          <span className="text"><b>{n.label}</b>{n.sub && <small>{n.sub}</small>}</span>
        </div>
      ))}
    </div>
  );
}
