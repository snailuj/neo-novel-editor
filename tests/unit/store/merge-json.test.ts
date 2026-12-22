import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeJson } from '../../../src/store/sync/merge-json.ts';

// Rule: every change either side made since the base survives; where both changed one key or entry, ours wins.
test('objects merge by top-level key, and a "__proto__" key stays a key', () => {
  const base = JSON.parse('{"a":1,"b":1,"c":1}');
  const ours = JSON.parse('{"a":2,"b":1}');
  const disk = JSON.parse('{"a":3,"b":4,"c":1,"__proto__":{"x":1}}');
  const out = mergeJson(base, ours, disk) as Record<string, unknown>;
  assert.deepEqual(Object.keys(out).sort(), ['__proto__', 'a', 'b']);
  assert.deepEqual([out.a, out.b], [2, 4]);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
});

test('lists merge by entry: id where there is one, the whole entry where not', () => {
  const out = mergeJson(['x', { id: '1', t: 'a' }], ['x', { id: '1', t: 'b' }, 'y'], ['x', { id: '1', t: 'a' }, 'z']);
  assert.deepEqual(out, ['x', { id: '1', t: 'b' }, 'y', 'z']);
  assert.deepEqual(mergeJson(['x', 'w'], ['w'], ['x', 'w']), ['w'], 'removed here, untouched there: gone');
  assert.deepEqual(mergeJson(['x'], ['x'], []), [], 'removed there, untouched here: gone');
});

test('anything else is ours', () => {
  assert.equal(mergeJson(1, 2, 3), 2);
  assert.deepEqual(mergeJson({ a: 1 }, [1], { a: 2 }), [1]);
});
