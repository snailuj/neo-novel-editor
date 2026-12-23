// Rule: every suggestion of a save is in the sidecar once, whatever was there stays, and a
// sidecar that is not one is never written over. What one act of the writer left on both sides
// under two ids is there once after a merge.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateHoardMarksV1 } from '../../../src/generated/validators.cjs';
import type { Suggestion } from '../../../server/merge/html.ts';
import { mergeJsonText } from '../../../server/merge/json.ts';
import { addSuggestions, isMarksPath, joinRepeats, marksPathFor } from '../../../server/merge/marks.ts';
import type { Mark } from '../../../src/generated/hoard-marks-v1.js';
import { newMark, reply, transition } from '../../../src/hoard/marks/model.ts';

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

// A librarian op made offline runs twice, once on the device and once on the server, and each
// run makes its own ids and times. The device may still send the sidecar as a file.
const T = (n: number) => `2026-12-24T10:00:0${n}.000Z`;
const comment = (id: string, body: string, at = T(0), commit: string | null = null): Mark =>
  newMark({ id, kind: 'comment', anchor: { ...anchor, exact: 'One.', prefix: '', off: 0, commit }, body, who: 'author', at });
const said = (m: Mark, id: string, body: string, at = T(1)) => reply(m, { id, who: 'author', at, body });
const sidecar = (...marks: Mark[]) => JSON.stringify({ version: 1, marks });
const merged = (base: string, server: string, offline: string): Mark[] | null => {
  const r = mergeJsonText(base, server, offline, { prepare: joinRepeats });
  if (r !== null) assert.ok(validateHoardMarksV1(JSON.parse(r.text)), r.text);
  return r && JSON.parse(r.text).marks;
};
const told = (marks: Mark[] | null) => marks?.map((m) => [m.id, m.state, ...m.thread.map((e) => e.body)]);
const NONE = sidecar();

test('a comment made here and again on the server is one comment, under the server\'s id', () => {
  const [here, there] = [comment('m-local1', 'Why?'), comment('m-k111', 'Why?', T(5), 'c'.repeat(40))];
  const other = comment('m-other', 'Else?');
  assert.deepEqual(merged(NONE, sidecar(there), sidecar(here, other)), [there, other]);
  assert.deepEqual(merged(sidecar(other), sidecar(other, there), sidecar(other, here)), [other, there]);
});

test('what either side did to that comment since is kept, once', () => {
  const [here, there] = [comment('m-local1', 'Why?'), comment('m-k111', 'Why?', T(5))];
  assert.deepEqual(told(merged(NONE, sidecar(there), sidecar(said(here, 'e-here', 'Because.')))), [['m-k111', 'open', 'Why?', 'Because.']]);
  assert.deepEqual(told(merged(NONE, sidecar(said(there, 'e-there', 'Because.', T(6))), sidecar(said(here, 'e-here', 'Because.')))), [['m-k111', 'open', 'Why?', 'Because.']]);
  assert.deepEqual(told(merged(NONE, sidecar(said(there, 'e-there', 'No.')), sidecar(said(here, 'e-here', 'Yes.')))), [['m-k111', 'open', 'Why?', 'No.', 'Yes.']]);
  assert.deepEqual(told(merged(NONE, sidecar(there), sidecar(transition(here, 'resolved', 'author', T(2))))), [['m-k111', 'resolved', 'Why?']]);
});

test('a reply or a change of state that ran in both places counts once', () => {
  const m = comment('m-one1', 'Why?');
  const [s, o] = [[T(6), 'e-there'], [T(1), 'e-here']].map(([at, id]) => transition(said(m, id, 'Because.', at), 'resolved', 'author', at));
  assert.deepEqual(merged(sidecar(m), sidecar(s), sidecar(o)), [s]);
  assert.deepEqual(told(merged(sidecar(m), sidecar(s), sidecar(said(o, 'e-more', 'Because.')))), [['m-one1', 'resolved', 'Why?', 'Because.', 'Because.']], 'said twice here, once there');
  const once = said(m, 'e-first', 'Because.');
  assert.deepEqual(told(merged(sidecar(once), sidecar(said(once, 'e-there', 'Oh.')), sidecar(said(once, 'e-here', 'Because.')))), [['m-one1', 'open', 'Why?', 'Because.', 'Oh.', 'Because.']], 'the same words as an old reply are a new one');
});

test('comments that are not the same one both stay', () => {
  const here = comment('m-local1', 'Why?');
  const others = [comment('m-k111', 'Who?'), { ...comment('m-k111', 'Why?'), anchor: { ...here.anchor, pIdx: 3 } }, { ...comment('m-k111', 'Why?'), created: { who: 'librarian' as const, at: T(0) } }];
  for (const there of others) assert.equal(merged(NONE, sidecar(there), sidecar(here))!.length, 2);
  assert.equal(merged(NONE, sidecar(comment('m-k111', 'Why?')), sidecar(here, comment('m-local2', 'Why?')))!.length, 2, 'one there answers for one here');
  const old = comment('m-old1', 'Why?');
  assert.equal(merged(sidecar(old), sidecar(old), sidecar(old, here))!.length, 2, 'the same words said again later are a new comment');
});

test('a file that is not a marks sidecar merges as any JSON does', () => {
  const bad = [{ version: 1 }, { version: 1, a: 1 }, { version: 1, b: 2 }].map((v) => JSON.stringify(v));
  assert.equal(mergeJsonText(bad[0], bad[1], bad[2], { prepare: joinRepeats })!.text, '{"version":1,"a":1,"b":2}');
});
