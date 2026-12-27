// Rules: every row that cannot be ticked says why, in words with no code in them but a tag's name;
// the line by the buttons says what is missing whenever a book cannot be made, and only then; a
// change is named only when there is one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { outlineOf, startingTicks, viewOf, type View } from '../../src/hoard/book/picks.ts';
import { changesIn, refusalOf, rowTitle, totalOf } from '../../src/hoard/book/says.ts';
import { readPage } from '../../src/hoard/book/page.ts';

const view = (body: string, level: number | null, ticked = true): View => {
  const o = outlineOf(readPage(`<!doctype html>\n<title>Tin Harbour</title>\n<body>\n${body}\n</body>\n`, 'x'), level);
  return viewOf(o, ticked ? startingTicks(o) : new Set());
};

test('a row that cannot be ticked says why, and one that can says nothing', () => {
  const { rows } = view(`<h2>One</h2><p>a</p><h2>Two</h2><table><tr><td>b</td></tr></table><h2>Three</h2><p><img src="a.png"></p>
    <h2>Four</h2><details><p>c</p></details><h2>Five</h2><p>{++d++}</p>`, 2);
  assert.deepEqual(rows.map(refusalOf), ['', 'Has a table', 'Has a picture', 'Has <details>, which a chapter can’t hold', 'Has suggestions you haven’t answered']);
  for (const row of rows) assert.equal(refusalOf(row) === '', row.box !== 'never');
  assert.equal(refusalOf(view('<h2>Act</h2><h3>One</h3><table></table><h2>Next</h2><h3>Two</h3><p>a</p>', 3).rows[0]!), 'No chapter here can go in a book');
});

test('a row with no heading is named by where it stands, and a blank heading is still something to read', () => {
  const titles = (v: View) => v.rows.map(rowTitle);
  assert.deepEqual(titles(view('<p>a</p>', null)), ['The whole page']);
  assert.deepEqual(titles(view('<p>a</p><h2>One</h2><p>b</p>', 2)), ['Words before the first chapter', 'One']);
  assert.deepEqual(titles(view('<h1>T</h1><h1>A</h1><p>a</p><h1>B</h1><h2>One</h2><p>b</p>', 2)), ['A', 'Words with no chapter heading', 'B', 'One']);
  assert.equal(rowTitle({ title: ' ', untitled: 'page' }), 'Untitled');
});

test('the line by the buttons counts what goes in, or says what is missing', () => {
  const body = '<h2>Act</h2><h3>One</h3><p>a b</p><h3>Two</h3><p>c</p><h3>Three</h3>';
  assert.deepEqual(totalOf(view(body, 3), 'T'), { ready: true, lines: ['2 chapters in 1 parts, 3 words.', '1 chapters stay on the page only.'] });
  assert.deepEqual(totalOf(view('<h2>One</h2><p>a b</p>', 2), 'T'), { ready: true, lines: ['1 chapters, 2 words.'] });
  assert.deepEqual(totalOf(view(body, 3), '  '), { ready: false, lines: ['2 chapters in 1 parts, 3 words.', 'Give the book a title to make it.'] });
  assert.deepEqual(totalOf(view(body, 3, false), 'T'), { ready: false, lines: ['Tick at least one chapter to make a book.'] });
  assert.deepEqual(totalOf(view('<table></table>', null), 'T'), { ready: false, lines: ['Nothing on this page can go in a book.'] });
});

test('a change is named only when there is one', () => {
  const none = { headings: 0, callouts: 0, links: 0, lists: 0, footnotes: 0, numbered: false };
  assert.deepEqual(changesIn(none), []);
  for (const [kind, said] of [['headings', /smaller headings/], ['callouts', /callouts/], ['links', /links/], ['lists', /bullet\.$/], ['footnotes', /footnotes/]] as const) {
    const lines = changesIn({ ...none, [kind]: 3 });
    assert.equal(lines.length, 1, kind);
    assert.match(lines[0]!, said);
    assert.match(lines[0]!, /^3 /);
  }
  assert.match(changesIn({ ...none, lists: 1, numbered: true })[0]!, /a bullet or a number/);
});
