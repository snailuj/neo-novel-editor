// Rule: a mark finds its own words wherever they moved, and nothing else. It is found
// by its exact quote inside one paragraph, the context either side picks between
// copies of the quote, the place it was made breaks a full tie, and a quote that is
// gone finds nothing rather than something near it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { anchorAt, anchorPoint, locate } from '../../src/hoard/marks/anchor.ts';

const book = ['The tide came in at dusk.', 'Mara counted the boats twice.', 'Nobody spoke of the lighthouse.'];

test('a mark is found where it was made', () => {
  const anchor = anchorAt(book, { pIdx: 1, off: 5, len: 7 });
  assert.equal(anchor.exact, 'counted');
  assert.equal(anchor.prefix, 'The tide came in at dusk.\nMara ');
  assert.equal(anchor.suffix, ' the boats twice.\nNobody spoke o');
  assert.deepEqual(locate(book, anchor), { pIdx: 1, off: 5, len: 7 });
});

test('a place with no length anchors the whole paragraph', () => {
  const anchor = anchorAt(book, { pIdx: 2, off: 4, len: 0 });
  assert.equal(anchor.exact, book[2]);
  assert.deepEqual(locate(book, anchor), { pIdx: 2, off: 0, len: book[2].length });
});

test('context either side is cut at 32 units', () => {
  const long = ['x'.repeat(50) + 'mark' + 'y'.repeat(50)];
  const anchor = anchorAt(long, { pIdx: 0, off: 50, len: 4 });
  assert.equal(anchor.prefix, 'x'.repeat(32));
  assert.equal(anchor.suffix, 'y'.repeat(32));
});

test('a mark follows its words when paragraphs come before it and text grows around it', () => {
  const anchor = anchorAt(book, { pIdx: 1, off: 5, len: 7 });
  const edited = ['A new opening.', 'Another one.', book[0], 'Mara, tired, counted the boats twice.', book[2]];
  assert.deepEqual(locate(edited, anchor), { pIdx: 3, off: 13, len: 7 });
});

test('of two copies of the quote, the one whose context matches wins, whichever comes first', () => {
  const twice = ['She said yes at the door.', 'Later she said yes at the gate.'];
  const atGate = anchorAt(twice, { pIdx: 1, off: 15, len: 3 });
  const atDoor = anchorAt(twice, { pIdx: 0, off: 9, len: 3 });
  assert.deepEqual(locate(twice, atGate), { pIdx: 1, off: 15, len: 3 });
  assert.deepEqual(locate(twice, atDoor), { pIdx: 0, off: 9, len: 3 });
  // swapped round, each still finds its own
  const swapped = [twice[1], twice[0]];
  assert.deepEqual(locate(swapped, atGate), { pIdx: 0, off: 15, len: 3 });
  assert.deepEqual(locate(swapped, atDoor), { pIdx: 1, off: 9, len: 3 });
});

test('the context before the quote decides when the context after is the same', () => {
  const pair = ['At the door, yes. Then on.', 'At the gate, yes. Then on.'];
  const atGate = anchorAt(pair, { pIdx: 1, off: 13, len: 3 });
  assert.deepEqual(locate([pair[1], pair[0]], atGate), { pIdx: 0, off: 13, len: 3 });
});

test('a full tie goes to the copy nearest where the mark was made', () => {
  const same = ['Echo.', 'Echo.', 'Echo.'];
  for (const pIdx of [0, 1, 2]) {
    assert.deepEqual(locate(same, anchorAt(same, { pIdx, off: 0, len: 0 })), { pIdx, off: 0, len: 5 });
  }
  // the context is gone everywhere, so only the stored place can choose
  const anchor = { ...anchorAt(same, { pIdx: 2, off: 0, len: 4 }), prefix: 'zzz', suffix: 'qqq' };
  assert.deepEqual(locate(['Echo here.', 'Echo there.', 'Echo where.'], anchor), { pIdx: 2, off: 0, len: 4 });
});

test('a quote that is gone is found nowhere, even when something close is there', () => {
  const anchor = anchorAt(book, { pIdx: 1, off: 5, len: 7 });
  assert.equal(locate([book[0], 'Mara counts the boats twice.', book[2]], anchor), null);
  assert.equal(locate([], anchor), null);
});

