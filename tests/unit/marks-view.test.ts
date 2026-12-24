// Rules for drawing marks: every open mark whose quote is found is drawn under its
// kind's name, once, at the words it quotes; a closed mark is never drawn; a mark whose
// quote is gone is listed as stale, never dropped; the caret is in the smallest mark
// around it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mark } from '../../src/generated/hoard-marks-v1.js';
import { anchorAt, anchorPoint } from '../../src/hoard/marks/anchor.ts';
import { newMark, transition } from '../../src/hoard/marks/model.ts';
import { drawChapter, isIn, label, markAt, orderForList, straysOf } from '../../src/hoard/marks/view.ts';
import { pageLetters } from '../../src/hoard/marks/swap.ts';

const at = '2026-10-15T21:00:00.000Z';
const text = ['The tide came in at dusk.', 'Mara counted the boats twice.'];
/** A page of plain paragraphs, as the window reads it. */
const read = (list: readonly string[]) => ({ paragraphs: () => list, letters: () => pageLetters(list) });
const mark = (id: string, place: { pIdx: number; off: number; len: number }, kind: Mark['kind'] = 'comment'): Mark =>
  newMark({ id, kind, anchor: anchorAt(text, place), body: kind === 'comment' ? 'Note.' : undefined, who: 'author', at });

test('open marks are drawn at their words under their kind; closed ones are not drawn but still listed', () => {
  const marks = [
    mark('m-aaaa1', { pIdx: 1, off: 5, len: 7 }),
    mark('m-aaaa2', { pIdx: 0, off: 4, len: 4 }, 'highlight'),
    transition(mark('m-aaaa3', { pIdx: 0, off: 20, len: 4 }), 'resolved', 'author', at),
  ];
  const drawn = drawChapter('c1', marks, read(text));
  assert.deepEqual(drawn.places.comment, [{ chId: 'c1', pIdx: 1, off: 5, len: 7 }]);
  assert.deepEqual(drawn.places.highlight, [{ chId: 'c1', pIdx: 0, off: 4, len: 4 }]);
  assert.deepEqual(drawn.places.flagged, []);
  assert.deepEqual([...drawn.found.keys()].sort(), ['m-aaaa1', 'm-aaaa2', 'm-aaaa3']);
  assert.deepEqual(drawn.stale, []);
});

test('a mark whose quote is gone is stale, not drawn, and still listed', () => {
  const marks = [mark('m-aaaa1', { pIdx: 1, off: 5, len: 7 })];
  const drawn = drawChapter('c1', marks, read([text[0], 'Mara counts the boats twice.']));
  assert.deepEqual(drawn.places.comment, []);
  assert.deepEqual(drawn.stale, ['m-aaaa1']);
  assert.deepEqual(orderForList(marks, drawn).map((m) => m.id), ['m-aaaa1']);
});

test('the list follows the page, with stale marks at their old place', () => {
  const marks = [
    mark('m-late1', { pIdx: 1, off: 17, len: 5 }),
    mark('m-gone1', { pIdx: 1, off: 0, len: 4 }),
    mark('m-first', { pIdx: 0, off: 0, len: 3 }),
  ];
  const page = [text[0], 'Ana counted the boats twice.'];
  assert.deepEqual(orderForList(marks, drawChapter('c1', marks, read(page))).map((m) => m.id), ['m-first', 'm-gone1', 'm-late1']);
});

test('the caret is in the smallest drawn mark around it, at either edge, and in none outside', () => {
  const marks = [mark('m-wide1', { pIdx: 1, off: 0, len: 0 }), mark('m-narro', { pIdx: 1, off: 5, len: 7 })];
  const drawn = drawChapter('c1', marks, read(text));
  assert.equal(markAt(drawn, marks, { chId: 'c1', pIdx: 1, off: 6, len: 0 }), 'm-narro');
  assert.equal(markAt(drawn, marks, { chId: 'c1', pIdx: 1, off: 5, len: 0 }), 'm-narro');
  assert.equal(markAt(drawn, marks, { chId: 'c1', pIdx: 1, off: 12, len: 0 }), 'm-narro');
  assert.equal(markAt(drawn, marks, { chId: 'c1', pIdx: 1, off: 20, len: 0 }), 'm-wide1');
  assert.equal(markAt(drawn, marks, { chId: 'c1', pIdx: 0, off: 3, len: 0 }), null);
  const resolved = [transition(marks[1], 'resolved', 'author', at)];
  assert.equal(markAt(drawChapter('c1', resolved, read(text)), resolved, { chId: 'c1', pIdx: 1, off: 6, len: 0 }), null, 'a closed mark is not under the caret');
});

