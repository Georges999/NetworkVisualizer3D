import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Frame, Host, Link, ServerMessage } from '../shared/types.ts';
import { startDemo } from '../web/src/data/demo.ts';
import { findings } from '../web/src/data/findings.ts';
import { isMachineName, Model, RECENT_MS } from '../web/src/data/model.ts';
import { direction, distanceKm, offset, reach, sunDirection } from '../web/src/data/physics.ts';
import { bytes } from '../web/src/format.ts';
import { buildScene, flowByEdge, hostPosition } from '../web/src/scene/layout.ts';

const PARIS = { lat: 48.86, lon: 2.35 }, SF = { lat: 37.77, lon: -122.42 };

function demo(): Model {
  const m = new Model();
  startDemo((x) => m.apply(x)).stop();
  return m;
}
const link = (ip: string, more: Partial<Link> = {}): Link => ({ id: `app|${ip}`, app: 'app', ip, proto: 'tcp', ports: [443], service: 'HTTPS', open: 1, down: 0, up: 0, first: 0, last: 0, ...more });
function small(hosts: Host[], links: Link[], history: Frame[] = []): Model {
  const m = new Model();
  const s = demo().toHello() as Extract<ServerMessage, { type: 'hello' }>;
  m.apply({ ...s, history, snapshot: { ...s.snapshot, self: { ...s.snapshot.self, geo: PARIS }, apps: [{ id: 'app', name: 'App' }], hosts, links, listeners: [] } });
  return m;
}

test('measures distance', () => {
  assert.ok(Math.abs(distanceKm(PARIS, SF) - 8950) < 60);
  assert.equal(distanceKm(PARIS, PARIS), 0);
});

test('spots a location that light could not have reached', () => {
  assert.equal(reach(PARIS, SF, 3).possible, false);
  assert.equal(reach(PARIS, SF, 150).possible, true);
  assert.equal(reach(PARIS, SF).possible, true, 'no measurement, no verdict');
});

test('never pins such a host to a place on the map', () => {
  const m = small([{ ip: '1.2.3.4', kind: 'internet', geo: SF }], [link('1.2.3.4', { rtt: 3 })]);
  assert.equal(hostPosition(m, '1.2.3.4'), null);
  const n = buildScene(m, 'world', m.linksAt(0), null).nodes.find((x) => x.id === 'h:1.2.3.4')!;
  assert.ok(n.visible && n.spot.on === 'globe' && n.spot.alt! > 0, 'it hovers above home');
  assert.ok(findings(m).some((f) => f.id === 'fooled'));
});

test('totals in the past leave out what came later', () => {
  const act = { 'app|1.1.1.1': [100, 10, 1, 1] as [number, number, number, number] };
  const m = small([], [link('1.1.1.1', { down: 1000, up: 100 })], [0, 1, 2, 3].map((i) => ({ t: 1e6 + i * 500, dt: 500, act, open: [] })));
  assert.deepEqual(m.allLinksAt(1).map((l) => [l.down, l.up, l.last]), [[800, 80, 1e6 + 500]]);
  assert.equal(m.allLinksAt(3)[0].down, 1000);
});

test('moves a given distance and bearing', () => {
  const p = offset(PARIS, 500, 1.2);
  assert.ok(Math.abs(distanceKm(PARIS, p) - 500) < 1);
  assert.ok(Math.abs(offset({ lat: 0, lon: 179.9 }, 100, Math.PI / 2).lon) <= 180);
});

test('puts the sun over the right place', () => {
  const noon = sunDirection(Date.UTC(2026, 5, 21, 12));
  const dot = direction(23.4, 0).reduce((s, v, i) => s + v * noon[i], 0);
  assert.ok(dot > 0.999);
});

test('averages rates and splits them by app and host', () => {
  const frame = (t: number): Frame => ({ t, dt: 500, act: { 'app|1.1.1.1': [1000, 500, 1, 1] }, open: [] });
  const m = small([], [link('1.1.1.1')], [frame(500), frame(1000), frame(1500), frame(2000)]);
  const r = m.ratesAt(3);
  assert.deepEqual(r.total, [2000, 1000]);
  assert.deepEqual(r.apps.get('app'), [2000, 1000]);
  assert.deepEqual(r.hosts.get('1.1.1.1'), [2000, 1000]);
});

test('shows past moments as they were', () => {
  const t0 = 1e6;
  const history: Frame[] = [{ t: t0, dt: 500, act: { 'app|1.1.1.1': [1, 1, 1, 1] }, open: [] }, { t: t0 + RECENT_MS + 1, dt: 500, act: {}, open: ['app|2.2.2.2'] }];
  const m = small([], [link('1.1.1.1', { open: 0 }), link('2.2.2.2')], history);
  assert.deepEqual(m.linksAt(0).map((l) => l.ip), ['1.1.1.1']);
  assert.deepEqual(m.linksAt(1).map((l) => l.ip), ['2.2.2.2']);
});

test('every edge in every view joins nodes that exist', () => {
  const m = demo(), links = m.linksAt(m.frames.length - 1);
  for (const view of ['world', 'apps', 'lan'] as const) {
    const s = buildScene(m, view, links, { kind: 'app', id: 'browser' }), ids = new Set(s.nodes.map((n) => n.id));
    assert.equal(ids.size, s.nodes.length, 'node IDs are unique');
    for (const e of s.edges) assert.ok(ids.has(e.from) && (e.to === 'globe' || ids.has(e.to)), `${view} ${e.id}`);
    for (const n of s.nodes) for (const v of n.spot.on === 'globe' ? n.spot.dir : n.spot.at) assert.ok(Number.isFinite(v), n.id);
    const drawn = new Set(s.edges.filter((e) => e.visible).map((e) => e.id));
    const shown = [...flowByEdge(m, view, m.frames.at(-1)!).keys()].filter((id) => drawn.has(id));
    assert.ok(shown.length > 0, `${view} shows traffic`);
  }
});

