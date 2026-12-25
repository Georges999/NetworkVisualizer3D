import { Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { model, openDemo, openLive, openRecording, saveRecording, send, toggleMeasuring, toggleSound, useStore } from '../data/store.ts';
import { place } from '../data/model.ts';
import type { Engine } from '../scene/engine.ts';
import type { Moment } from './hooks.ts';
import { AppIcon, DeviceIcon } from './icons.tsx';

interface Item { id: string; name: string; sub: string; icon?: ReactNode; words: string; run: () => void }

export function Palette({ moment, engine }: { moment: Moment; engine: Engine | null }) {
  const { set, setView, source } = useStore();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null), before = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => () => before.current?.focus?.(), []);

  const items = useMemo(() => {
    const out: Item[] = [];
    const ips = new Set(moment.links.map((l) => l.ip));
    for (const id of new Set(moment.links.map((l) => l.app))) {
      const a = model.apps.get(id);
      if (a && id !== 'nv3d') out.push({ id: `a${id}`, name: a.name, sub: 'App', icon: <AppIcon app={a} />, words: `${a.exe ?? ''} app`, run: () => { setView('apps'); set({ selection: { kind: 'app', id } }); } });
    }
    for (const ip of ips) {
      const h = model.hosts.get(ip);
      if (h?.kind === 'internet') out.push({ id: `h${ip}`, name: model.hostName(ip), sub: place(h.geo) || 'Host', words: `${ip} ${h.name ?? ''} ${h.org ?? ''} ${h.geo?.country ?? ''} host`, run: () => { setView('world'); set({ selection: { kind: 'host', id: ip } }); } });
    }
    for (const d of model.devices) out.push({ id: `d${d.ip}`, name: d.self ? 'This computer' : d.name ?? d.vendor ?? d.ip, sub: 'Device', icon: <DeviceIcon type={d.type} />, words: `${d.ip} ${d.mac ?? ''} ${d.vendor ?? ''} ${d.type} device`, run: () => { setView('lan'); set({ selection: { kind: 'device', id: d.ip } }); } });
    const act = (id: string, name: string, words: string, run: () => void) => out.push({ id, name, sub: 'Action', words, run });
    if (source !== 'recording') act('scan', 'Scan home network', 'devices find', () => { setView('lan'); send({ type: 'scan' }); });
    if (source !== 'recording') act('home', 'Set my location', 'home globe place', () => { setView('world'); set({ settingHome: true, selection: null }); });
    if (model.self.geoFrom === 'manual') act('unhome', 'Detect my location automatically', 'home globe place', () => send({ type: 'clearHome' }));
    if (moment.index >= 0) {
      act('save', 'Save recording', 'export download file', () => saveRecording());
      act('share', 'Save recording for sharing, without names or addresses', 'export private redacted anonymous', () => { saveRecording(true); set({ notice: 'Saved without addresses or names of hosts and devices. App names and the cities of servers remain, and servers near you hint at where you are.' }); });
    }
    act('open', 'Open recording', 'import load file', () => {
      const i = Object.assign(document.createElement('input'), { type: 'file', accept: '.json' });
      i.onchange = () => { if (i.files?.[0]) void openRecording(i.files[0]); };
      i.click();
    });
    if (moment.index >= 0) act('measure', useStore.getState().measuring === null ? 'Measure what happens next' : 'Stop measuring', 'record span summary', toggleMeasuring);
    if (model.away) act('away', 'While you were away', 'idle summary report', () => set({ summary: model.awaySummary(), selection: null }));
    if (engine) act('picture', 'Save a picture', 'share image screenshot export png', () => set({ picture: true, ambient: false }));
    if (model.memory) act('usage', 'Data used per app', 'history days total month week', () => set({ usage: true, selection: null, summary: null }));
    act('sound', useStore.getState().sound ? 'Turn sound off' : 'Listen to your traffic', 'audio music mute', toggleSound);
    act('ambient', 'Hide panels', 'full screen ambient watch', () => set({ ambient: true }));
    act('view', 'Reset camera', 'zoom centre center', () => engine?.reset());
    if (source !== 'demo') act('demo', 'Show demo data', 'example sample', openDemo);
    else if (!import.meta.env.VITE_DEMO) act('live', 'Go to live data', 'real', openLive);
    return out;
  }, [moment.rev, source]);

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = items.flatMap((i) => {
    const name = i.name.toLowerCase(), all = `${name} ${i.sub.toLowerCase()} ${i.words.toLowerCase()}`;
    if (!words.every((w) => all.includes(w))) return [];
    const score = !words.length ? (i.sub === 'Action' ? 0 : 1) : name.startsWith(words[0]) ? 0 : name.includes(words[0]) ? 1 : 2;
    return [{ i, score }];
  }).sort((a, b) => a.score - b.score).slice(0, 40).map((x) => x.i);
  const active = Math.min(at, found.length - 1);
  const run = (i?: Item) => { if (!i) return; set({ palette: false }); i.run(); };
  useEffect(() => { list.current?.children[active]?.scrollIntoView({ block: 'nearest' }); }, [active]);

  return (
    <div className="backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) set({ palette: false }); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search">
        <label><Search size={18} aria-hidden />
          <input
            autoFocus value={q} placeholder="Search apps, hosts, countries, devices or actions" role="combobox" aria-expanded aria-controls="found" aria-activedescendant={found[active] && `f-${active}`}
            onChange={(e) => { setQ(e.target.value); setAt(0); }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(found.length - 1, active + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(0, active - 1)); }
              // Focus returns to the button behind, which mustn't receive this key press too.
              else if (e.key === 'Enter') { e.preventDefault(); run(found[active]); }
              else if (e.key === 'Tab') e.preventDefault();
            }}
          />
        </label>
        <ul id="found" role="listbox" ref={list}>
          {found.map((i, k) => (
            <li key={i.id} id={`f-${k}`} role="option" aria-selected={k === active} onPointerMove={() => setAt(k)} onClick={() => run(i)}>
              <span className="slot">{i.icon}</span><b>{i.name}</b><small>{i.sub}</small>
            </li>
          ))}
          {!found.length && <li className="empty">Nothing matches "{q}".</li>}
        </ul>
      </div>
    </div>
  );
}
