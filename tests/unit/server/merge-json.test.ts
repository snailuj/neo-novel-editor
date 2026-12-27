// Rule: a JSON merge takes every key that only one side changed, and is refused whole where
// both sides changed one value differently.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeJsonText, type Rule } from '../../../server/merge/json.ts';

const merge = (b: unknown, s: unknown, o: unknown, rules?: ReadonlyMap<string, Rule>) => {
  const merged = mergeJsonText(JSON.stringify(b), JSON.stringify(s), JSON.stringify(o), { rules });
  return merged === null ? null : JSON.parse(merged.text);
};
const order = (...ids: string[]) => ({ chapterOrder: ids });

test('keys changed on different sides both land, at any depth', () => {
  const base = { title: 'A', chapterTitles: { c1: 'One', c2: 'Two' }, n: 1 };
  const server = { title: 'B', chapterTitles: { c1: 'Uno', c2: 'Two' }, n: 1 };
  const offline = { title: 'A', chapterTitles: { c1: 'One', c2: 'Dos' }, n: 2 };
  assert.deepEqual(merge(base, server, offline), { title: 'B', chapterTitles: { c1: 'Uno', c2: 'Dos' }, n: 2 });
  assert.deepEqual(merge({}, { m: { a: 1 } }, { m: { b: 2 } }), { m: { a: 1, b: 2 } }, 'an object added on both sides');
  assert.deepEqual(merge({ a: 1, b: 2 }, { a: 1 }, { a: 1, b: 2, c: 3 }), { a: 1, c: 3 }, 'a key deleted on one side');
});

test('one value changed to different things is refused, a delete against an edit included', () => {
  assert.equal(merge({ t: { a: 1 }, u: 1 }, { t: { a: 2 }, u: 1 }, { t: { a: 3 }, u: 2 }), null);
  assert.equal(merge({ a: 1 }, {}, { a: 5 }), null);
  assert.equal(merge({ a: 1 }, { a: 5 }, {}), null);
});

test('the same value set on both sides is no clash, whatever the key order', () => {
  assert.deepEqual(merge({ a: 1 }, { a: { x: 1, y: 2 } }, { a: { y: 2, x: 1 } }), { a: { x: 1, y: 2 } });
});

test('a rule merges its own top-level key where both sides changed it, and nothing deeper', () => {
  const rules = new Map<string, Rule>([['n', (_b, s) => ({ value: s })]]);
  assert.deepEqual(merge({ n: 1, t: 1 }, { n: 2, t: 1 }, { n: 3, t: 2 }, rules), { n: 2, t: 2 });
  assert.deepEqual(merge({ n: 1, t: 1 }, { n: 1, t: 2 }, { n: 3, t: 1 }, rules), { n: 3, t: 2 });
  assert.equal(merge({ x: { n: 1 } }, { x: { n: 2 } }, { x: { n: 3 } }, rules), null);
  assert.equal(merge({ n: 1 }, { n: 2 }, { n: 3 }, new Map([['n', () => null]])), null, 'a rule that does not apply');
});

test('a list of ids merges where the changes stand apart, and is refused whole otherwise', () => {
  assert.deepEqual(merge(order('c1', 'c2', 'c3'), order('c1', 'c2', 'c3', 'c4'), order('c0', 'c1', 'c2', 'c3')), order('c0', 'c1', 'c2', 'c3', 'c4'));
  assert.equal(merge(order('c1'), order('c1', 'c2'), order('c1', 'c3')), null, 'a chapter added at the end on each side');
  assert.equal(merge(order('c1', 'c2', 'c3', 'c4'), order('c2', 'c3', 'c4', 'c1'), order('c2', 'c3', 'c1', 'c4')), null, 'one chapter moved on both sides');
  assert.equal(merge(order('c1', 'c2', 'c3'), order('c2', 'c3', 'c1'), order('c2', 'c1', 'c3', 'c9')), null, 'and one side adding a chapter as well');
  assert.equal(merge({ s: [{ id: 1 }] }, { s: [{ id: 1 }, { id: 2 }] }, { s: [{ id: 0 }, { id: 1 }] }), null, 'a list of objects is one value');
  assert.equal(merge({}, { l: ['a'] }, { l: ['b'] }), null, 'a list added on both sides');
});

