// Rule: an HTML merge keeps every server block and every offline change that does not
// clash; an offline paragraph that clashes comes back as a suggestion whose anchor finds
// the server's words in the merged file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paragraphTexts } from '../../../src/hoard/html.ts';
import { anchorAt, anchorPoint } from '../../../src/hoard/marks/anchor.ts';
import { blocks, mergeHtml } from '../../../server/merge/html.ts';

const B = (s: string) => Buffer.from(s, 'utf8');
const merge = (b: string, s: string, o: string) => mergeHtml(B(b), B(s), B(o));
const base = '<p>One.</p><p>Two.</p><p>Three.</p><p>Four.</p>';

test('blocks split at top-level paragraphs and headings and join back to the same text', () => {
  const html = '<h2>Title</h2><p>A <i>b</i></p><blockquote><p>q1</p><p>q2</p></blockquote><p>c</p><ul><li>x</li></ul>';
  const parts = blocks(html);
  assert.deepEqual(parts, ['<h2>Title</h2>', '<p>A <i>b</i></p>', '<blockquote><p>q1</p><p>q2</p></blockquote>', '<p>c</p><ul><li>x</li></ul>']);
  assert.equal(parts.join(''), html);
  assert.equal(blocks('<p>a</p>\n<p>b</p>\n').join(''), '<p>a</p>\n<p>b</p>\n');
});

test('edits to different paragraphs, adjacent ones included, both land with no suggestion', () => {
  const r = merge(base, '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four.</p>', '<p>One.</p><p>Two.</p><p>Three, offline.</p><p>Four.</p>');
  assert.equal(r.bytes.toString(), '<p>One.</p><p>Two, server.</p><p>Three, offline.</p><p>Four.</p>');
  assert.deepEqual(r.suggestions, []);
  assert.equal(r.unanchored, 0);
});

test('the same paragraph edited on both sides keeps the server words and suggests the offline ones', () => {
  const server = '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four.</p>';
  const r = merge(base, server, '<p>One.</p><p>Two, <b>offline</b>.</p><p>Three.</p><p>Four, offline.</p>');
  const merged = '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four, offline.</p>';
  assert.equal(r.bytes.toString(), merged);
  const paragraphs = paragraphTexts(merged);
  assert.deepEqual(r.suggestions, [{ kind: 'substitution', pIdx: 1, anchor: anchorAt(paragraphs, { pIdx: 1, off: 0, len: 0 }), proposed: 'Two, offline.' }]);
});

test('an offline delete of a paragraph the server edited suggests deleting it', () => {
  const r = merge(base, '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four.</p>', '<p>One.</p><p>Three.</p><p>Four.</p>');
  assert.equal(r.bytes.toString(), '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four.</p>');
  assert.deepEqual(r.suggestions.map((s) => [s.kind, s.pIdx, s.anchor.exact]), [['deletion', 1, 'Two, server.']]);
});

test('an offline edit of a paragraph the server deleted is suggested as an insertion after the paragraph before', () => {
  const r = merge(base, '<p>One.</p><p>Three.</p><p>Four.</p>', '<p>One.</p><p>Two, offline.</p><p>Three.</p><p>Four.</p>');
  const merged = '<p>One.</p><p>Three.</p><p>Four.</p>';
  assert.equal(r.bytes.toString(), merged);
  assert.deepEqual(r.suggestions, [{ kind: 'insertion', pIdx: 0, anchor: anchorPoint(paragraphTexts(merged), { pIdx: 0, off: 4 }), proposed: 'Two, offline.' }]);
});

test('an offline edit that splits a paragraph the server also edited gives one suggestion per offline paragraph', () => {
  const r = merge(base, '<p>One.</p><p>Two, server.</p><p>Three.</p><p>Four.</p>', '<p>One.</p><p>Two a.</p><p>Two b.</p><p>Three.</p><p>Four.</p>');
  assert.deepEqual(r.suggestions.map((s) => [s.kind, s.pIdx, s.anchor.exact, s.proposed]), [
    ['substitution', 1, 'Two, server.', 'Two a.'],
    ['insertion', 1, '', 'Two b.'],
  ]);
});

test('a clash with no paragraph anywhere to hang a suggestion on is counted, not dropped', () => {
  const r = merge('<p>Only.</p>', '', '<p>Only, offline.</p>');
  assert.deepEqual(r.suggestions, []);
  assert.equal(r.unanchored, 1);
});

test('bytes of untouched paragraphs survive whole, and suggestions read the offline words as UTF-8', () => {
  const b = '<p>Café ☕ 😀.</p><p>Two.</p>';
  const r = merge(b, '<p>Café ☕ 😀.</p><p>Two, server.</p>', '<p>Café ☕ 😀.</p><p>Two, naïve 😀.</p>');
  assert.equal(r.bytes.toString('utf8'), '<p>Café ☕ 😀.</p><p>Two, server.</p>');
  assert.equal(r.suggestions[0].proposed, 'Two, naïve 😀.');
  assert.equal(r.suggestions[0].anchor.prefix, 'Café ☕ 😀.\n');
});