// Rule: a card names what its mark is about in words: a note quotes its words, and a
// suggestion says the change it asks for.
test('a card names a note by its quote and a suggestion by its change', () => {
  assert.equal(label(mark('m-l1', { pIdx: 0, off: 4, len: 4 })), '“tide”');
  assert.equal(label(newMark({ id: 'm-l2', kind: 'deletion', anchor: anchorAt(text, { pIdx: 0, off: 4, len: 4 }), who: 'author', at })), 'Delete “tide”');
  assert.equal(label(newMark({ id: 'm-l3', kind: 'insertion', anchor: anchorPoint(text, { pIdx: 0, off: 4 }), proposed: 'evening ', who: 'author', at })), 'Insert “evening ”');
  assert.equal(label(newMark({ id: 'm-l4', kind: 'substitution', anchor: anchorAt(text, { pIdx: 0, off: 4, len: 4 }), proposed: 'sea', who: 'author', at })), 'Replace “tide” with “sea”');
});

test('an insertion is drawn on the letter after its point, or the one before at a paragraph\'s end', () => {
  const lines = ['Mara counted 🐟 boats', 'Dusk.', ''];
  const ins = (id: string, pIdx: number, off: number) => newMark({ id, kind: 'insertion', anchor: anchorPoint(lines, { pIdx, off }), proposed: ',', who: 'author', at });
  const marks = [ins('m-i1', 0, 4), ins('m-i2', 0, 13), ins('m-i3', 1, 5), ins('m-i4', 2, 0), transition(ins('m-i5', 1, 0), 'flagged', 'librarian', at)];
  const drawn = drawChapter('c1', marks, read(lines));
  assert.deepEqual(drawn.found.get('m-i1'), { pIdx: 0, off: 4, len: 0 }, 'found at its point');
  assert.deepEqual(drawn.places.insertion, [
    { chId: 'c1', pIdx: 0, off: 4, len: 1 },
    { chId: 'c1', pIdx: 0, off: 13, len: 2 },
    { chId: 'c1', pIdx: 1, off: 4, len: 1 },
  ]);
  assert.deepEqual(drawn.places.flagged, [{ chId: 'c1', pIdx: 1, off: 0, len: 1 }]);
  assert.deepEqual(drawn.places.suggestion, []);
  assert.deepEqual(drawn.stale, [], 'an empty paragraph has no letter to draw on, but the insertion is found');
});

test('a closed mark whose words are gone is not stale: an accepted change removes them', () => {
  const sub = newMark({ id: 'm-c1', kind: 'substitution', anchor: anchorAt(text, { pIdx: 0, off: 4, len: 4 }), proposed: 'sea', who: 'author', at });
  const after = ['The sea came in at dusk.', text[1]];
  assert.deepEqual(drawChapter('c1', [sub], read(after)).stale, ['m-c1'], 'an open one is');
  assert.deepEqual(drawChapter('c1', [transition(sub, 'accepted', 'librarian', at)], read(after)).stale, []);
  assert.deepEqual(drawChapter('c1', [transition(sub, 'rejected', 'author', at)], read(after)).stale, []);
});

test('Card-Shows-The-Whole-Change: a suggestion\'s label holds every word it takes out and puts in', () => {
  const [old, fresh] = ['the old tide '.repeat(40), 'the new tide '.repeat(40)];
  for (const kind of ['substitution', 'insertion', 'deletion'] as const) {
    const anchor = kind === 'insertion' ? anchorPoint([old], { pIdx: 0, off: 0 }) : anchorAt([old], { pIdx: 0, off: 0, len: old.length });
    const said = label(newMark({ id: 'm-long1', kind, anchor, proposed: kind === 'deletion' ? undefined : fresh, who: 'author', at }));
    if (kind !== 'insertion') assert.ok(said.includes(old), kind);
    if (kind !== 'deletion') assert.ok(said.includes(fresh), kind);
  }
});

