import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeJson } from '../../../src/store/sync/merge-json.ts';

// Rule: every change either side made since the base survives; where both changed one value, ours wins and the place is listed.
test('objects merge key by key, and a "__proto__" key stays a key', () => {
  const base = JSON.parse('{"a":1,"b":1,"c":1}');
  const ours = JSON.parse('{"a":2,"b":1}');
  const disk = JSON.parse('{"a":3,"b":4,"c":1,"__proto__":{"x":1}}');
  const { value, conflicts } = mergeJson(base, ours, disk) as { value: Record<string, unknown>; conflicts: string[] };
  assert.deepEqual(Object.keys(value).sort(), ['__proto__', 'a', 'b']);
  assert.deepEqual([value.a, value.b], [2, 4]);
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.deepEqual(conflicts, ['a']);
});

test('a book added to a shelf there survives the shelf renamed here', () => {
  const base = { shelves: [{ id: 's1', name: 'Old', bookIds: ['b1'] }, { id: 's2', name: 'Two', bookIds: [] }] };
  const ours = { shelves: [{ id: 's1', name: 'New', bookIds: ['b1'] }, { id: 's2', name: 'Two', bookIds: [] }] };
  const disk = { shelves: [{ id: 's1', name: 'Old', bookIds: ['b1', 'b2'] }, { id: 's2', name: 'Two', bookIds: [] }, { id: 's3', name: 'Three', bookIds: [] }] };
  const { value, conflicts } = mergeJson(base, ours, disk);
  assert.deepEqual(value, { shelves: [{ id: 's1', name: 'New', bookIds: ['b1', 'b2'] }, { id: 's2', name: 'Two', bookIds: [] }, { id: 's3', name: 'Three', bookIds: [] }] });
  assert.deepEqual(conflicts, []);
});

test('lists merge by entry: id where there is one, the whole entry where not', () => {
  const merged = (b: unknown[], o: unknown[], d: unknown[]) => mergeJson(b, o, d).value;
  assert.deepEqual(merged(['x', { id: '1', t: 'a' }], ['x', { id: '1', t: 'b' }, 'y'], ['x', { id: '1', t: 'a' }, 'z']), ['x', { id: '1', t: 'b' }, 'y', 'z']);
  assert.deepEqual(merged(['x', 'w'], ['w'], ['x', 'w']), ['w'], 'removed here, untouched there: gone');
  assert.deepEqual(merged(['x'], ['x'], []), [], 'removed there, untouched here: gone');
  assert.deepEqual(merged([{ id: '1', t: 'a' }], [], [{ id: '1', t: 'b' }]), [{ id: '1', t: 'b' }], 'changed there, removed here: kept');
});

test('both sides changing one value takes ours and lists the place', () => {
  const { value, conflicts } = mergeJson({ s: [{ id: 'a', n: 1 }] }, { s: [{ id: 'a', n: 2 }] }, { s: [{ id: 'a', n: 3 }] });
  assert.deepEqual(value, { s: [{ id: 'a', n: 2 }] });
  assert.deepEqual(conflicts, ['s[id:a].n']);
  assert.deepEqual(mergeJson(1, 2, 3), { value: 2, conflicts: ['(whole file)'] });
});
