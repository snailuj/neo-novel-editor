// Rule: a table shows exactly the notes its `where` names, in one order whatever order they
// came in; a `self` the hub lacks shows nothing rather than everything.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PyDate } from '../../../src/librarian/py.ts';
import { HOARD_LAYOUT } from '../../../src/librarian/scheme.ts';
import { candidatesOf, select } from '../../../src/librarian/tables/query.ts';

const fm = (props: string) => `---\n${props}\n---\n`;
const LADDER = ['pantsing', 'downdraft', 'updraft'];
const NOTES = [
  ['lore/Weir.md', fm('project: tide\ndraft_status: updraft\ntags: [salt, silt]')],
  ['writing/Ebb.html', fm('project: tide/neap\ndraft_status: pantsing\ntype: writing')],
  ['writing/Neap.html', fm('project: [kelp, tide]\ndraft_status: drying\ntype: writing')],
  ['sources/Buoy.html', fm('project: tideway\ntype: source')],
  ['projects/Flood.html', fm('project: tide\ndraft_status: ashore\nsetting: 2026')],
  ['writing/Slack.html', fm('project: tide\nmodified: 2026-03-09')],
] as const;
const rows = (where: Record<string, unknown>, more: { sort?: string; columns?: string[] } = {}, host: Record<string, unknown> = { project: 'tide' }, notes: readonly (readonly [string, string])[] = NOTES) =>
  select(candidatesOf(notes, HOARD_LAYOUT), { where, columns: ['page', 'draft_status'], ...more }, host, LADDER);
const names = (got: ReturnType<typeof rows>) => got.rows.map(([rel]) => rel.replace(/^\w+\/|\.\w+$/g, ''));

test('`self` is the hub\'s own value, project and setting match below it, other keys exactly', () => {
  assert.deepEqual(names(rows({ project: 'self' })), ['Ebb', 'Flood', 'Neap', 'Slack', 'Weir']);
  assert.deepEqual(names(rows({ project: 'tide/neap' })), ['Ebb']);
  assert.deepEqual(names(rows({ project: 'self' }, {}, { project: ['kelp', 'x'] })), ['Neap']);
  assert.deepEqual(names(rows({ tags: 'silt' })), ['Weir']);
  assert.deepEqual(names(rows({ type: 'writ' })), []);
  assert.deepEqual(names(rows({ project: 'self', type: 'writing' })), ['Ebb', 'Neap']);
  assert.deepEqual(names(rows({ modified: new PyDate('2026-03-09') })), ['Slack']);
  assert.deepEqual(names(rows({ setting: 2026 })), ['Flood']);
});

test('a `self` the hub lacks shows nothing and is said', () => {
  const got = rows({ project: 'self' }, {}, { type: 'project' });
  assert.deepEqual(got.rows, []);
  assert.equal(got.findings.length, 1);
  assert.match(got.findings[0]!, /host page carries no `project`/);
  assert.deepEqual(rows({ type: 'writing' }, {}, {}).findings, []);
});

test('rows are ordered by the sort column, gaps last, the draft ladder by its rungs', () => {
  const where = { project: 'self' };
  // by rung, then what has no rung by its words
  assert.deepEqual(names(rows(where, { sort: 'draft_status' })), ['Ebb', 'Weir', 'Slack', 'Flood', 'Neap']);
  assert.deepEqual(names(rows(where, { sort: 'setting' })), ['Flood', 'Weir', 'Ebb', 'Neap', 'Slack']);
  assert.deepEqual(names(rows(where, { sort: 'draft_status' }, undefined, [...NOTES].reverse())), ['Ebb', 'Weir', 'Slack', 'Flood', 'Neap']);
  assert.deepEqual(names(rows(where, { columns: ['setting', 'page'] })), ['Flood', 'Weir', 'Ebb', 'Neap', 'Slack']);
});

test('set-aside, captured and as-is folders give no rows, and unreadable properties are skipped', () => {
  const where = { project: 'self' };
  const hidden = ['_deprecated/a.md', 'inbox/a.html', '_meta/a.md', '_sync/a.md', 'Daily/a.md', '_tasks/a.md', '.a.md']
    .map((rel) => [rel, fm('project: tide')] as const);
  assert.deepEqual(names(rows(where, {}, undefined, [...hidden, ['garden/Kept.md', fm('project: tide')], ['lore/Bad.md', fm('project: [')]])), ['Kept']);
});
