// Rule: clash suggestions land in the page's own marks sidecar as valid marks, a retried
// merge adds none twice, and a sidecar that does not read as the schema says is never
// written over. The sync report keeps its newest entries and never grows past its cap.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateHoardMarksV1 } from '../../../src/generated/validators.cjs';
import { anchorAt } from '../../../src/hoard/marks/anchor.ts';
import { addSuggestions, appendReport, marksPathFor, REPORT_CAP } from '../../../server/merge/marks.ts';
import type { Suggestion } from '../../../server/merge/html.ts';

const at = new Date('2026-12-04T10:00:00Z');
const paragraphs = ['One.', 'Two, server.'];
const sub: Suggestion = { kind: 'substitution', pIdx: 1, anchor: anchorAt(paragraphs, { pIdx: 1, off: 0, len: 0 }), proposed: 'Two, offline.' };
const del: Suggestion = { kind: 'deletion', pIdx: 0, anchor: anchorAt(paragraphs, { pIdx: 0, off: 0, len: 0 }) };
const ctx = { offlineVersion: 'a'.repeat(40), head: 'b'.repeat(40), at, device: 'laptop' };

test('a chapter, a wiki page and a sources page each name their sidecar; other files have none', () => {
  assert.equal(marksPathFor('book-x1/chapters/ch-2.html'), '.neo/book-x1/chapters/ch-2.json');
  assert.equal(marksPathFor('wiki/places/Harbour.html'), '.neo/marks/wiki/places/Harbour.html.json');
  assert.equal(marksPathFor('sources/talk.html'), '.neo/marks/sources/talk.html.json');
  assert.equal(marksPathFor('book-x1/notes.html'), null);
  assert.equal(marksPathFor('book-x1/chapters/deep/ch.html'), null);
  assert.equal(marksPathFor('wiki/page.json'), null);
});

test('suggestions become open author marks with the HEAD commit, added after the marks already there', () => {
  const existing = Buffer.from(JSON.stringify({ version: 1, marks: [] }));
  const r = addSuggestions(existing, [sub, del], ctx);
  assert.ok(r);
  const data = JSON.parse(r.bytes.toString());
  assert.ok(validateHoardMarksV1(data), JSON.stringify(validateHoardMarksV1.errors));
  assert.deepEqual(data.marks.map((m: any) => [m.kind, m.state, m.created.who, m.anchor.commit, m.proposed]), [
    ['substitution', 'open', 'author', ctx.head, 'Two, offline.'],
    ['deletion', 'open', 'author', ctx.head, undefined],
  ]);
  assert.match(data.marks[0].thread[0].body, /laptop/);
  assert.deepEqual(r.ids, data.marks.map((m: any) => m.id));
  assert.ok(r.bytes.toString().endsWith('}\n'));
});

test('a missing sidecar starts a new one, and a retried merge adds nothing twice', () => {
  const first = addSuggestions(null, [sub], ctx);
  assert.ok(first);
  const again = addSuggestions(first.bytes, [sub], { ...ctx, at: new Date('2026-12-04T11:00:00Z') });
  assert.ok(again);
  assert.equal(JSON.parse(again.bytes.toString()).marks.length, 1);
  assert.deepEqual(again.ids, first.ids);
  assert.equal(again.bytes.toString(), first.bytes.toString());
});

test('a sidecar that does not read as the schema says is refused', () => {
  assert.equal(addSuggestions(Buffer.from('{"version":1,"marks":[{"id":"bad"}]}'), [sub], ctx), null);
  assert.equal(addSuggestions(Buffer.from('not json'), [sub], ctx), null);
});

test('the sync report adds an entry at the end and keeps only the newest entries', () => {
  const one = appendReport(null, { at: at.toISOString(), path: 'book-x1/book.json', device: 'laptop', kept: [{ kind: 'value', key: ['title'], server: 'A', offline: 'B' }] });
  assert.deepEqual(JSON.parse(one.toString()), { version: 1, entries: [{ at: at.toISOString(), path: 'book-x1/book.json', device: 'laptop', kept: [{ kind: 'value', key: ['title'], server: 'A', offline: 'B' }] }] });
  let report: Buffer | null = one;
  for (let i = 0; i < REPORT_CAP + 5; i += 1) report = appendReport(report, { at: at.toISOString(), path: `p${i}.json`, device: null, kept: [] });
  const entries = JSON.parse(report!.toString()).entries;
  assert.equal(entries.length, REPORT_CAP);
  assert.equal(entries[entries.length - 1].path, `p${REPORT_CAP + 4}.json`);
});

test('a sync report that does not parse starts again rather than stopping merges', () => {
  let restarted = 0;
  const r = appendReport(Buffer.from('{oops'), { at: at.toISOString(), path: 'a.json', device: null, kept: [] }, { restarted: () => { restarted += 1; } });
  assert.equal(restarted, 1);
  assert.equal(JSON.parse(r.toString()).entries.length, 1);
});

test('an entry that repeats one in the report, path and kept alike, leaves the report as it was', () => {
  const entry = { at: at.toISOString(), path: 'a.json', device: null, kept: [{ kind: 'value' as const, key: ['t'], server: 1, offline: 2 }] };
  const one = appendReport(null, entry);
  assert.equal(appendReport(one, { ...entry, at: '2026-12-05T00:00:00.000Z' }), one);
  assert.equal(JSON.parse(appendReport(one, { ...entry, path: 'b.json' }).toString()).entries.length, 2);
});

test('two identical offline inserts at one point each get a mark, and a retry still adds neither again', () => {
  const ins: Suggestion = { kind: 'insertion', pIdx: 0, anchor: { exact: '', prefix: 'One.', suffix: '\nTwo, server.', pIdx: 0, off: 4, commit: null }, proposed: '* * *' };
  const first = addSuggestions(null, [ins, ins], ctx);
  assert.ok(first);
  assert.equal(JSON.parse(first.bytes.toString()).marks.length, 2);
  assert.notEqual(first.ids[0], first.ids[1]);
  const again = addSuggestions(first.bytes, [ins, ins], ctx);
  assert.equal(again?.bytes.toString(), first.bytes.toString());
});

test('entries pushed past the report cap are counted to the caller, never dropped unsaid', () => {
  let report: Buffer | null = null;
  const dropped: number[] = [];
  for (let i = 0; i < REPORT_CAP + 2; i += 1) report = appendReport(report, { at: at.toISOString(), path: `p${i}.json`, device: null, kept: [] }, { dropped: (n) => dropped.push(n) });
  assert.deepEqual(dropped, [1, 1]);
});
