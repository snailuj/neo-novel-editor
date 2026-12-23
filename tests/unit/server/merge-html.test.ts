// Rule: an HTML merge holds every change of the server, and every offline change stands in the
// page or in a suggestion on it, or the merge is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocks, mergeHtml } from '../../../server/merge/html.ts';

const run = (b: string, s: string, o: string) => mergeHtml(Buffer.from(b), Buffer.from(s), Buffer.from(o));
/** The merged page and each suggestion as [kind, the paragraph it sits on, what it proposes]; null when refused. */
const merge = (b: string, s: string, o: string) => {
  const r = run(b, s, o);
  return r === null ? null : [r.bytes.toString(), ...r.suggestions.map((x) => [x.kind, x.pIdx, ...(x.proposed === undefined ? [] : [x.proposed])])];
};
const page = (...paragraphs: string[]) => paragraphs.map((p) => `<p>${p}</p>`).join('');

test('blocks split at top-level paragraphs and headings and join back to the same text', () => {
  const html = '<h2>Title</h2><p>A <i>b</i></p><blockquote><p>q1</p><p>q2</p></blockquote><p>c</p><ul><li>x</li></ul>';
  const parts = blocks(html);
  assert.deepEqual(parts, ['<h2>Title</h2>', '<p>A <i>b</i></p>', '<blockquote><p>q1</p><p>q2</p></blockquote>', '<p>c</p><ul><li>x</li></ul>']);
  assert.equal(parts.join(''), html);
  assert.equal(blocks('<p>a</p>\n<p>b</p>\n').join(''), '<p>a</p>\n<p>b</p>\n');
});

test('edits with an untouched paragraph between them both land, and other bytes survive whole', () => {
  assert.deepEqual(
    merge('<h2>T</h2><p>Café ☕ 😀.</p>\n<p>Two.</p>', '<h2>T, server</h2><p>Café ☕ 😀.</p>\n<p>Two.</p>', '<h2>T</h2><p>Café ☕ 😀.</p>\n<p>Two, <b>naïve</b> 😀.</p>'),
    ['<h2>T, server</h2><p>Café ☕ 😀.</p>\n<p>Two, <b>naïve</b> 😀.</p>'],
  );
});

const base = page('One.', 'Two.', 'Three.', 'Four.', 'Five.');
const with2 = (x: string, from = base) => from.replace('<p>Two.</p>', x);

test('one paragraph edited on both sides keeps the server words and suggests the offline ones, and other offline edits go in', () => {
  const server = with2('<p>Two, server.</p>');
  assert.deepEqual(merge(base, server, with2('<p>Two, <i>offline</i>.</p>').replace('Five', 'Five, offline')), [server.replace('Five', 'Five, offline'), ['substitution', 1, 'Two, offline.']]);
  const mark = run(base, server, with2('<p>Two, offline.</p>'))!.suggestions[0];
  assert.deepEqual([mark.anchor.exact, mark.anchor.prefix, mark.anchor.off], ['Two, server.', 'One.\n', 0]);
});

test('paragraphs added on both sides at one place are both kept, the offline ones as suggestions in their order', () => {
  assert.deepEqual(merge(base, `${base}<p>Six, server.</p>`, `${base}<p>Six, offline.</p><p>Seven.</p>`), [`${base}<p>Six, server.</p>`, ['insertion', 4, ' Six, offline.'], ['insertion', 4, ' Seven.']]);
  assert.deepEqual(merge(base, `<p>Zero.</p>${base}`, `<p>0</p>${base}`), [`<p>Zero.</p>${base}`, ['insertion', 0, '0 ']], 'at the top of the page');
});

test('an offline edit is suggested on the paragraph the server made of it or moved it to, and after its place where the server deleted it', () => {
  const offline = with2('<p>Two, offline.</p>');
  assert.deepEqual(merge(base, with2('<p>New here.</p><p>Two or so. Two.</p>'), offline)?.slice(1), [['substitution', 2, 'Two, offline.']]);
  assert.deepEqual(merge(base, page('One.', 'Three.', 'Four.', 'Two.', 'Five.'), offline)?.slice(1), [['substitution', 3, 'Two, offline.']]);
  assert.deepEqual(merge(base, with2(''), offline), [with2(''), ['insertion', 0, ' Two, offline.']]);
});

