// Rule: a merge of book.json never drops a chapter either side added, never lists one twice,
// and never refuses the file for the keys that every save touches.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOOK_RULES } from '../../../server/merge/book.ts';
import { mergeIds } from '../../../server/merge/ids.ts';
import { mergeJsonText } from '../../../server/merge/json.ts';

const merge = (b: object, s: object, o: object) => {
  const merged = mergeJsonText(JSON.stringify(b), JSON.stringify(s), JSON.stringify(o), { rules: BOOK_RULES, serverStands: true });
  return merged === null ? null : JSON.parse(merged.text);
};
const run = (b: string, s: string, o: string) => mergeIds([...b], [...s], [...o]).ids.join('');

/** Every order of every choice of `ids`. */
function orders(ids: string): string[] {
  return ['', ...[...ids].flatMap((x) => orders(ids.replace(x, '')).map((rest) => x + rest))];
}

test('added chapters stand after the chapter they followed, the server\'s first', () => {
  assert.equal(run('1', '12', '19'), '129');
  assert.equal(run('123', 'a1b23', 'x12y3'), 'ax1b2y3');
  assert.equal(run('1234', '2341', '2314x'), '234x1', 'both moved 1: the server\'s order, and the new chapter is in');
  assert.equal(run('1234', '134', '124x'), '14x', 'a removal beside another');
  assert.equal(run('1234', '2134', '12x43'), '2x134', 'moves that touch: the server\'s order');
  assert.equal(run('123456', '213456', '12346x5'), '21346x5', 'moves apart from each other');
});

test('on every small pair of edits, an id is in exactly when it was added or neither side removed it', () => {
  const sides = orders('123xy');
  let dropped = 0;
  for (const s of sides) {
    for (const o of orders('123xz')) {
      const r = run('123', s, o);
      const want = [...'123xyz'].filter((id) => ('123'.includes(id) ? s.includes(id) && o.includes(id) : s.includes(id) || o.includes(id)));
      assert.deepEqual([...r].sort(), want, `server ${s} offline ${o} gives ${r}`);
      // Said to be dropped exactly when the chapters both sides kept end up in another order than both sides' own changes give.
      const { orderDropped } = mergeIds([...'123'], [...s], [...o]);
      const left = (ids: string) => [...ids].filter((id) => '123'.includes(id) && s.includes(id) && o.includes(id)).join('');
      if (orderDropped) assert.ok(left(r) === left(s) && left(r) !== left(o), `${s} ${o}`);
      else if (left(r) !== left(o)) assert.ok([...left(o)].sort().join('') === left(o), `${s} ${o}: the offline order went unsaid`);
      dropped += Number(orderDropped);
      if (o === '123') assert.equal(r, s);
      if (s === '123') assert.equal(r, o);
    }
  }
  assert.ok(dropped > 100, String(dropped));
});

test('bookkeeping never refuses the file: the server\'s value, and the larger tally of each day', () => {
  const book = (over: object) => ({ title: 'A', modified: 1, lastPosition: { at: 1 }, wordCount: 10, dailyCounts: { d1: { start: 0, end: 10 } }, ...over });
  const server = book({ modified: 2, lastPosition: { at: 2 }, wordCount: 20, dailyCounts: { d1: { start: 0, end: 20 }, d2: { start: 20, end: 25 } } });
  const offline = book({ title: 'B', modified: 3, lastPosition: { at: 3 }, wordCount: 90, dailyCounts: { d1: { start: 0, end: 15 }, d2: { start: 10, end: 90 }, d3: { start: 90, end: 91 } } });
  assert.deepEqual(merge(book({}), server, offline), { ...server, title: 'B', dailyCounts: { d1: { start: 0, end: 20 }, d2: { start: -55, end: 25 }, d3: { start: 90, end: 91 } } });
});

test('removals on both sides join, and an empty list of them goes', () => {
  const book = (chapterOrder: string[], removedChapters?: string[]) => ({ chapterOrder, ...(removedChapters ? { removedChapters } : {}) });
  assert.deepEqual(merge(book(['1', '2', '3']), book(['1', '3'], ['2']), book(['1', '2'], ['3'])), book(['1'], ['2', '3']));
  assert.deepEqual(merge(book(['1'], ['2', '3']), book(['1', '2'], ['3']), book(['1', '3'], ['2'])), book(['1', '2', '3']));
  assert.deepEqual(merge(book(['1']), book(['1', '1', '2', '2']), book(['1', '3', '3'])), book(['1', '2', '3']), 'an id a list repeats counts once');
});
