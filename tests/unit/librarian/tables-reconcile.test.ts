// Rule: a cell is written back only when the writer alone changed it since the last run; what
// cannot be told, written or lined up is refused and said, never guessed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PyDate } from '../../../src/librarian/py.ts';
import { type Grid, type SourceEdit, mergeEdits, reconcileRegion } from '../../../src/librarian/tables/reconcile.ts';
import type { Spec } from '../../../src/librarian/tables/spec.ts';

const HOST = { project: 'tide' };
const WEIR = 'writing/Weir.html';
const SPEC = { where: { project: 'self' }, columns: ['page', 'draft_status'] };

const grid = (columns: string[], ...rows: [page: string | null, ...cells: string[]][]): Grid =>
  ({ columns, rows: rows.map(([page, ...cells]) => ({ page, typed: cells[0]!, cells })) });

interface Given {
  key?: string;
  /** What the note holds. */
  held?: unknown;
  /** The cell now, what the vault renders, and what the last run wrote. */
  now: string;
  vault: string;
  last?: string | null;
  overlay?: string;
}

/** One row of one table: what a run makes of its one cell. */
function run({ key = 'draft_status', held, now, vault, last = vault, overlay }: Given) {
  const columns = ['page', key];
  const fm = { project: 'tide', ...(held === undefined ? {} : { [key]: held }) };
  return reconcileRegion({
    current: grid(columns, [WEIR, 'Weir', now]), generated: [{ relpath: WEIR, fm, cells: ['Weir', vault] }],
    spec: { ...SPEC, columns }, origin: 'projects/Tide.html:3', hostFm: HOST,
    base: last === null ? null : grid(columns, [WEIR, 'Weir', last]),
    baseVault: new Map(overlay === undefined ? [] : [[`${WEIR}\0${key}`, overlay]]), unattributed: new Map(),
  });
}
const only = (given: Given): SourceEdit => {
  const { edits } = run(given);
  assert.equal(edits.length, 1);
  return edits[0]!;
};

test('the writer\'s change is staged, the vault\'s own move and an untouched cell are not', () => {
  assert.deepEqual(only({ held: 'updraft', now: 'revising', vault: 'updraft' }),
    { relpath: WEIR, key: 'draft_status', value: 'revising', old: 'updraft', origins: ['projects/Tide.html:3'], refused: null });
  assert.deepEqual(run({ held: 'revised', now: 'updraft', vault: 'revised', last: 'updraft' }).edits, []);
  assert.deepEqual(run({ held: 'updraft', now: 'updraft', vault: 'updraft', last: 'slack' }).edits, []);
});

