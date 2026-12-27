import assert from 'node:assert/strict';
import test from 'node:test';
import { keepNotices } from '../../../src/web/notices.ts';
import type { Notice } from '../../../src/web/writes.ts';
import { memoryStorage } from './store-support.ts';

const about = (n: number): Notice => ({ kind: 'parked', path: `b/chapters/c${n}.html`, file: `Unsaved/b-c${n}.html` });

test('notices from two tabs are all there for the next load until each is dismissed', () => {
  const storage = memoryStorage();
  let now = 0;
  const load = () => keepNotices(storage, () => (now += 1));
  const [one, two] = [load(), load()];
  assert.deepEqual([one.all(), two.all()], [[], []]);
  one.add(about(1));
  two.add(about(2));
  one.add(about(3));
  one.add(about(1)); // said again, it is the same notice
  const next = load();
  assert.deepEqual(next.all(), [about(1), about(2), about(3)]);
  two.remove(about(2));
  assert.deepEqual(load().all(), [about(1), about(3)]);
  assert.deepEqual(one.all(), [about(1), about(3)]);
});

test('notices an earlier build kept together are carried over once, and one that cannot be read hides no other', (t) => {
  t.mock.method(console, 'error', () => {});
  const storage = memoryStorage();
  storage.setItem('neo-notices', JSON.stringify([about(1), about(2)]));
  storage.setItem('neo-notice:torn', '{"kind":');
  assert.deepEqual(keepNotices(storage).all(), [about(1), about(2)]);
  keepNotices(storage).remove(about(1));
  assert.deepEqual(keepNotices(storage).all(), [about(2)]);
});

test('a browser that keeps nothing still shows what this page was told, until it is dismissed', (t) => {
  t.mock.method(console, 'warn', () => {});
  const storage = memoryStorage();
  storage.full = true;
  for (const kept of [keepNotices(null), keepNotices(storage)]) {
    kept.add(about(1));
    assert.deepEqual(kept.all(), [about(1)]);
    kept.remove(about(1));
    assert.deepEqual(kept.all(), []);
  }
});
