// Rules for the window's picks (src/hoard/book/picks.ts), on made-up pages:
// - a part's box says what its chapters are: all on, all off, or some of each; a row a book cannot
//   hold is counted in neither;
// - what goes in the book is the ticked chapters and the parts they are in, and nothing refused,
//   so the converter takes every set of picks the window can reach;
// - the total and the changes speak of the ticked rows alone, and the total is the book's own count;
// - a page read again keeps the ticks of the chapters it still has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missingWords } from '../../src/hoard/book/check.ts';
import { draftBook } from '../../src/hoard/book/draft.ts';
import { carried, outlineOf, startingTicks, toggled, viewOf, type Outline } from '../../src/hoard/book/picks.ts';
import { readPage } from '../../src/hoard/book/page.ts';

const at = (body: string, level: number | null): Outline => outlineOf(readPage(`<!doctype html>\n<title>Tin Harbour</title>\n<body>\n${body}\n</body>\n`, 'file name'), level);
const words = (n: number) => `<p>${'tide '.repeat(n)}</p>`;
const TABLE = '<table><tr><td>a</td></tr></table>';

const ACTS = at(`<h2>Act one</h2><h3>Salt</h3>${words(3)}<h3>Rope</h3>${words(5)}
  <h2>Act two</h2>${words(2)}<h3>Tar</h3>${TABLE}<h3>Wax</h3>${words(7)}<h2>Notes</h2><h3>Blank</h3>`, 3);
const id = (o: Outline, title: string | null) => {
  const found = o.rows.find((r) => r.title === title);
  assert.ok(found, `no row ${title}`);
  return found.id;
};
const boxes = (o: Outline, ticks: ReadonlySet<string>) => Object.fromEntries(viewOf(o, ticks).rows.map((r) => [r.title ?? '-', r.box]));

test('the ticks a page starts with are its chapters that have words and can go in a book', () => {
  const ticks = startingTicks(ACTS);
  assert.deepEqual(boxes(ACTS, ticks), { 'Act one': 'on', Salt: 'on', Rope: 'on', 'Act two': 'on', '-': 'on', Tar: 'never', Wax: 'on', Notes: 'off', Blank: 'off' });
});

test("a part's box is on, off or mixed as the chapters below it are, and a refused one counts in neither", () => {
  let ticks = toggled(ACTS, startingTicks(ACTS), id(ACTS, 'Salt'));
  assert.equal(boxes(ACTS, ticks)['Act one'], 'mixed');
  ticks = toggled(ACTS, ticks, id(ACTS, 'Rope'));
  assert.equal(boxes(ACTS, ticks)['Act one'], 'off');
  assert.equal(boxes(ACTS, ticks)['Act two'], 'on', 'its table chapter is not one that is off');
});

test('pressing a part turns all below it on, or all off when all are on; pressed twice from on it is on again', () => {
  const all = startingTicks(ACTS);
  const none = toggled(ACTS, all, id(ACTS, 'Act one'));
  assert.deepEqual([boxes(ACTS, none).Salt, boxes(ACTS, none).Rope, boxes(ACTS, none).Wax], ['off', 'off', 'on']);
  assert.deepEqual(toggled(ACTS, none, id(ACTS, 'Act one')), all);
  const mixed = toggled(ACTS, all, id(ACTS, 'Salt'));
  assert.deepEqual(toggled(ACTS, mixed, id(ACTS, 'Act one')), all, 'a mixed part is filled first');
});

test('a chapter flips and flips back, and a refused row does nothing', () => {
  const all = startingTicks(ACTS);
  assert.deepEqual(toggled(ACTS, toggled(ACTS, all, id(ACTS, 'Wax')), id(ACTS, 'Wax')), all);
  assert.deepEqual(toggled(ACTS, all, id(ACTS, 'Tar')), all);
  assert.deepEqual(toggled(ACTS, all, 'no such row'), all);
});

test('a part none of whose chapters are ticked is not in the book, and ticking a chapter puts its parts in', () => {
  const nested = at(`<h1>Tin Harbour</h1><h1>Book one</h1><h2>Act one</h2><h3>Salt</h3>${words(3)}<h1>Book two</h1><h2>Act two</h2><h3>Wax</h3>${words(7)}`, 3);
  const picked = (ticks: ReadonlySet<string>) => nested.rows.filter((r) => viewOf(nested, ticks).picked.has(r.id)).map((r) => r.title);
  const some = toggled(nested, startingTicks(nested), id(nested, 'Salt'));
  assert.deepEqual(picked(some), ['Book two', 'Act two', 'Wax']);
  assert.deepEqual(picked(toggled(nested, some, id(nested, 'Salt'))), ['Book one', 'Act one', 'Salt', 'Book two', 'Act two', 'Wax']);
  assert.deepEqual(picked(new Set()), []);
  assert.deepEqual(viewOf(nested, some).rows.map((r) => r.depth), [0, 1, 2, 0, 1, 2]);
});

test('a refused part stays out of the book and its chapters can still go in', () => {
  const o = at(`<h2>Act <img src="a.png"></h2><h3>Salt</h3>${words(3)}<h3>Rope</h3>${words(5)}`, 3);
  const ticks = startingTicks(o);
  const view = viewOf(o, ticks);
  assert.equal(view.rows[0]!.box, 'never');
  assert.equal(view.picked.size, 2);
  assert.deepEqual(toggled(o, ticks, o.rows[0]!.id), ticks);
});

