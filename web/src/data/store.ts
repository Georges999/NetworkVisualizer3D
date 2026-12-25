import { create } from 'zustand';
import type { ClientMessage, Frame, ServerMessage } from '../../../shared/types.ts';
import { startDemo } from './demo.ts';
import { play, setSound } from './sound.ts';
import { Model, type Summary } from './model.ts';
import { readRecording, redact, writeRecording } from './recording.ts';

export type View = 'world' | 'apps' | 'lan';
export type Selection = { kind: 'app' | 'host' | 'device'; id: string } | null;
/** Where the data comes from. */
export type Source = 'connecting' | 'live' | 'lost' | 'demo' | 'recording' | 'offline';

interface State {
  /** Bumped whenever `model` changes, so components re-read it. */
  rev: number;
  source: Source;
  view: View;
  selection: Selection;
  hover: Selection;
  filter: string;
  /** Index into model.frames while looking at the past; null follows the present. */
  cursor: number | null;
  playing: boolean;
  settingHome: boolean;
  palette: boolean;
  notice: string | null;
  /** Traffic between two moments, shown in the side panel. */
  summary: Summary | null;
  /** When measuring started. */
  measuring: number | null;
  /** Panels hidden, for watching. */
  ambient: boolean;
  picture: boolean;
  usage: boolean;
  sound: boolean;
  set: (s: Partial<State>) => void;
  setView: (v: View) => void;
  select: (s: Selection) => void;
}

export const useStore = create<State>((set) => ({
  rev: 0, source: 'connecting', view: 'world', selection: null, hover: null, filter: '',
  cursor: null, playing: false, settingHome: false, palette: false, notice: null, summary: null, measuring: null, ambient: false, picture: false, usage: false, sound: false,
  set,
  // A device means nothing outside the home network.
  setView: (view) => set((s) => ({ view, hover: null, selection: s.selection?.kind === 'device' && view !== 'lan' ? null : s.selection })),
  select: (selection) => set({ selection }),
}));

export const model = new Model();

const frameListeners = new Set<(f: Frame) => void>();
/** Called for every sample as it is shown, live or replayed. */
export function onFrame(fn: (f: Frame) => void): () => void {
  frameListeners.add(fn);
  return () => frameListeners.delete(fn);
}
const show = (f: Frame) => { frameListeners.forEach((fn) => fn(f)); if (useStore.getState().sound) play(f); };
export function toggleSound() {
  const sound = !get().sound;
  setSound(sound);
  set({ sound });
}

const { getState: get, setState: set } = useStore;
const bump = () => set((s) => ({ rev: s.rev + 1 }));

function receive(m: ServerMessage) {
  const full = model.frames.length, { cursor } = get();
  const seen = m.type === 'hello' && cursor !== null ? model.frames[cursor]?.t : undefined;
  model.apply(m);
  if (m.type === 'hello') set({ measuring: null });
  if (m.type === 'hello' && cursor !== null) {
    // The collector restarted: stay on the same moment if it still has it.
    const i = seen === undefined ? -1 : model.frames.findIndex((f) => f.t >= seen);
    set(i < 0 || model.frames[0].t > seen! ? { cursor: null, playing: false } : { cursor: i });
  }
  if (m.type === 'tick') {
    // Old frames fall off the front; keep pointing at the same moment.
    if (cursor !== null && model.frames.length === full) set({ cursor: Math.max(0, cursor - 1) });
    if (cursor === null) show(m.frame);
  }
  bump();
}

let ws: WebSocket | undefined;
let demo: ReturnType<typeof startDemo> | undefined;

export function send(m: ClientMessage) {
  if (demo) demo.send(m);
  else if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
}

let retry = 0;
export function connect() {
  if (demo || get().source === 'recording') return;
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const s = (ws = new WebSocket(url));
  s.onmessage = (e) => {
    if (s !== ws) return;
    retry = 0;
    if (get().source !== 'live') set({ source: 'live' });
    receive(JSON.parse(e.data));
  };
  s.onclose = () => {
    if (s !== ws || demo) return;
    set({ source: model.frames.length ? 'lost' : 'offline' });
    setTimeout(connect, Math.min(5000, 500 * 2 ** retry++));
  };
}

function disconnect() {
  const old = ws;
  ws = undefined;
  old?.close();
  demo?.stop();
  demo = undefined;
}

export function openDemo() {
  disconnect();
  set({ source: 'demo', cursor: null, selection: null, summary: null });
  demo = startDemo(receive);
}

/** Drops demo or recorded data and goes back to this computer. */
export function openLive() {
  disconnect();
  model.frames = [];
  set({ source: 'connecting', cursor: null, selection: null, summary: null });
  connect();
}

// --- Timeline

export function goTo(cursor: number | null, playing = get().playing) {
  const last = model.frames.length - 1;
  if (cursor !== null) cursor = Math.max(0, Math.min(last, Math.round(cursor)));
  // At the end there is nothing left to play.
  set({ cursor, playing: cursor !== null && cursor < last && playing });
}

export function togglePlay() {
  const { cursor, playing, source } = get();
  if (cursor === null) goTo(source === 'recording' ? 0 : model.frames.length - 1, source === 'recording');
  else if (!playing && cursor >= model.frames.length - 1) source === 'recording' ? goTo(0, true) : goTo(null);
  else set({ playing: !playing });
}

/** Starts measuring at the moment in view, or stops and shows what happened since. */
export function toggleMeasuring() {
  const { cursor, measuring } = get(), t = model.frames[cursor ?? model.frames.length - 1]?.t;
  if (t === undefined) return;
  if (measuring === null) set({ measuring: t, summary: null });
  else set({ measuring: null, selection: null, summary: model.span(measuring, t) });
}

/** Advances playback. Runs for as long as the page is open. */
export function runPlayback() {
  const { cursor, playing, source } = get();
  const next = (cursor ?? 0) + 1;
  if (cursor !== null && playing) {
    if (next < model.frames.length) {
      set({ cursor: next });
      show(model.frames[next]);
    } else if (source === 'recording') set({ playing: false });
    else set({ cursor: null, playing: false });
  }
  // A sample can span hours if the computer slept.
  setTimeout(runPlayback, playing ? Math.min(1000, model.frames[next]?.dt ?? 500) : 100);
}

// --- Recordings

export function saveRecording(shareable = false) {
  const hello = model.toHello(), data = writeRecording(shareable ? redact(hello) : hello);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  a.download = `network-${new Date().toISOString().slice(0, 16).replace(':', '')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function openRecording(file: File) {
  try {
    const hello = readRecording(await file.text());
    disconnect();
    model.apply(hello);
    set((s) => ({ source: 'recording', cursor: 0, playing: true, selection: null, summary: null, measuring: null, usage: false, rev: s.rev + 1 }));
  } catch {
    set({ notice: `${file.name} isn't a NetworkVisualizer3D recording. Choose a file made with "Save recording".` });
  }
}
