// Rule: every suggestion of a save is in the sidecar once, whatever was there stays, and a
// sidecar that is not one is never written over.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateHoardMarksV1 } from '../../../src/generated/validators.cjs';
import type { Suggestion } from '../../../server/merge/html.ts';
import { addSuggestions, isMarksPath, marksPathFor } from '../../../server/merge/marks.ts';

const anchor = { exact: '', prefix: 'One.', suffix: '', pIdx: 0, off: 4, commit: null };
const insert = (proposed: string, pIdx = 0): Suggestion => ({ kind: 'insertion', pIdx, anchor: { ...anchor, pIdx }, proposed });
const ctx = { path: 'book-b1/chapters/c1.html', id: 's1', device: 'laptop', head: 'b'.repeat(40), at: '2026-12-24T10:00:00.000Z' };
const ids = (r: { bytes: Buffer } | null) => JSON.parse(r!.bytes.toString()).marks.map((m: { id: string }) => m.id);

test('a chapter, a wiki page and a sources page each name their sidecar, and other files have none', () => {
  const pairs = { 'book-x1/chapters/ch-2.html': '.neo/book-x1/chapters/ch-2.json', 'wiki/places/Harbour.html': '.neo/marks/wiki/places/Harbour.html.json', 'sources/talk.html': '.neo/marks/sources/talk.html.json' };
  for (const [p, marks] of Object.entries(pairs)) { assert.equal(marksPathFor(p), marks); assert.ok(isMarksPath(marks)); }
  for (const p of ['book-x1/notes.html', 'book-x1/chapters/deep/ch.html', 'wiki/page.json']) assert.equal(marksPathFor(p), null);
  for (const p of ['book-x1/book.json', '.neo/wiki.json', '.neo/sync-report.json']) assert.equal(isMarksPath(p), false);
});

test('suggestions become open marks of the author, and the same words proposed twice are two', () => {
  const r = addSuggestions(null, [insert(' * * *'), insert(' * * *'), { kind: 'deletion', pIdx: 0, anchor: { ...anchor, exact: 'One.', prefix: '', off: 0 } }], ctx);
  const data = JSON.parse(r!.bytes.toString());
  assert.ok(validateHoardMarksV1(data));
  assert.equal(new Set(r!.ids).size, 3);
  assert.deepEqual(ids(r), r!.ids);
  assert.deepEqual(data.marks.map((m: any) => [m.kind, m.state, m.created.who, m.anchor.commit, m.proposed]), [['insertion', 'open', 'author', ctx.head, ' * * *'], ['insertion', 'open', 'author', ctx.head, ' * * *'], ['deletion', 'open', 'author', ctx.head, undefined]]);
});

test('the same save adds nothing twice though its paragraphs moved, and another save of the same words adds its own', () => {
  const one = addSuggestions(null, [insert('Two.')], ctx)!;
  assert.equal(addSuggestions(one.bytes, [insert(' Two.', 3)], ctx)!.bytes, one.bytes, 'byte for byte, so nothing is written');
  assert.deepEqual(ids(addSuggestions(one.bytes, [insert('Two.'), insert('Three.')], ctx)).length, 2);
  assert.equal(ids(addSuggestions(one.bytes, [insert('Two.')], { ...ctx, id: 's2' })).length, 2);
});

test('a sidecar that does not read as one, or words too long for a mark, are refused', () => {
  for (const bad of ['{oops', '{"version":1}', '{"version":2,"marks":[]}']) assert.equal(addSuggestions(Buffer.from(bad), [insert('Two.')], ctx), null);
  assert.equal(addSuggestions(null, [insert('x'.repeat(20001))], ctx), null);
});