test('both sides moved is a conflict, and with no earlier write nothing is attributed', () => {
  assert.match(only({ held: 'revised', now: 'revising', vault: 'revised', last: 'updraft' }).refused!, /^CONFLICT: the note's `draft_status`/);
  assert.match(only({ held: 'revised', now: 'revising', vault: 'revised', last: null }).refused!, /^UNCLASSIFIABLE: no earlier write/);
});

test('a cell the last run overlaid is judged against the vault value the callout recorded', () => {
  assert.equal(only({ held: 'updraft', now: 'revising', vault: 'updraft', last: 'revising', overlay: 'updraft' }).refused, null);
  assert.match(only({ held: 'revised', now: 'revising', vault: 'revised', last: 'revising', overlay: 'updraft' }).refused!, /^CONFLICT/);
});

test('an emptied cell, and a number, date or map in the note, are refused', () => {
  assert.match(only({ held: 'updraft', now: '', vault: 'updraft' }).refused!, /cell was cleared/);
  assert.match(only({ key: 'wg-word-goal', held: 500, now: '600', vault: '500' }).refused!, /is a number/);
  assert.match(only({ key: 'modified', held: new PyDate('2026-03-09'), now: '2026-03-10', vault: '2026-03-09' }).refused!, /is a date/);
  assert.match(only({ key: 'pipeline', held: { state: 'sent' }, now: 'x', vault: "{'state': 'sent'}" }).refused!, /no text or list form/);
});

test('a list is split again where the property holds lists, and not where one value has the comma', () => {
  assert.deepEqual(only({ key: 'tags', held: ['salt'], now: 'salt,  silt', vault: 'salt' }).value, 'salt,  silt'.split(', ').map((s) => s.trim()));
  assert.deepEqual(only({ key: 'tags', now: 'salt', vault: '' }).value, ['salt']);
  assert.equal(only({ key: 'setting', now: 'kelp', vault: '' }).value, 'kelp');
  assert.deepEqual(only({ key: 'setting', now: 'kelp, tide', vault: '' }).value, ['kelp', 'tide']);
  assert.equal(only({ key: 'setting', held: 'kelp', now: 'kelp, tide', vault: 'kelp' }).value, 'kelp, tide');
  assert.match(only({ key: 'tags', held: ['salt, coarse'], now: 'salt', vault: 'salt, coarse' }).refused!, /element with `,` in it/);
});

test('an edit that takes its row out of the table is written and said', () => {
  const got = run({ key: 'project', held: 'tide', now: 'kelp', vault: 'tide' });
  assert.equal(got.edits[0]!.refused, null);
  assert.match(got.findings.join(), /^DEPARTED: `writing\/Weir\.html`/);
  assert.doesNotMatch(run({ held: 'updraft', now: 'revising', vault: 'updraft' }).findings.join(), /DEPARTED/);
});

test('a table whose rows or columns do not line up stages nothing and says why', () => {
  const generated = [{ relpath: WEIR, fm: {}, cells: ['Weir', 'updraft'] }];
  const good: [string, string, string] = [WEIR, 'Weir', 'revising'];
  const reconcile = (current: Grid, spec: Spec = SPEC) => reconcileRegion({ current, generated, spec, origin: 'o', hostFm: HOST, base: null, baseVault: new Map(), unattributed: new Map() });
  for (const [current, why] of [
    [grid(SPEC.columns, good, [null, '[[Gone]]', 'x']), /^UNRESOLVABLE: the row for `\[\[Gone\]\]`/],
    [grid(SPEC.columns, good, good), /two rows in this table resolve to the same page/],
    [grid(SPEC.columns, good, ['lore/Extra.html', 'Extra', 'x']), /row for `\[\[Extra\]\]` was added/],
    [grid(SPEC.columns), /row for `\[\[Weir\]\]` was removed/],
    [grid(['page'], [WEIR, 'Weir']), /different number of columns/],
  ] as const) {
    const got = reconcile(current);
    assert.deepEqual([got.edits, got.renderable], [[], false]);
    assert.match(got.findings.join('\n'), why);
  }
  const bare = reconcile(grid(['draft_status'], [null, 'x']), { where: {}, columns: ['draft_status'] });
  assert.deepEqual([bare.renderable, bare.findings.length], [false, 1]);
  assert.match(bare.findings[0]!, /no `page` column/);
});

const edit = (value: string | string[], origin: string, more: Partial<SourceEdit> = {}): SourceEdit =>
  ({ relpath: WEIR, key: 'draft_status', value, old: 'updraft', origins: [origin], refused: null, ...more });

test('the same edit from two tables is one, and two different values write neither', () => {
  const same = mergeEdits([edit('revising', 'b:2'), edit('revising', 'a:1')]);
  assert.deepEqual(same.edits.map((e) => [e.value, e.origins, e.refused]), [['revising', ['a:1', 'b:2'], null]]);
  assert.deepEqual(same.findings, []);
  const split = mergeEdits([edit('revising', 'b:2'), edit('revised', 'a:1'), edit('x', 'c:3', { key: 'type' })]);
  assert.deepEqual(split.edits.map((e) => [e.key, e.refused === null]), [['draft_status', false], ['draft_status', false], ['type', true]]);
  assert.equal(split.findings.length, 1);
  assert.match(split.findings[0]!, /^a:1: CONFLICT -- .*`revised`, `revising`.*Regions: a:1, b:2\./);
  const refused = mergeEdits([edit('revising', 'a:1'), edit('revised', 'b:2', { refused: 'no' })]);
  assert.deepEqual(refused.findings, []);
});