test('an offline delete, split or move in a clash is suggested', () => {
  const server = with2('<p>Two, server.</p>');
  assert.deepEqual(merge(base, server, with2('')), [server, ['deletion', 1]]);
  assert.deepEqual(merge(base, server, with2('<p>Two</p><p>and a half.</p>')), [server, ['substitution', 1, 'Two'], ['insertion', 1, ' and a half.']]);
  assert.deepEqual(merge(base, server, page('One.', 'Three.', 'Four.', 'Two.', 'Five.')), [server, ['deletion', 1], ['insertion', 3, ' Two.']]);
});

test('two offline edits to paragraphs the server joined are two suggestions that can both be taken', () => {
  const server = page('One.', 'Two. Three.', 'Four.', 'Five.');
  assert.deepEqual(merge(base, server, page('One.', 'Two, offline.', 'Three, offline.', 'Four.', 'Five.')), [server, ['substitution', 1, 'Two, offline.'], ['insertion', 1, ' Three, offline.']]);
});

test('a change both sides made alike at one place needs no suggestion', () => {
  const both = with2('<p>Two, both.</p>');
  assert.deepEqual(merge(base, both, both.replace('Five', 'Five, offline')), [both.replace('Five', 'Five, offline')]);
  assert.deepEqual(merge(base, with2(''), with2('').replace('Five', 'Five, offline')), [with2('').replace('Five', 'Five, offline')]);
  const moved = page('One.', 'Three.', 'Four.', 'Two.', 'Five.');
  assert.deepEqual(merge(base, moved, moved), [moved]);
  assert.deepEqual(merge(base, `${base}<p>Six.</p>`, `${base}<p>Six.</p><p>Seven.</p>`), [`${base}<p>Six.</p>`, ['insertion', 4, ' Seven.']], 'typed on after a save that was let go of');
});

test('a clashing change no mark can carry refuses the merge: a heading, a list, an image, or markup alone', () => {
  const page2 = `<h2>Title</h2>${base}<ul><li>x</li></ul>`;
  assert.equal(merge(page2, page2.replace('Title', 'Title, server'), page2.replace('Title', 'Title, offline')), null);
  assert.equal(merge(page2, page2.replace('x', 'x, server'), page2.replace('x', 'x, offline')), null);
  assert.equal(merge(page2, page2.replace('One', 'One, server'), page2.replace('<h2>Title</h2>', '')), null);
  assert.equal(merge(base, with2('<p>Two, server.</p>'), with2('<p><i>Two.</i></p>')), null);
  assert.equal(merge(base, with2('<p>Two, both.</p>'), with2('<p><i>Two, both.</i></p>')), null);
  assert.equal(merge(base, with2('<p>Two, server.</p>'), with2('<p><img src="a.png"></p>')), null);
  assert.equal(merge('<h2>a</h2>', '<h2>b</h2>', '<h2>a</h2><p>Words.</p>'), null, 'no paragraph to sit on');
  assert.equal(merge(page2, page2.replace('One', 'One, server'), page2.replace('Four', 'Four, offline').replace('x', 'y'))?.length, 1, 'clear of the server, all of these go in');
});

test('a clash over an empty line or a line break inside a paragraph keeps the words', () => {
  const server = with2('<p></p>');
  assert.deepEqual(merge(base, server, with2('<p>Two<br>lines.</p>')), [server, ['insertion', 1, 'Two lines.']]);
  assert.deepEqual(merge(base, with2('<p>Two, server.</p>'), with2('<p><br></p>')), [with2('<p>Two, server.</p>'), ['deletion', 1]]);
  assert.deepEqual(merge(base, with2('<p>Two.</p><p>Server.</p>'), with2('<p>Two.</p><p></p>')), [with2('<p>Two.</p><p>Server.</p>')], 'an empty line holds nothing to keep');
});
