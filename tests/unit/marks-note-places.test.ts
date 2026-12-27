// Rule: a place counted in the letters of a note's paragraph and the bytes that hold those
// letters each give the other back, whatever tags and entities stand between them.
import './note-editor/kit.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lettersBefore, noteTexts, spanOf, spotAt } from '../../src/hoard/marks/note-places.ts';

const NOTE = '<!doctype html>\n<title>Tide</title>\n<body>\n<h1>Tide</h1>\n'
  + '<p>The <a href="Wall.html" title="a > b">old <em>wall</em></a> &amp; the tide.</p>\n'
  + '<table>\n<tr><td>Noon</td><td>Du<b>sk</b></td></tr>\n</table>\n<p></p>\n<p>One\r\ntwo</p>\n</body>\n';

const at = (words: string, from = 0) => NOTE.indexOf(words, from);

test('a note\'s paragraphs are read in order, the cells of a table each as one', () => {
  assert.deepEqual(noteTexts(NOTE), ['Tide', 'The old wall & the tide.', 'Noon', 'Dusk', 'One\ntwo']);
});

for (const [name, spot, bytes] of [
  ['words with no tag in them', { pIdx: 1, off: 19, len: 4 }, 'tide'],
  ['words a tag opens in', { pIdx: 1, off: 4, len: 8 }, 'old <em>wall'],
  ['an entity, whole', { pIdx: 1, off: 13, len: 1 }, '&amp;'],
  ['words in the second cell of a row', { pIdx: 3, off: 1, len: 3 }, 'u<b>sk'],
  ['a line end of two bytes, one letter', { pIdx: 4, off: 2, len: 3 }, 'e\r\nt'],
] as const) {
  test(`${name}: the bytes from the letters, and the letters from the bytes`, () => {
    const span = spanOf(NOTE, spot)!;
    assert.equal(NOTE.slice(span.from, span.to), bytes);
    assert.deepEqual(spotAt(NOTE, span.from, span.to), spot);
  });
}

test('a < that opens no tag is a letter, as a page reads it, and what follows it is placed by it', () => {
  const inner = 'If 5 < 6 and <b>bold</b> then <3 &lt; words > here.';
  const html = `<!doctype html>\n<body>\n<p>${inner}</p>\n</body>\n`;
  const text = 'If 5 < 6 and bold then <3 < words > here.';
  assert.deepEqual(noteTexts(html), [text]);
  for (const words of ['5 < 6', 'bold', 'then <3', 'words', 'here.']) {
    const spot = { pIdx: 0, off: text.indexOf(words), len: words.length };
    const span = spanOf(html, spot)!;
    assert.equal(html.slice(span.from, span.to), words);
    assert.deepEqual(spotAt(html, span.from, span.to), spot);
  }
});

test('a place between two letters is one place, and words of two paragraphs are none', () => {
  const caret = at(' the tide.');
  assert.deepEqual(spotAt(NOTE, caret, caret), { pIdx: 1, off: 14, len: 0 });
  assert.deepEqual(spanOf(NOTE, { pIdx: 1, off: 14, len: 0 }), { from: caret, to: caret });
  assert.equal(spotAt(NOTE, at('tide.'), at('Noon') + 4), 'several');
  assert.equal(spanOf(NOTE, { pIdx: 9, off: 0, len: 1 }), null);
  assert.equal(spanOf(NOTE, { pIdx: 2, off: 2, len: 9 }), null);
  assert.equal(spotAt('<!doctype html><body></body>', 15, 15), 'none');
});

test('the letters before a byte of a cell are those drawn, so a link typed in it counts by its words alone', () => {
  const cell = 'At [[Old Quay|the <em>quay</em>]] and [[Tide]] &amp; on';
  const drawn = 'At the quay and Tide & on';
  for (const word of ['At', 'the', 'quay', 'and', 'on']) assert.equal(lettersBefore(cell, cell.lastIndexOf(word), true), drawn.lastIndexOf(word), word);
  // in the midst of its brackets, and where the brackets are drawn
  assert.equal(lettersBefore(cell, cell.indexOf('Old Quay') + 3, true), 3);
  assert.equal(lettersBefore(cell, cell.indexOf('on'), false), 'At [[Old Quay|the quay]] and [[Tide]] & '.length);
});