test('an offline change to words outside any paragraph that clashes cannot be kept, so it is counted, not dropped', () => {
  const heading = merge('<h2>Title</h2><p>One.</p>', '<h2>Title, server</h2><p>One.</p>', '<h2>Title, offline</h2><p>One.</p>');
  assert.equal(heading.unanchored, 1, 'a heading');
  const list = merge('<p>One.</p><ul><li>x</li></ul>', '<p>One.</p><ul><li>x, server</li></ul>', '<p>One.</p><ul><li>x, offline</li></ul>');
  assert.equal(list.unanchored, 1, 'a list item riding on the paragraph before it');
  const loose = merge('<p>One.</p>tail', '<p>One.</p>tail, server', '<p>One.</p>tail, offline');
  assert.equal(loose.unanchored, 1, 'loose text');
});

test('a clash where the offline side left the words outside paragraphs alone, or matched the server, keeps no extra count', () => {
  const r = merge('<h2>Title</h2><p>One.</p>', '<h2>Title, server</h2><p>One, server.</p>', '<h2>Title</h2><p>One, offline.</p>');
  assert.equal(r.unanchored, 0);
  assert.deepEqual(r.suggestions.map((s) => [s.kind, s.proposed]), [['substitution', 'One, offline.']]);
  const same = merge('<h2>Title</h2><p>One.</p>', '<h2>Title, both</h2><p>One, server.</p>', '<h2>Title, both</h2><p>One, offline.</p>');
  assert.equal(same.unanchored, 0);
});

test('a clashing offline change that is markup only, in a heading or a paragraph, is counted, not dropped', () => {
  const heading = merge('<h2>Title</h2><p>One.</p>', '<h2>Title, server</h2><p>One.</p>', '<h2><b>Title</b></h2><p>One.</p>');
  assert.equal(heading.unanchored, 1, 'bold on a heading');
  const para = merge('<p>One.</p><p>Two.</p>', '<p>One.</p><p>Two, server.</p>', '<p>One.</p><p><i>Two.</i></p>');
  assert.equal(para.unanchored, 1, 'italic on words the server changed: a suggestion would only undo the server');
  assert.deepEqual(para.suggestions, []);
  const both = merge('<p>One.</p><p>Two.</p>', '<p>One.</p><p><b>Two.</b></p>', '<p>One.</p><p><i>Two.</i></p>');
  assert.equal(both.unanchored, 1, 'same words, different markup: no suggestion can carry it');
  assert.deepEqual(both.suggestions, []);
});

// Rule: a suggestion only ever carries what the offline side changed. A paragraph the offline
// side left as the base had it never becomes a suggestion that undoes the server.
test('in a clash, paragraphs the offline side left alone propose nothing, whether the server changed, added or removed them', () => {
  const changed = merge('<p>A.</p><p>B.</p>', '<p>A, server.</p><p>B, server.</p>', '<p>A, offline.</p><p>B.</p>');
  assert.equal(changed.unanchored, 0);
  assert.deepEqual(changed.suggestions.map((s) => [s.kind, s.proposed]), [['substitution', 'A, offline.']]);
  const added = merge('<p>A.</p><p>B.</p>', '<p>A, server.</p><p>New.</p><p>B.</p>', '<p>A, offline.</p><p>B.</p>');
  assert.equal(added.unanchored, 0);
  assert.deepEqual(added.suggestions.map((s) => [s.kind, s.proposed]), [['substitution', 'A, offline.']], 'no suggestion to delete the server\'s new paragraph');
  const removed = merge('<p>A.</p><p>B.</p><p>C.</p>', '<p>A, server.</p><p>C.</p>', '<p>A, offline.</p><p>B.</p><p>C.</p>');
  assert.equal(removed.unanchored, 0);
  assert.deepEqual(removed.suggestions.map((s) => [s.kind, s.proposed]), [['substitution', 'A, offline.']], 'no suggestion to put back what the server removed');
});

test('an offline swap or copy of paragraphs the server changed is proposed, never dropped', () => {
  const swap = merge('<p>A.</p><p>B.</p>', '<p>A, server.</p><p>B, server.</p>', '<p>B.</p><p>A.</p>');
  assert.equal(swap.unanchored, 0);
  assert.ok(swap.suggestions.length > 0, 'the new order is kept as suggestions');
  const copy = merge('<p>A.</p><p>B.</p>', '<p>A, server.</p><p>B, server.</p>', '<p>A.</p><p>A.</p><p>B.</p>');
  assert.equal(copy.unanchored, 0);
  assert.deepEqual(copy.suggestions.map((s) => [s.kind, s.proposed]), [['insertion', 'A.']], 'the copy is proposed');
});
