// Rule: a filled table says which notes stand in it as its spec has it, `self` by what the hub's own
// property holds, and a table that can hold none says what is missing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { footWords } from '../../src/hoard/wiki/status-cells.ts';

const HOLDS = { project: 'Low Water', setting: ['Harbour town', 'Salt road'] };
const says = (where: Record<string, unknown>, rows: number, held: Record<string, unknown> = HOLDS) => footWords({ where } as never, rows, held, 'en');
const CHANGES = ' A draft status you change here changes in that note.';

test('the rule is in the hub\'s own words, one key or more', () => {
  assert.equal(says({ project: 'Low Water', type: 'writing' }, 5), `Filled in from 5 notes whose project is Low Water and type is writing.${CHANGES}`);
  assert.equal(says({ project: 'self' }, 1), `Filled in from 1 note whose project is Low Water.${CHANGES}`);
  assert.equal(says({ project: 'self', setting: 'self' }, 2), `Filled in from 2 notes whose project is Low Water and setting is Harbour town, Salt road.${CHANGES}`);
});

test('an empty table says what would be in it, or which property of the hub it waits for', () => {
  assert.equal(says({ type: 'writing' }, 0), 'No notes yet. A note shows here when its type is writing.');
  assert.equal(says({ project: 'self', type: 'writing' }, 0, {}), 'No notes yet. This table goes by the project of this note, which is not set.');
  assert.equal(says({}, 3), '');
});