test('home view neither loses nor doubles traffic through the router', () => {
  const m = demo(), f = m.frames.at(-1)!;
  let want = 0;
  for (const id in f.act) if (m.hosts.get(id.split('|')[1])!.kind !== 'lan') want += f.act[id][0];
  assert.equal(flowByEdge(m, 'lan', f).get('gw')!.down, want);
});

test('a saved recording loads back the same', () => {
  const m = demo(), copy = new Model();
  copy.apply(JSON.parse(JSON.stringify(m.toHello())));
  assert.equal(copy.frames.length, m.frames.length);
  assert.deepEqual([...copy.links.keys()], [...m.links.keys()]);
});

test('recognises names that only repeat the address', () => {
  assert.ok(isMachineName('165.66.149.34.bc.googleusercontent.com', '34.149.66.165'));
  assert.ok(isMachineName('a95-100-133-143.deploy.static.akamaitechnologies.com', '95.100.133.143'));
  assert.equal(isMachineName('mail.example.com', '95.100.133.143'), false);
});

test('formats sizes', () => {
  assert.deepEqual([0, 999, 1000, 15_300, 999_900, 2.5e9].map(bytes), ['0 B', '999 B', '1.0 kB', '15 kB', '1.0 MB', '2.5 GB']);
});

test('rebuilds recordings field by field, so a bad file cannot break the page', async () => {
  const { readRecording, writeRecording } = await import('../web/src/data/recording.ts');
  const m = demo(), text = writeRecording(m.toHello()), clean = readRecording(text);
  assert.equal(clean.history.length, m.frames.length);
  assert.equal(clean.snapshot.links.length, m.links.size);
  assert.equal(clean.snapshot.demo, true, 'demo data stays labelled');
  const bad = JSON.parse(text);
  bad.hello.snapshot.hosts[0].name = { evil: 1 };
  bad.hello.snapshot.apps[0].icon = 'https://tracker.example/x.png';
  bad.hello.snapshot.links[0].down = 'NaN';
  bad.hello.history[3].dt = 1e12;
  delete bad.hello.snapshot.devices;
  const r = readRecording(JSON.stringify(bad));
  assert.equal(r.snapshot.hosts[0].name, undefined);
  assert.equal(r.snapshot.apps[0].icon, undefined);
  assert.equal(r.snapshot.links[0].down, 0);
  assert.ok(r.history[3].dt <= 3_600_000);
  assert.deepEqual(r.snapshot.devices, []);
  for (const t of ['{}', '[]', 'null', '{"format":"nv3d-recording"}', 'nope']) assert.throws(() => readRecording(t));
});

test('playback: End stops, play restarts a recording, and a quick unpause returns to live', async () => {
  const { goTo, model, togglePlay, useStore } = await import('../web/src/data/store.ts');
  model.apply(demo().toHello());
  const last = model.frames.length - 1, at = () => [useStore.getState().cursor, useStore.getState().playing];
  useStore.setState({ source: 'recording', cursor: 5, playing: true });
  goTo(last);
  assert.deepEqual(at(), [last, false]);
  togglePlay();
  assert.deepEqual(at(), [0, true]);
  useStore.setState({ source: 'live', cursor: null, playing: false });
  togglePlay();
  assert.deepEqual(at(), [last, false]);
  togglePlay();
  assert.deepEqual(at(), [null, false]);
});

test('sums up a stretch and tells new contacts from old ones', () => {
  const a = (n: number) => [n, 1, 1, 1] as [number, number, number, number];
  const frames = Array.from({ length: 60 }, (_, i) => ({ t: 1e6 + i * 500, dt: 500, act: { 'app|1.1.1.1': a(10), ...(i >= 40 && { 'app|2.2.2.2': a(100), 'nv3d|3.3.3.3': a(9) }) }, open: [] }));
  const m = small([], [], frames), s = m.span(1e6 + 45 * 500, 1e6 + 30 * 500);
  assert.equal(s.from, 1e6 + 15000);
  assert.ok(s.hasBefore);
  assert.deepEqual(s.links.map((l) => [l.ip, l.down, l.fresh]), [['1.1.1.1', 150, false], ['2.2.2.2', 600, true]]);
  assert.equal(s.links[1].slots.reduce((x, y) => x + y), 606);
  assert.equal(m.span(0, 1e6 + 1000).hasBefore, false, 'nothing is known before the history begins');
});

test('a recording for sharing holds no addresses, names or exact place', async () => {
  const { readRecording, redact, writeRecording } = await import('../web/src/data/recording.ts');
  const m = demo();
  m.self = { ...m.self, hostname: 'SECRET-PC', geo: { lat: 44.4321, lon: -73.57, city: 'Secretville' } };
  m.apps.get('browser')!.path = 'C:\\Users\\secret\\app.exe';
  const text = writeRecording(redact(m.toHello()));
  assert.ok(!/secret|203\.0\.113|192\.168|02:00:5e|\.example|Maya|44\.4/i.test(text), text.match(/.{40}(secret|203\.0\.113|192\.168|02:00:5e|\.example|Maya|44\.4).{20}/i)?.[0]);
  const back = readRecording(text);
  assert.equal(back.history.length, m.frames.length);
  assert.equal(back.snapshot.links.length, m.links.size);
  const id = Object.keys(back.history.at(-1)!.act)[0];
  assert.ok(back.snapshot.links.some((l) => l.id === id), 'activity still matches its link');
});