test('a quote is never found across a paragraph boundary', () => {
  const anchor = { exact: 'dusk.Mara', prefix: '', suffix: '', pIdx: 0, off: 0, commit: null };
  assert.equal(locate(book, anchor), null);
  const joined = { exact: 'dusk.\nMara', prefix: '', suffix: '', pIdx: 0, off: 0, commit: null };
  assert.equal(locate(book, joined), null);
});

test('context never splits a surrogate pair', () => {
  const owl = ['🦉'.repeat(20) + 'hoot' + '🦉'.repeat(20)];
  const anchor = anchorAt(owl, { pIdx: 0, off: 40, len: 4 });
  assert.equal(anchor.prefix, '🦉'.repeat(16));
  assert.equal(anchor.suffix, '🦉'.repeat(16));
  // 32 units either side of the quote land inside an owl: the half owl is left out
  const odd = ['a' + '🦉'.repeat(20) + 'ehoot' + 'd' + '🦉'.repeat(16)];
  const cut = anchorAt(odd, { pIdx: 0, off: 42, len: 4 });
  assert.equal(cut.prefix, '🦉'.repeat(15) + 'e');
  assert.equal(cut.suffix, 'd' + '🦉'.repeat(15));
  assert.deepEqual(locate(odd, cut), { pIdx: 0, off: 42, len: 4 });
});

test('a place outside the text is refused', () => {
  assert.throws(() => anchorAt(book, { pIdx: 3, off: 0, len: 0 }), RangeError);
  assert.throws(() => anchorAt(book, { pIdx: 0, off: 20, len: 10 }), RangeError);
});

// Rule: an insertion quotes no words, so it is anchored at a point and found again where
// its context still meets: the whole of the text before it or the whole of the text after
// it must still be there, and the side that matches more wins.
test('an insertion point is anchored by the text either side and found where it was made', () => {
  const anchor = anchorPoint(book, { pIdx: 1, off: 4 });
  assert.equal(anchor.exact, '');
  assert.equal(anchor.prefix, 'The tide came in at dusk.\nMara');
  assert.equal(anchor.suffix, ' counted the boats twice.\nNobody');
  assert.deepEqual(locate(book, anchor), { pIdx: 1, off: 4, len: 0 });
});

test('an insertion point follows its context when paragraphs come before it', () => {
  const anchor = anchorPoint(book, { pIdx: 1, off: 4 });
  assert.deepEqual(locate(['A new opening.', ...book], anchor), { pIdx: 2, off: 4, len: 0 });
});

test('an insertion point survives an edit on one side of it', () => {
  const anchor = anchorPoint(book, { pIdx: 1, off: 4 });
  const edited = [book[0], book[1], 'Somebody spoke of the lighthouse.'];
  assert.deepEqual(locate(edited, anchor), { pIdx: 1, off: 4, len: 0 });
  const before = ['The tide went out at dawn.', book[1], book[2]];
  assert.deepEqual(locate(before, anchor), { pIdx: 1, off: 4, len: 0 });
});

test('an insertion point whose context is gone on both sides finds nothing', () => {
  const anchor = anchorPoint(book, { pIdx: 1, off: 4 });
  assert.equal(locate([book[0], 'Someone else entirely.', 'Nothing here.'], anchor), null);
});

test('an insertion point in an empty chapter is found at its start', () => {
  const anchor = anchorPoint([''], { pIdx: 0, off: 0 });
  assert.deepEqual(locate([''], anchor), { pIdx: 0, off: 0, len: 0 });
});

test('an insertion point outside its paragraph is refused', () => {
  assert.throws(() => anchorPoint(book, { pIdx: 0, off: 99 }), RangeError);
  assert.throws(() => anchorPoint(book, { pIdx: 9, off: 0 }), RangeError);
});

