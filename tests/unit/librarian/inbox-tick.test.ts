// Rule: a work order carries the markers and at most so many ready notes, longest quiet
// first, each with its facts; what a model cannot act on is listed and is no work; a fact
// that could not be computed is said, never left thinner.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Row } from '../../../src/librarian/inbox/clock.ts';
import { type TickInput, summaryLines, workOrder } from '../../../src/librarian/inbox/tick.ts';
import { captureLogs } from '../../../src/librarian/log.ts';

const row = (path: string, state: string, quiet_hours: number | null = 30, last_commit: string | null = 'then'): Row =>
  ({ path, last_commit, quiet_hours, state, why: `why ${path}` });

const ROWS = [
  row('inbox/b.html', 'ready', 40), row('inbox/a.html', 'ready', 40), row('inbox/c.html', 'ready', 90), row('inbox/d.html', 'ready', 25),
  row('inbox/media-arrived-m.md', 'media-marker', 0.1), row('inbox/k.html', 'held'), row('inbox/e.md', 'empty'), row('inbox/s.html', 'settling'),
];

function input(change: Partial<TickInput> = {}): TickInput {
  return {
    rows: ROWS, head: 'h1', now: new Date('2026-12-04T12:00:00Z'), quietHours: 24, maxInbox: 2, previous: null,
    sha: (p) => `sha ${p}`, facts: (p) => ({ sha256: `sha ${p}`, fresh: true }), ...change,
  };
}

test('markers always go, ready notes are capped longest quiet first, and the rest are counted', () => {
  const order = workOrder(input());
  assert.deepEqual(Object.keys(order), ['schema_version', 'generated_at', 'head', 'inbox', 'has_work', 'fingerprint']);
  assert.deepEqual([order.schema_version, order.generated_at, order.head, order.has_work], [2, '2026-12-04T12:00:00Z', 'h1', true]);
  assert.deepEqual(order.inbox.batch.map((i) => i.path), ['inbox/media-arrived-m.md', 'inbox/c.html', 'inbox/a.html']);
  assert.equal(order.inbox.held_back, 2);
  assert.deepEqual(order.inbox.batch[1], {
    path: 'inbox/c.html', state: 'ready', last_commit: 'then', why: 'why inbox/c.html', facts: { sha256: 'sha inbox/c.html', fresh: true },
  });
  assert.deepEqual(order.inbox.counts, { ready: 4, 'media-marker': 1, held: 1, empty: 1, settling: 1 });
  assert.deepEqual(order.inbox.held.map((h) => [h.path, h.state]), [['inbox/k.html', 'held'], ['inbox/e.md', 'empty']]);
});

test('held, empty and settling notes are no work', () => {
  const order = workOrder(input({ rows: ROWS.slice(5) }));
  assert.deepEqual([order.has_work, order.inbox.batch, order.inbox.held_back], [false, [], 0]);
});

test('the fingerprint is of the work, not of when it was noticed', () => {
  const print = (change: Partial<TickInput>) => workOrder(input(change)).fingerprint;
  assert.equal(print({ now: new Date('2027-01-01T00:00:00Z'), head: 'h2' }), print({}));
  assert.notEqual(print({ rows: [row('inbox/c.html', 'ready', 90, 'later')] }), print({ rows: [row('inbox/c.html', 'ready', 90)] }));
});

test('facts are reused only from an order at this HEAD, for the same bytes', () => {
  const previous = workOrder(input({ facts: (p) => ({ sha256: `sha ${p}`, fresh: false }) }));
  const fresh = (change: Partial<TickInput>) => workOrder(input({ previous, ...change })).inbox.batch.map((i) => (i.facts as { fresh: boolean }).fresh);
  assert.deepEqual(fresh({}), [false, false, false]);
  assert.deepEqual(fresh({ head: 'h2' }), [true, true, true]);
  assert.deepEqual(fresh({ sha: (p) => (p === 'inbox/c.html' ? 'edited' : `sha ${p}`) }), [false, true, false]);
});

test('a fact sheet that cannot be computed is a problem in the order, and the note still goes', () => {
  const { result, records } = captureLogs(() => workOrder(input({
    facts: (p) => {
      if (p === 'inbox/c.html') throw new Error('disk on fire');
      return {};
    },
  })));
  assert.equal(result.inbox.batch[1]!.facts, null);
  assert.deepEqual(result.inbox.problems, ['facts for inbox/c.html not computed: disk on fire']);
  assert.ok(records.some((r) => r.level === 'error'));
});

test('the summary names the counts, the held notes, the problems and where the order is', () => {
  const order = workOrder(input());
  order.inbox.problems.push('something');
  assert.deepEqual(summaryLines(order, '/v/order.json'), [
    'inbox: 1 empty, 1 held, 1 media-marker, 4 ready, 1 settling; batch 3, held back 2',
    'held: inbox/k.html (why inbox/k.html)', 'empty: inbox/e.md (why inbox/e.md)', 'problem: something', 'work order: /v/order.json',
  ]);
  assert.match(summaryLines(workOrder(input({ rows: [] })), 'x')[0]!, /^inbox: empty; batch 0/);
});
