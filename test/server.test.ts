import assert from 'node:assert/strict';
import { test } from 'node:test';
import { queue } from '../server/queue.ts';
import { Processes } from '../server/os/processes.ts';

test('queue limits how much runs and waits, and survives failures', async () => {
  const add = queue(2, 3);
  let running = 0, most = 0, done = 0;
  const job = async () => {
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, 5));
    running--; done++;
    throw new Error('ignored');
  };
  const taken = Array.from({ length: 9 }, () => add(job));
  assert.deepEqual(taken.filter(Boolean).length, 5, 'two running and three waiting');
  for (let i = 0; i < 400 && done < 5; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([most, done], [2, 5]);
});

test('keeps programs apart when only their file name matches', () => {
  const p = new Processes(() => {}) as unknown as { register(f: string): string; apps: Map<string, { name: string }> };
  const a = p.register('/opt/chat/Update'), b = p.register('/opt/mail/Update');
  assert.notEqual(a, b);
  assert.equal(p.register('/opt/chat/Update'), a);
  assert.equal(p.apps.get(p.register('/opt/x/constructor'))!.name, 'Constructor');
  assert.equal(p.register('/sbin/svchost'), p.register('services'), 'system services count as one');
});

test('reports a stretch without input, including the minutes it took to notice', async () => {
  const { AwayWatch } = await import('../server/away.ts');
  const w = new AwayWatch(), history: { t: number; dt: number; act: Record<string, [number, number, number, number]>; open: string[] }[] = [];
  const reports = [];
  for (let i = 0; i <= 800; i++) {
    const t = 1e9 + i * 1000, idle = i < 100 || i > 700 ? 0 : (i - 100) * 1000;
    const f = { t, dt: 1000, act: { 'a|1.1.1.1': [10, 1, 1, 1] as [number, number, number, number], 'nv3d|9.9.9.9': [5, 5, 1, 1] as [number, number, number, number] }, open: [] };
    history.push(f);
    if (history.length > 600) history.shift();
    const r = w.sample(f, idle, history);
    if (r) reports.push(r);
  }
  assert.equal(reports.length, 1);
  assert.deepEqual([reports[0].from, reports[0].to], [1e9 + 100_000, 1e9 + 700_000]);
  assert.deepEqual(reports[0].links, { 'a|1.1.1.1': [6000, 600] });
  assert.equal(w.sample(history[0], undefined, history), undefined, 'says nothing where idle time is unknown');
  assert.deepEqual([...w.hosts()], ['1.1.1.1']);
  const at = (t: number, idle: number) => w.sample({ t, dt: 1000, act: {}, open: [] }, idle, [{ t: t - 600_000, dt: 1000, act: {}, open: [] }]);
  assert.equal(at(2e9, 400_000), undefined);
  assert.equal(at(2e9 + 4_000_000, 400_000)?.to, 2e9, 'a return missed while capture was down still ends the stretch');
});

test('memory: totals per day, first contacts after a week, forgetting', async () => {
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { Memory, dayOf } = await import('../server/memory.ts');
  const dir = mkdtempSync(join(tmpdir(), 'nv3d-')), file = join(dir, 'memory.json');
  try {
    const day = 86_400_000, start = new Date();
    start.setDate(start.getDate() - 39);
    const noon = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 12).getTime();
    let m = new Memory(file);
    const act = (ip: string, app = 'app') => ({ [`${app}|${ip}`]: [100, 10, 1, 1] as [number, number, number, number] });
    const about = (id: string) => ({ name: id === 'app' ? 'App' : id, final: id !== 'fresh' });
    const count = (ip: string, t: number, app?: string) => m.count(act(ip, app), t, about, (x) => (x === '1.1.1.1' ? 'Old' : 'New'));
    m.meet('aa', 'router', noon);
    count('1.1.1.1', noon, 'once');
    for (let d = 0; d < 40; d++) { count('1.1.1.1', noon + d * day + 1); count('1.1.1.1', noon + d * day); }
    const now = noon + 39 * day;
    m.save();
    m = new Memory(file);
    assert.equal(m.view(now).days.length, 31);
    assert.deepEqual({ ...m.view(now).days.at(-1)!.apps }, { App: [200, 20] });
    assert.equal(m.view(now).days.at(-1)!.day, dayOf(now));
    assert.ok(!readFileSync(file, 'utf8').includes('once'), 'apps unused for a month leave no trace');
    assert.deepEqual(m.view(now).news, [], 'learned operators are not news');
    count('2.2.2.2', now, 'fresh');
    assert.deepEqual(m.view(now).news, [], 'waits for the final name');
    count('2.2.2.2', now); m.meet('bb', 'router', now); m.meet('aa', 'router', now);
    for (const guest of ['c1', 'c2']) m.meet(guest, 'café', now);
    assert.deepEqual(m.view(now).news, [{ app: 'App', org: 'New', t: now }]);
    assert.deepEqual(m.view(now).newDevices, ['bb'], 'not those on a network joined today');
    assert.deepEqual(m.view(now + 2 * day).news, []);
    count('1.1.1.1', now, 'constructor'); m.save(); m = new Memory(file); count('1.1.1.1', now, 'constructor');
    assert.deepEqual(m.view(now).days.at(-1)!.apps['constructor'], [200, 20]);
    assert.ok(!Object.hasOwn(Object, '0'));
    m.rename('aa', 'Printer'); m.forget();
    assert.deepEqual([m.view(now).days, m.view(now).news, m.nickname('aa')], [[], [], 'Printer']);
    assert.ok(!readFileSync(file, 'utf8').includes('Old'));
    m.forget(false); count('1.1.1.1', now); m.save();
    assert.deepEqual([new Memory(file).view(now).on, new Memory(file).view(now).days], [false, []]);
    writeFileSync(file, '{"version":2,"days":');
    assert.equal(new Memory(file).view(now).on, true, 'a damaged file is not fatal');
  } finally { rmSync(dir, { recursive: true }); }
});

test('idle time is a number on Windows and unknown elsewhere', async () => {
  const { idleMs } = await import('../server/os/idle.ts');
  const v = idleMs();
  if (process.platform === 'win32') assert.ok(v! >= 0 && v! < 2 ** 32); else assert.equal(v, undefined);
});