test('the total counts the ticked rows alone, in the words the book itself will count', () => {
  const ticks = toggled(ACTS, startingTicks(ACTS), id(ACTS, 'Salt'));
  assert.deepEqual(viewOf(ACTS, ticks).totals, { chapters: 3, parts: 2, words: 5 + 2 + 7, left: 3 });
  assert.deepEqual(viewOf(ACTS, new Set()).totals, { chapters: 0, parts: 0, words: 0, left: 6 });
  assert.deepEqual(viewOf(ACTS, ticks).rows.filter((r) => r.kind === 'part').map((r) => r.words), [8, 2 + 1 + 7, 0], 'a part shows what is below it, ticked, refused or not');
});

test("a footnote's words are counted where the picks put them, once", () => {
  const o = at(`<h3>Salt</h3><p>one two<sup><a href="#fn1">1</a></sup></p><h3>Wax</h3><p>three</p><h3>Notes</h3><p id="fn1">1. four five six</p>`, 3);
  const all = startingTicks(o);
  for (const title of [null, 'Salt', 'Wax', 'Notes']) {
    const ticks = title === null ? all : toggled(o, all, id(o, title));
    const { picked, totals } = viewOf(o, ticks);
    assert.equal(totals.words, draftBook(o.page, 3, picked, { madeFrom: 'writing/x.html' }).meta.wordCount, `without ${title}`);
  }
  const notesOf = (ticks: ReadonlySet<string>) => viewOf(o, ticks).rows.find((r) => r.title === 'Notes')!.words;
  assert.deepEqual([notesOf(all), notesOf(toggled(o, all, id(o, 'Salt')))], [0, 4], 'back in their own place once nothing picked refers to them');
});

test('the changes are those of the ticked rows alone', () => {
  const o = at(`<h3>Salt</h3><h4>Dawn</h4><p><a href="a.html">quay</a></p><ul><li>one</li></ul>
    <blockquote data-callout="note"><p class="callout-title">Aside</p><p>b</p></blockquote>
    <h3>Rope</h3><p><a href="b.html">quay</a> <a href="c.html">sea</a></p><ol><li>one</li></ol>`, 3);
  const all = startingTicks(o);
  assert.deepEqual(viewOf(o, all).changes, { headings: 1, callouts: 1, links: 3, lists: 2, footnotes: 0, numbered: true });
  assert.deepEqual(viewOf(o, toggled(o, all, id(o, 'Rope'))).changes, { headings: 1, callouts: 1, links: 1, lists: 1, footnotes: 0, numbered: false });
  assert.deepEqual(viewOf(o, new Set()).changes, { headings: 0, callouts: 0, links: 0, lists: 0, footnotes: 0, numbered: false });
});

test('a row with no heading is named for where it stands', () => {
  const names = (o: Outline) => viewOf(o, new Set()).rows.filter((r) => r.title === null).map((r) => r.untitled);
  assert.deepEqual(names(ACTS), ['before'], 'chapters follow it in its part');
  assert.deepEqual(names(at(`<h2>Act</h2>${words(2)}<h2>Act two</h2><h3>Salt</h3>${words(2)}`, 3)), ['alone']);
  assert.deepEqual(names(at(words(4), null)), ['page']);
});

test('every set of picks the window can reach makes a book that has lost no word', () => {
  // every way to press three rows, one after another, repeats included
  let reached = 0;
  const presses = ACTS.rows.flatMap((a) => ACTS.rows.flatMap((b) => ACTS.rows.map((c) => [a, b, c])));
  for (const three of presses) {
    const ticks = three.reduce((now, r) => toggled(ACTS, now, r.id), startingTicks(ACTS));
    const { picked, totals } = viewOf(ACTS, ticks);
    if (!totals.chapters) continue;
    const draft = draftBook(ACTS.page, 3, picked, { madeFrom: 'writing/Tin Harbour.html' });
    assert.equal(missingWords(ACTS.page, 3, picked, draft), null);
    assert.equal(draft.meta.wordCount, totals.words);
    assert.equal(Object.values(draft.meta.chapterKinds).filter((k) => k === 'part').length, totals.parts);
    reached++;
  }
  assert.ok(reached > 500, String(reached));
});

test('a page read again keeps the ticks of the chapters it still has, and gives a new one its own start', () => {
  const ticks = toggled(ACTS, startingTicks(ACTS), id(ACTS, 'Rope'));
  const after = at(`<h2>Act one</h2><h3>New</h3>${words(4)}<h3>Salt</h3>${words(30)}<h3>Rope</h3>${words(5)}
    <h2>Act two</h2>${words(2)}<h3>Tar</h3>${words(6)}<h3>Wax</h3>${TABLE}`, 3);
  const kept = carried(ACTS, ticks, after);
  assert.deepEqual(boxes(after, kept), { 'Act one': 'mixed', New: 'on', Salt: 'on', Rope: 'off', 'Act two': 'on', '-': 'on', Tar: 'on', Wax: 'never' });
});

test('chapters by one name keep their own ticks, in the order they stand', () => {
  const twice = `<h3>Salt</h3>${words(3)}<h3>Salt</h3>${words(4)}`;
  const before = at(twice, 3);
  const after = at(`<p>first</p>${twice}`, 3);
  for (const [off, boxesThen] of [[0, ['on', 'off', 'on']], [1, ['on', 'on', 'off']]] as const) {
    const ticks = toggled(before, startingTicks(before), before.rows[off]!.id);
    assert.deepEqual(viewOf(after, carried(before, ticks, after)).rows.map((r) => r.box), boxesThen);
  }
});