test('a list of records with ids merges record by record, replies included, and refuses a real clash', () => {
  const mark = (id: string, over: object = {}) => ({ id, state: 'open', thread: [{ id: `${id}-0`, body: 'x' }], ...over });
  const reply = (id: string, ...more: string[]) => ({ thread: [{ id: `${id}-0`, body: 'x' }, ...more.map((m) => ({ id: m, body: m }))] });
  const marks = (...list: object[]) => ({ version: 1, marks: list });
  assert.deepEqual(merge(marks(mark('a')), marks(mark('a'), mark('s')), marks(mark('o'), mark('a'))), marks(mark('o'), mark('a'), mark('s')));
  assert.deepEqual(merge(marks(mark('a')), marks(mark('a', reply('a', 'r1'))), marks(mark('a', reply('a', 'r2')))), marks(mark('a', reply('a', 'r1', 'r2'))));
  assert.deepEqual(merge(marks(mark('a'), mark('b')), marks(mark('a')), marks(mark('a', { state: 'resolved' }), mark('b'))), marks(mark('a', { state: 'resolved' })));
  assert.equal(merge(marks(mark('a')), marks(mark('a', { state: 'accepted' })), marks(mark('a', { state: 'rejected' }))), null);
  assert.equal(merge(marks(mark('a')), marks(), marks(mark('a', { state: 'resolved' }))), null, 'removed against changed');
  assert.equal(merge(marks(mark('a')), marks(mark('a', { state: 'resolved' })), marks()), null, 'changed against removed');
  assert.equal(merge(marks(mark('a'), mark('b'), mark('c')), marks(mark('b'), mark('c'), mark('a')), marks(mark('b'), mark('a'), mark('c'))), null, 'an order that would be dropped');
  assert.equal(merge(marks(mark('a')), marks(mark('a'), mark('s')), marks(mark('a'), mark('o'), mark('o'))), null, 'an id used twice');
});

test('where the server stands, every clash keeps its value and hands back the offline one, and the rest merges', () => {
  const run = (b: unknown, s: unknown, o: unknown) => { const r = mergeJsonText(JSON.stringify(b), JSON.stringify(s), JSON.stringify(o), { serverStands: true }); return r && [JSON.parse(r.text), r.kept]; };
  const value = (key: string[], sides: object) => ({ kind: 'value', key, ...sides });
  assert.deepEqual(run({ t: 1, n: { a: 1 } }, { t: 2, n: { a: 2 } }, { t: 3, n: { a: 3, b: 1 } }), [{ t: 2, n: { a: 2, b: 1 } }, [value(['t'], { server: 2, offline: 3 }), value(['n', 'a'], { server: 2, offline: 3 })]]);
  assert.deepEqual(run({ t: 1 }, {}, { t: 3 }), [{}, [value(['t'], { offline: 3 })]]);
  assert.deepEqual(run({ t: 1 }, { t: 3 }, {}), [{ t: 3 }, [value(['t'], { server: 3 })]]);
  assert.deepEqual(run({ l: [{ id: 'x', text: 'a' }] }, { l: [{ id: 'x', text: 'b' }] }, { l: [{ id: 'x', text: 'c' }] }), [{ l: [{ id: 'x', text: 'b' }] }, [value(['l', 'x', 'text'], { server: 'b', offline: 'c' })]]);
  assert.equal(run([1], [2], [3]), null, 'a file that is one value');
});

test('where the server stands, a list of records still merges record by record, and an edit outlives a delete', () => {
  const L = (...l: string[]) => l.map((x) => ({ id: x[0], text: x.slice(1) }));
  const run = (b: string[], s: string[], o: string[]) => {
    const r = mergeJsonText(...([b, s, o].map((l) => JSON.stringify({ notes: { c1: L(...l) } })) as [string, string, string]), { serverStands: true })!;
    return [JSON.parse(r.text).notes.c1.map((x: { id: string; text: string }) => x.id + x.text), r.kept];
  };
  const kept = (server: string[], offline: string[]) => [{ kind: 'value', key: ['notes', 'c1'], server, offline }];
  assert.deepEqual(run(['aold', 'bkeep'], ['bkeep'], ['aold and new', 'bkeep', 'cadded']), [['aold and new', 'bkeep', 'cadded'], []], 'deleted there, edited here');
  assert.deepEqual(run(['aold', 'bkeep'], ['aserver', 'bkeep'], ['bkeep', 'cadded']), [['aserver', 'bkeep', 'cadded'], []], 'edited there, deleted here');
  assert.deepEqual(run(['a1', 'b2'], ['aserver', 'b2'], ['aoffline', 'b2', 'cadded']), [['aserver', 'b2', 'cadded'], [{ kind: 'value', key: ['notes', 'c1', 'a', 'text'], server: 'server', offline: 'offline' }]]);
  assert.deepEqual(run(['a1', 'b2', 'c3'], ['b2', 'c3', 'a1'], ['b2', 'a1', 'c3', 'dnew']), [['b2', 'c3', 'dnew', 'a1'], kept(['b', 'c', 'a'], ['b', 'a', 'c', 'd'])], 'an order that is dropped');
  assert.deepEqual(run(['a1', 'b2'], ['a1'], ['b2']), [[], []], 'a delete on each side');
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

test('an offline __proto__ key is kept like any other key', () => {
  assert.equal(mergeJsonText('{"a":1}', '{"a":2}', '{"a":1,"__proto__":{"x":1}}')?.text, '{"a":2,"__proto__":{"x":1}}');
  assert.equal(mergeJsonText('{"__proto__":1}', '{"__proto__":2}', '{"__proto__":3}'), null);
});
