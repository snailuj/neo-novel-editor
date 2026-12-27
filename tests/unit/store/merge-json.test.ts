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

test('lists of records merge by id and lists of ids by value', () => {
  const merged = (b: unknown[], o: unknown[], d: unknown[]) => mergeJson(b, o, d).value;
  assert.deepEqual(merged([{ id: '0' }, { id: '1', t: 'a' }], [{ id: '0' }, { id: '1', t: 'b' }, { id: 'y' }], [{ id: '0' }, { id: '1', t: 'a' }, { id: 'z' }]), [{ id: '0' }, { id: '1', t: 'b' }, { id: 'y' }, { id: 'z' }]);
  assert.deepEqual(merged(['a', 'b', 'c'], ['a', 'b', 'c', 'd'], ['c', 'b', 'a']), ['c', 'b', 'a', 'd'], 'reordered there: that order, with the addition here');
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

// Rule: where a list cannot be merged entry by entry safely, one side is kept whole and the place is listed, so the other is kept aside.
test('a list reordered there and changed here keeps the new order and the change', () => {
  const base = { shelves: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] };
  const ours = { shelves: [{ id: 'a', n: 1 }, { id: 'b' }, { id: 'c' }] };
  const disk = { shelves: [{ id: 'c' }, { id: 'b' }, { id: 'a' }] };
  assert.deepEqual(mergeJson(base, ours, disk), { value: { shelves: [{ id: 'c' }, { id: 'b' }, { id: 'a', n: 1 }] }, conflicts: [] });
});

test('a list reordered differently on both sides keeps ours whole and lists the place', () => {
  const { value, conflicts } = mergeJson(['a', 'b', 'c'], ['b', 'a', 'c'], ['c', 'b', 'a']);
  assert.deepEqual(value, ['b', 'a', 'c']);
  assert.deepEqual(conflicts, ['(whole file)']);
});

test('a list of numbers or repeated values is a value, not a set: both changing it is a conflict', () => {
  assert.deepEqual(mergeJson({ at: [0, 1] }, { at: [5, 1] }, { at: [0, 7] }), { value: { at: [5, 1] }, conflicts: ['at'] });
  assert.deepEqual(mergeJson(['x', 'x'], ['x', 'x', 'y'], ['x']), { value: ['x', 'x', 'y'], conflicts: ['(whole file)'] });
});

test('a list of ids keeps its order when only one side reordered it', () => {
  assert.deepEqual(mergeJson(['a', 'b', 'c'], ['c', 'b', 'a'], ['a', 'b', 'c', 'd']), { value: ['c', 'b', 'a', 'd'], conflicts: [] });
});
