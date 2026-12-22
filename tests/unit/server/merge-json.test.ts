// Rule: a JSON merge takes every key that only one side changed, and where both sides
// changed one key differently it keeps the server's value and reports the offline one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeJson, mergeJsonText } from '../../../server/merge/json.ts';

test('keys changed on different sides both land, at any depth', () => {
  const base = { title: 'A', chapterTitles: { c1: 'One', c2: 'Two' }, n: 1 };
  const server = { title: 'B', chapterTitles: { c1: 'Uno', c2: 'Two' }, n: 1 };
  const offline = { title: 'A', chapterTitles: { c1: 'One', c2: 'Dos' }, n: 2 };
  assert.deepEqual(mergeJson(base, server, offline), {
    value: { title: 'B', chapterTitles: { c1: 'Uno', c2: 'Dos' }, n: 2 },
    clashes: [],
  });
});

test('a same-key clash keeps the server value and lists both', () => {
  const r = mergeJson({ t: { a: 1 } }, { t: { a: 2 } }, { t: { a: 3 } });
  assert.deepEqual(r.value, { t: { a: 2 } });
  assert.deepEqual(r.clashes, [{ key: ['t', 'a'], server: 2, offline: 3 }]);
});

test('a key deleted on one side and unchanged on the other is deleted; deleted against changed is a clash', () => {
  assert.deepEqual(mergeJson({ a: 1, b: 2 }, { a: 1 }, { a: 1, b: 2, c: 3 }).value, { a: 1, c: 3 });
  const r = mergeJson({ a: 1 }, {}, { a: 5 });
  assert.deepEqual(r.value, {});
  assert.deepEqual(r.clashes, [{ key: ['a'], offline: 5 }]);
});

test('the same change on both sides is no clash, whatever the key order', () => {
  assert.deepEqual(mergeJson({ a: 1 }, { a: { x: 1, y: 2 } }, { a: { y: 2, x: 1 } }), { value: { a: { x: 1, y: 2 } }, clashes: [] });
});

test('objects added on both sides under one key merge key by key', () => {
  assert.deepEqual(mergeJson({}, { m: { a: 1 } }, { m: { b: 2 } }), { value: { m: { a: 1, b: 2 } }, clashes: [] });
});

test('a list of strings merges as a list: two new chapters both stay in the order', () => {
  const r = mergeJson({ chapterOrder: ['c1', 'c2'] }, { chapterOrder: ['c1', 'c2', 'c3'] }, { chapterOrder: ['c0', 'c1', 'c2', 'c4'] });
  assert.deepEqual(r, { value: { chapterOrder: ['c0', 'c1', 'c2', 'c3', 'c4'] }, clashes: [] });
});

test('a list that clashes inside, or a list of objects, is one value', () => {
  const words = mergeJson({ w: ['a', 'b'] }, { w: ['a', 'X'] }, { w: ['a', 'Y'] });
  assert.deepEqual(words, { value: { w: ['a', 'X'] }, clashes: [{ key: ['w'], server: ['a', 'X'], offline: ['a', 'Y'] }] });
  const objects = mergeJson({ s: [{ id: 1 }] }, { s: [{ id: 1 }, { id: 2 }] }, { s: [{ id: 1 }, { id: 3 }] });
  assert.deepEqual(objects.value, { s: [{ id: 1 }, { id: 2 }] });
  assert.equal(objects.clashes.length, 1);
});

test('text keeps the server copy\'s indent, trailing newline and key order, with offline-only keys after', () => {
  const base = '{\n  "b": 1,\n  "a": 1\n}';
  const server = '{\n    "b": 2,\n    "a": 1\n}\n';
  const offline = '{"a":1,"b":1,"c":3}';
  assert.equal(mergeJsonText(base, server, offline)?.text, '{\n    "b": 2,\n    "a": 1,\n    "c": 3\n}\n');
  assert.equal(mergeJsonText('{}', '{"a":1}', '{"b":2}')?.text, '{"a":1,"b":2}');
});

test('a copy that does not parse cannot be merged', () => {
  assert.equal(mergeJsonText('{}', '{"a":1}', '{"b":'), null);
  assert.equal(mergeJsonText('{', '{"a":1}', '{"b":2}'), null);
});

test('a retry after a list merge keeps each new item once', () => {
  const first = mergeJson({ o: ['c1'] }, { o: ['c1', 'c2'] }, { o: ['c1', 'c3'] }).value;
  assert.deepEqual(first, { o: ['c1', 'c2', 'c3'] });
  assert.deepEqual(mergeJson({ o: ['c1'] }, first, { o: ['c1', 'c3'] }), { value: { o: ['c1', 'c2', 'c3'] }, clashes: [] });
});

test('an offline __proto__ key is kept like any other key', () => {
  const offline = JSON.parse('{"a":1,"__proto__":{"x":1}}');
  const r = mergeJson({ a: 1 }, { a: 2 }, offline);
  assert.equal(JSON.stringify(r.value), '{"a":2,"__proto__":{"x":1}}');
  assert.equal(Object.getPrototypeOf(r.value), Object.prototype, 'the key is data, not a prototype');
  const clash = mergeJson(JSON.parse('{"__proto__":1}'), JSON.parse('{"__proto__":2}'), JSON.parse('{"__proto__":3}'));
  assert.deepEqual(clash.clashes, [{ key: ['__proto__'], server: 2, offline: 3 }]);
  assert.equal(mergeJsonText('{"a":1}', '{"a":1}', '{"a":1,"__proto__":5}')?.text, '{"a":1,"__proto__":5}');
});

test('a retry whose list insert sits at the edge of the server\'s change keeps it once', () => {
  const first = mergeJson({ o: ['c1', 'c2'] }, { o: ['c1', 'cX'] }, { o: ['c1', 'c4', 'c2'] }).value;
  assert.deepEqual(first, { o: ['c1', 'c4', 'cX'] });
  assert.deepEqual(mergeJson({ o: ['c1', 'c2'] }, first, { o: ['c1', 'c4', 'c2'] }).value, { o: ['c1', 'c4', 'cX'] });
});

// Rule: a merged list never holds an item more often than the side that holds it most.
test('an item both sides moved to different places is a clash, never listed twice', () => {
  const order = (...ids: string[]) => ({ chapterOrder: ids });
  const r = mergeJson(order('c1', 'c2', 'c3', 'c4'), order('c2', 'c3', 'c4', 'c1'), order('c2', 'c3', 'c1', 'c4'));
  assert.deepEqual(r.value, order('c2', 'c3', 'c4', 'c1'));
  assert.deepEqual(r.clashes, [{ key: ['chapterOrder'], server: ['c2', 'c3', 'c4', 'c1'], offline: ['c2', 'c3', 'c1', 'c4'] }]);
  // Moves of different chapters still merge.
  assert.deepEqual(mergeJson(order('c1', 'c2', 'c3', 'c4'), order('c2', 'c1', 'c3', 'c4'), order('c1', 'c2', 'c4', 'c3')).value, order('c2', 'c1', 'c4', 'c3'));
});