test('Gone-Chapter-Keeps-Its-Marks: the waiting marks of chapters the book does not list are found, and only those', () => {
  const waiting = mark('m-wait1', { pIdx: 0, off: 4, len: 4 }, 'deletion');
  const flagged = transition(mark('m-flag1', { pIdx: 0, off: 4, len: 4 }, 'deletion'), 'flagged', 'librarian', at);
  const closed = transition(mark('m-done1', { pIdx: 0, off: 4, len: 4 }), 'resolved', 'author', at);
  const marks = { c1: [mark('m-here1', { pIdx: 1, off: 0, len: 4 })], c2: [waiting, closed, flagged] };
  assert.deepEqual(straysOf(marks, ['c1']).map((m) => m.id), ['m-wait1', 'm-flag1']);
  assert.deepEqual(straysOf(marks, ['c1'], new Set(['m-done1', 'm-here1'])).map((m) => m.id), ['m-wait1', 'm-done1', 'm-flag1']);
  assert.deepEqual(straysOf(marks, ['c1', 'c2']), []);
  assert.deepEqual(straysOf(marks, null), [], 'with no book open nothing is gone');
});

test('Gone-Chapter-Keeps-Its-Marks: a mark is in another chapter when enough of what stood around it is there too', () => {
  const quote = mark('m-move1', { pIdx: 1, off: 17, len: 5 });
  const point = newMark({ id: 'm-move2', kind: 'insertion', anchor: anchorPoint(text, { pIdx: 1, off: text[1].length }), proposed: ' Then again.', who: 'author', at });
  assert.equal(quote.anchor.exact, 'boats');
  const merged = ['The harbour was still.', ...text];
  assert.ok(isIn(quote, read(merged)));
  assert.ok(isIn(point, read(merged)));
  assert.equal(isIn(quote, read(['Two boats lay on the sand.'])), false, 'the same word elsewhere is not enough');
  assert.equal(isIn(point, read(['Nothing of it.'])), false);
});

/** A card of a clash: these paragraphs of the page for those of the other device. */
const swap = (page: readonly string[], pIdx: number, count: number, card: readonly string[]): Mark => ({
  ...newMark({
    id: 'm-swap1', who: 'author', at,
    kind: count === 0 ? 'insertion' : card.length === 0 ? 'deletion' : 'substitution',
    anchor: count === 0 ? anchorPoint(page, { pIdx, off: page[pIdx].length }) : anchorAt(page, { pIdx, off: 0, len: 0 }),
    proposed: card.length === 0 ? undefined : card.join('\n'),
  }),
  swap: { page: page.slice(pIdx, pIdx + count).map((t) => `<p>${t}</p>`), card: card.map((t) => `<p>${t}</p>`), ...(count === 0 ? { after: `<p>${page[pIdx]}</p>` } : {}) },
});

test('a card says which footnotes it takes out and puts in', () => {
  const noted = (note: string) => `<p>She slept.<span class="fn" data-note="${note}" contenteditable="false"></span></p>`;
  const card: Mark = { ...swap(['She slept.'], 0, 1, ['She slept on.']), swap: { page: [noted('Or so &quot;she&quot; said.')], card: ['<p>She slept on.</p>'] } };
  assert.equal(label(card), 'Replace \u201cShe slept. [note: Or so "she" said.]\u201d\nwith \u201cShe slept on.\u201d');
});

test('a card of whole paragraphs is drawn on all of them, and says all it takes out and puts in', () => {
  const page = [...text, 'She slept.', 'The end.'];
  const two = swap(page, 1, 2, ['Mara slept.']);
  assert.deepEqual(drawChapter('c1', [two], read(page)).places.suggestion, [1, 2].map((pIdx) => ({ chId: 'c1', pIdx, off: 0, len: page[pIdx].length })));
  assert.equal(label(two), 'Replace \u201cMara counted the boats twice.\nShe slept.\u201d\nwith \u201cMara slept.\u201d');
  assert.equal(label(swap(page, 1, 1, [])), 'Delete \u201cMara counted the boats twice.\u201d');
  const added = swap(page, 1, 0, ['A <i>new</i> one.', 'And more.']);
  assert.equal(label(added), 'Insert \u201cA new one.\nAnd more.\u201d');
  assert.deepEqual(drawChapter('c1', [added], read(page)).places.insertion, [{ chId: 'c1', pIdx: 1, off: page[1].length - 1, len: 1 }]);
  for (const changed of [[page[0], page[1], 'She slept!', page[3]], [page[0], page[2], page[3]], [page[0], page[1], 'Then.', page[2], page[3]]]) {
    const drawn = drawChapter('c1', [two], read(changed));
    assert.deepEqual([drawn.stale, drawn.places.suggestion], [['m-swap1'], []], JSON.stringify(changed));
  }
  assert.ok(isIn(two, read(['Another chapter.', ...page])));
  assert.equal(isIn(swap(['a', 'Yes.', 'b'], 1, 1, ['No.']), read(['Another chapter.', 'Yes.'])), false, 'a short line that reads the same elsewhere is not it');
});
