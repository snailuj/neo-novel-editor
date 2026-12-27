// Rule: every entry handed to the sync report is in it once, the newest are never the ones
// that go, and a report that cannot be read never stops a merge.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendReport, REPORT_CAP, type ReportEntry } from '../../../server/merge/report.ts';

const entry = (id: string): ReportEntry => ({ at: '2026-12-22T10:00:00.000Z', path: 'book-x1/book.json', device: 'laptop', id, kept: [{ kind: 'value', key: ['chapterOrder'], server: ['a', 'b'], offline: ['b', 'a'] }] });
const ids = (report: Buffer) => JSON.parse(report.toString()).entries.map((e: ReportEntry) => e.id);

test('an entry goes last, and the same save of the same file is entered once', () => {
  const two = appendReport(appendReport(null, entry('1')), entry('2'));
  assert.deepEqual(JSON.parse(two.toString()), { version: 1, entries: [entry('1'), entry('2')] });
  assert.equal(appendReport(two, { ...entry('1'), at: 'later' }), two);
  assert.deepEqual(ids(appendReport(two, { ...entry('1'), path: 'book-x2/book.json' })), ['1', '2', '1']);
});

test('past the cap the oldest entries go, and the caller is told how many', () => {
  const full = Buffer.from(JSON.stringify({ version: 1, entries: Array.from({ length: REPORT_CAP + 1 }, (_, i) => entry(`${i}`)) }));
  const dropped: number[] = [];
  const next = ids(appendReport(full, entry('new'), { dropped: (n) => dropped.push(n) }));
  assert.deepEqual([next.length, next[0], next.at(-1), dropped], [REPORT_CAP, '2', 'new', [2]]);
});

test('a report that does not read as one starts again, and the caller is told', () => {
  for (const bad of ['{oops', 'null', '{"entries":{}}']) {
    let restarted = 0;
    assert.deepEqual(ids(appendReport(Buffer.from(bad), entry('1'), { restarted: () => { restarted += 1; } })), ['1']);
    assert.equal(restarted, 1, bad);
  }
});
