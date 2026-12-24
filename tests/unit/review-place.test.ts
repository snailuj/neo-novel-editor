// Rules for where an accepted suggestion goes:
// - Its-Own-Line: words that only read the same elsewhere, with other words around them, are not its place;
// - Already-There: a page that has the change is told from one that has yet to get it, for
//   every kind, also where the new words hold the old ones or the old ones hold the new;
// - Whole-Words: a place never cuts a word in two that the mark did not cut;
// - Neighbours-Change: its place is still found when the paragraphs beside it took their own suggestions.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mark } from '../../src/generated/hoard-marks-v1.js';
import { anchorAt, anchorPoint } from '../../src/hoard/marks/anchor.ts';
import { newMark, transition } from '../../src/hoard/marks/model.ts';
import { placeFor } from '../../src/hoard/review/place.ts';

const at = '2026-10-15T21:00:00.000Z';
let made = 0;
const suggest = (page: readonly string[], pIdx: number, proposed: string | undefined, span?: { off: number; len: number }): Mark => {
  made += 1;
  const anchor = span?.len === 0 ? anchorPoint(page, { pIdx, off: span.off }) : anchorAt(page, { pIdx, off: span?.off ?? 0, len: span?.len ?? 0 });
  return newMark({ id: `m-${made}`, kind: anchor.exact === '' ? 'insertion' : proposed === undefined ? 'deletion' : 'substitution', anchor, proposed, who: 'author', at });
};
const apply = (page: readonly string[], mark: Mark, place: { pIdx: number; off: number; len: number }) => (
  page.map((p, i) => (i === place.pIdx ? p.slice(0, place.off) + (mark.proposed ?? '') + p.slice(place.off + place.len) : p)));
const accepted = (mark: Mark) => transition(mark, 'accepted', 'author', at);

const PAGE = ['The tide came in at dusk.', '"Did you see them go?"', 'Yes.', 'Mara counted the boats twice, then the ropes.', '"Was it you?" the harbour master asked.', 'Yes.', 'He wrote it down.'];

const CASES: [string, Mark][] = [
  ['a rewritten paragraph', suggest(PAGE, 3, 'Mara counted nothing.')],
  ['words added at the end', suggest(PAGE, 3, ' She slept.', { off: PAGE[3].length, len: 0 })],
  ['words added at the start', suggest(PAGE, 3, 'Then ', { off: 0, len: 0 })],
  ['words that hold the old ones', suggest(PAGE, 3, `${PAGE[3]} She slept.`)],
  ['old words that hold the new ones', suggest(PAGE, 3, 'Mara counted the boats twice')],
  ['a paragraph taken out', suggest(PAGE, 3, undefined)],
  ['a few words taken out', suggest(PAGE, 3, undefined, { off: 5, len: 8 })],
  ['a short line', suggest(PAGE, 5, 'No.')],
  ['the first paragraph', suggest(PAGE, 0, 'The tide went out.')],
  ['the last paragraph', suggest(PAGE, 6, 'He wrote nothing.')],
];

test('Already-There: the change goes in once, and is then found to be there', () => {
  for (const [name, mark] of CASES) {
    const first = placeFor(mark, PAGE, [mark]);
    assert.ok(first && !first.there, name);
    assert.deepEqual([first.place.pIdx, PAGE[first.place.pIdx].slice(first.place.off, first.place.off + first.place.len)], [mark.anchor.pIdx, mark.anchor.exact], name);
    const after = apply(PAGE, mark, first.place);
    assert.deepEqual(placeFor(mark, after, [mark]), { there: true }, name);
  }
});

test('Its-Own-Line: with its paragraph gone, a line that reads the same elsewhere is not taken for it', () => {
  for (const [pIdx, twin] of [[2, 5], [5, 2]]) {
    const mark = suggest(PAGE, pIdx, 'Yes, both of them.');
    const gone = PAGE.filter((_, i) => i !== pIdx);
    assert.ok(gone.includes(PAGE[twin]));
    assert.equal(placeFor(mark, gone, [mark]), null, `line ${pIdx}`);
    assert.equal(placeFor(mark, ['Yes.'], [mark]), null, 'alone in another chapter');
  }
  const only = suggest(['Yes.'], 0, 'No.');
  assert.deepEqual(placeFor(only, ['Yes.'], [only]), { there: false, place: { pIdx: 0, off: 0, len: 4 } }, 'alone in its own');
  // a longer line, of which there is one left
  const refrain = 'Nobody on the quay said a word.';
  const page = ['One went first.', refrain, 'Two went after.', 'Three stayed at home.', refrain, 'Four was asleep.'];
  const mark = suggest(page, 1, 'Somebody spoke.');
  assert.equal(placeFor(mark, page.filter((_, i) => i !== 1), [mark]), null);
});

test('Its-Own-Line: a paragraph is still its own when it moved, or one side of it changed', () => {
  const mark = suggest(PAGE, 5, 'No.');
  const edited = PAGE.map((p, i) => (i === 6 ? 'He shut the book.' : p));
  for (const page of [edited, ['A new start.', ...edited]]) {
    const found = placeFor(mark, page, [mark]);
    assert.ok(found && !found.there);
    assert.equal(page[found.place.pIdx - 1], PAGE[4]);
  }
});

test('Whole-Words: a quote that now runs into the middle of a word is not its place, and one made inside a word still is', () => {
  const first = (line: string) => [line, ...PAGE.slice(1)];
  const page = first('The tide came in at dusk');
  const more = suggest(page, 0, 'The tide came in at dusk and rose');
  assert.equal(placeFor(more, first('The tide came in at duskfall'), [more]), null);
  assert.deepEqual(placeFor(more, first('The tide came in at dusk, then rose'), [more]), { there: false, place: { pIdx: 0, off: 0, len: 24 } });
  assert.equal(placeFor(more, first('The tide came in at dusk and roses'), [more])?.there, false, 'nor are the new words there');
  const added = suggest(page, 0, ' and rose', { off: 24, len: 0 });
  assert.equal(placeFor(added, ['The tide came in at duskfall', 'Zed slept.'], [added]), null);
  const last = [...PAGE.slice(0, 6), 'he wrote it all down again'];
  const less = suggest(last, 6, 'he wrote');
  assert.equal(placeFor(less, [...PAGE.slice(0, 6), 'she wrote it all down again'], [less]), null);
  const inside = suggest(PAGE, 3, 'ounte', { off: 6, len: 5 });
  assert.deepEqual(placeFor(inside, PAGE, [inside]), { there: false, place: { pIdx: 3, off: 6, len: 5 } });
});

test('Neighbours-Change: every paragraph\'s suggestion can be accepted, in any order', () => {
  const lines = ['"Who goes there?"', '"Only me."', '"Say your name."', '"Mara, from the ferry."', '"Come up, then."', '"I would rather not."'];
  const orders = [[0, 1, 2, 3, 4, 5], [5, 4, 3, 2, 1, 0], [0, 2, 4, 1, 3, 5], [1, 3, 5, 0, 2, 4]];
  for (const order of orders) {
    let marks = lines.map((line, i) => suggest(lines, i, i % 2 ? `${line} She waited.` : 'Nobody spoke at all.'));
    let page: readonly string[] = lines;
    for (const i of order) {
      const found = placeFor(marks[i], page, marks);
      assert.ok(found && !found.there, `${order.join()} at ${i}`);
      assert.equal(found.place.pIdx, i);
      page = apply(page, marks[i], found.place);
      marks = marks.map((m, k) => (k === i ? accepted(m) : m));
    }
    assert.deepEqual(page, lines.map((line, i) => marks[i].proposed ?? line));
  }
});
