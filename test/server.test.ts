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
  await new Promise((r) => setTimeout(r, 60));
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
