// Rule: an HTML merge holds every change of both sides, byte for byte, or is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocks, mergeHtml } from '../../../server/merge/html.ts';

const merge = (b: string, s: string, o: string) => mergeHtml(Buffer.from(b), Buffer.from(s), Buffer.from(o))?.toString() ?? null;

test('blocks split at top-level paragraphs and headings and join back to the same text', () => {
  const html = '<h2>Title</h2><p>A <i>b</i></p><blockquote><p>q1</p><p>q2</p></blockquote><p>c</p><ul><li>x</li></ul>';
  const parts = blocks(html);
  assert.deepEqual(parts, ['<h2>Title</h2>', '<p>A <i>b</i></p>', '<blockquote><p>q1</p><p>q2</p></blockquote>', '<p>c</p><ul><li>x</li></ul>']);
  assert.equal(parts.join(''), html);
  assert.equal(blocks('<p>a</p>\n<p>b</p>\n').join(''), '<p>a</p>\n<p>b</p>\n');
});

test('edits with an untouched paragraph between them both land, and other bytes survive whole', () => {
  assert.equal(
    merge('<h2>T</h2><p>Café ☕ 😀.</p>\n<p>Two.</p>', '<h2>T, server</h2><p>Café ☕ 😀.</p>\n<p>Two.</p>', '<h2>T</h2><p>Café ☕ 😀.</p>\n<p>Two, <b>naïve</b> 😀.</p>'),
    '<h2>T, server</h2><p>Café ☕ 😀.</p>\n<p>Two, <b>naïve</b> 😀.</p>',
  );
});

test('edits to one block, to neighbours, or at one point are refused, whatever kind of block it is', () => {
  const base = '<p>One.</p><p>Two.</p><p>Three.</p><ul><li>x</li></ul>';
  assert.equal(merge(base, base.replace('Two', 'Two, server'), base.replace('Two', 'Two, offline')), null);
  assert.equal(merge(base, base.replace('Two', 'Two, server'), base.replace('<p>Two.</p>', '<p><i>Two.</i></p>')), null);
  assert.equal(merge(base, base.replace('Two', 'Two, server'), base.replace('One', 'One, offline')), null);
  assert.equal(merge(base, base.replace('x', 'x, server'), base.replace('x', 'x, offline')), null);
});

test('a changed paragraph whose words stand elsewhere is refused, whatever its markup or spacing', () => {
  const base = '<p>One.</p><p>* * *</p><p>Two.</p><p>Three.</p><p>Four.</p>';
  const server = base.replace('One', 'One, server');
  assert.equal(merge(base, server, base.replace('<p>Four.</p>', '<p class="scene-break">* *  *</p><p>Four.</p>')), null, 'a second scene break');
  assert.equal(merge(base, server.replace('One, server', 'Rain'), base.replace('<p>Four.</p>', '<p>Four.</p><p><i>Rain.</i></p>')), null, 'both sides wrote the same words');
  assert.equal(merge(base, server, `${base}<p></p>`), `${server}<p></p>`, 'one empty line');
  assert.equal(merge(`${base}<p></p>`, `${server}<p></p>`, `${base.replace('<p>Four.</p>', '<p></p><p>Four.</p>')}<p></p>`), null, 'a second empty line');
});