// Rule: a mark on words the reader sees stays on words the reader sees. A link typed
// [[Name|words]] shows its words alone, so one that comes to lead elsewhere, or back,
// moves no mark into its name, whatever the mark covers and however long the names are.
const LEDS: [was: string, now: string, what: string][] = [
  ['[[Ferry Toll]]', '[[Ferry Tolls|Ferry Toll]]', 'bare'],
  ['[[ Ferry Toll ]]', '[[ Ferry Tolls |Ferry Toll]]', 'with space at its ends'],
  ['[[Ferry\n  Toll]]', '[[Ferry Tolls|Ferry\n  Toll]]', 'broken over two lines'],
  ['[[Ferry Toll of the Northern Isles and the Sound]]', '[[Ferry Toll of the Northern Isles and the Sounds|Ferry Toll of the Northern Isles and the Sound]]', 'longer than the surroundings a mark keeps'],
  ['[[Ferry Toll|Ferry Toll]]', '[[Ferry Tolls|Ferry Toll]]', 'with its name for its words'],
];
for (const [was, now, what] of LEDS) {
  test(`a mark on a link's words, over them, or a point in them stays on what is seen as the link leads elsewhere and back: ${what}`, () => {
    const [before, after] = ['Nobody has settled who at the quay pays the ', ' at dusk, or in what coin, and to whom.'];
    const [one, other] = [[book[0]!, before + was + after], [book[0]!, before + now + after]];
    /** Where the shown words begin in each. */
    const words = (p: string) => (p.includes('|') ? p.lastIndexOf('|') + 1 : before.length + (/^\[\[\s*/.exec(p.slice(before.length))![0].length));
    for (const [from, to] of [[one, other], [other, one], [one, one], [other, other]] as const) {
      const [a, b] = [words(from[1]!), words(to[1]!)];
      for (const [off, len] of [[0, 10], [0, 5], [6, 4], [1, 3]] as const) {
        const [x, y] = was.includes('\n') && off + len > 5 ? [off, 5 - off] : [off, len];
        if (y <= 0) continue;
        assert.deepEqual(locate(to, anchorAt(from, { pIdx: 1, off: a + x, len: y })), { pIdx: 1, off: b + x, len: y }, `${x}+${y}`);
      }
      for (const off of [0, 1, 5]) assert.deepEqual(locate(to, anchorPoint(from, { pIdx: 1, off: a + off })), { pIdx: 1, off: b + off, len: 0 }, `point ${off}`);
      // the whole sentence, the link in it; a mark over a line's end was never found again
      if (was.includes('\n')) continue;
      const start = 'Nobody '.length;
      const end = (p: string) => p.indexOf(' at dusk') + ' at dusk'.length;
      assert.deepEqual(locate(to, anchorAt(from, { pIdx: 1, off: start, len: end(from[1]!) - start })), { pIdx: 1, off: start, len: end(to[1]!) - start });
    }
  });
}

test('a mark made in a link\'s name, where its HTML shows it, stays there, and its words gone, a mark goes to no name', () => {
  const page = ['Pay the [[Ferry Tolls|fare]] to the Ferry Tolls clerk.'];
  for (const off of [10, page[0]!.lastIndexOf('Ferry')]) assert.deepEqual(locate(page, anchorAt(page, { pIdx: 0, off, len: 11 })), { pIdx: 0, off, len: 11 });
  const anchor = anchorAt(['Pay the [[Ferry Toll]] now.'], { pIdx: 0, off: 10, len: 10 });
  assert.equal(locate(['Pay the [[Ferry Toll|dues]] now.'], anchor), null);
});

test('on a page that reads as it did, a mark is where it was made, though its surroundings cut a link where its kind can\'t be told', () => {
  // the "!" of a note shown inside another is just past what the mark keeps; no "]]" is within what it keeps
  const shownInside = 'See ![[The Ferry Toll of the Northern Isles]] for it.';
  const name = 'and what the Northern Isles paid for it in coin, year by year';
  const words = `Pay [[The Ferry Tolls of the Sound, ${name}|the fare that nobody at the quay has yet agreed on]] now.`;
  for (const [text, off, len] of [[shownInside, shownInside.indexOf('[[') + 32, 16], [words, words.indexOf('year|'), 13]] as const) {
    assert.deepEqual(locate([text], anchorAt([text], { pIdx: 0, off, len })), { pIdx: 0, off, len }, text);
  }
});
