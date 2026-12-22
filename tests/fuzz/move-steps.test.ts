// The composite steps about moved blocks and moved chapters, run against the real server and
// engines.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsMerges } from './lib/asks.ts';
import { newRun, type Run } from './lib/run.ts';
import { stepMove, stepReorder } from './lib/steps-move.ts';
import type { MoveCase } from './lib/moves.ts';

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}

const PAGE = 'wiki/Harbour.html';
const pageOn = async (run: Run) => (await run.world.serverFiles()).get(PAGE)!.toString('utf8');
const merges = (run: Run) => [run.world.tally.serverMerged, run.world.tally.mergeRefused];
const appended = (step: string) => /\[[AB]: append to [^\]]*?\+(w[AB]\d+[a-z])/.exec(step)![1];
/** The words of the blocks moved, in the order `page` has them. */
const orderOf = (page: string, judged: MoveCase) => judged.moved.map((block) => block[0]).sort((a, b) => page.indexOf(a) - page.indexOf(b));

test('a shifted block is merged while the other device changes a block apart from it', needsMerges, async () => {
  for (const how of ['move', 'swap'] as const) {
    await withRun(2, async (run) => {
      const judged = await stepMove(run, { path: PAGE, hows: [how], theirs: [{ at: 'apart', how: 'append' }] });
      assert.deepEqual(run.found.violations, [], how);
      assert.deepEqual(merges(run), [1, 0], `${how}: the offline send was stale and merged`);
      assert.equal(run.events.moveSteps, 1);
      const step = run.steps[0];
      assert.match(step, new RegExp(`[AB]: ${how} p block \\d+[^\\]]*\\] \\[[AB]: append to `), step);
      assert.ok((await pageOn(run)).includes(appended(step)), `${how}: the other device's word is on the page`);
      assert.deepEqual(orderOf(judged.merged, judged), orderOf(judged.offline, judged), `${how}: the shift is on the page`);
      assert.notEqual(judged.merged, judged.other);
      assert.deepEqual(judged.keptAside, []);
    });
  }
});

test('a shifted block the other device changes is refused, and the offline page kept aside', needsMerges, async () => {
  for (const how of ['move', 'swap'] as const) {
    await withRun(2, async (run) => {
      const judged = await stepMove(run, { path: PAGE, hows: [how], theirs: [{ at: 'moved', how: 'append' }] });
      assert.deepEqual(run.found.violations, [], how);
      assert.deepEqual(merges(run), [0, 1], how);
      assert.deepEqual(judged.keptAside, [judged.offline]);
      assert.equal(await pageOn(run), judged.other);
    });
  }
});

test('a copy is refused even apart from the other change, the copied block standing twice', needsMerges, async () => {
  await withRun(2, async (run) => {
    const judged = await stepMove(run, { path: PAGE, hows: ['copy'], theirs: [{ at: 'apart', how: 'append' }] });
    assert.deepEqual(run.found.violations, []);
    assert.deepEqual(merges(run), [0, 1]);
    assert.deepEqual(judged.keptAside, [judged.offline]);
    assert.equal(run.found.counts!.duplicatedOnPage, 0);
    assert.ok([...run.ledger.copies.values()].some((n) => n > 0), 'a word was copied');
  });
});

/** Two changes apart from the moved blocks. */
const clear = [{ at: 'apart', how: 'append' }, { at: 'apart', how: 'append' }] as const;

// The rule has to be given what really happened: the blocks moved and the page the offline
// device's send was merged into.
test('the rule is given the moved blocks of a send that merged', needsMerges, async () => {
  await withRun(1, async (run) => {
    const judged = await stepMove(run, { path: PAGE, hows: ['swap'], theirs: [...clear] });
    assert.deepEqual(run.found.violations, []);
    assert.deepEqual(merges(run), [1, 0], run.steps.join('\n'));
    assert.equal(judged.moved.length, 2);
    for (const block of judged.moved) assert.ok(judged.base.includes(block.join(' ')) && judged.offline.includes(block.join(' ')), block.join(' '));
    assert.notDeepEqual(orderOf(judged.offline, judged), orderOf(judged.base, judged));
    assert.notEqual(judged.other, judged.base);
    assert.deepEqual([judged.proposed, judged.keptAside], [[], []]);
  });
});

test('chapters moved apart on two devices both move', needsMerges, async () => {
  for (const book of ['book-a', 'book-b']) {
    await withRun(3, async (run) => {
      await stepReorder(run, { book, meet: 'apart' });
      assert.deepEqual(run.found.violations, [], run.steps.join('\n'));
      assert.deepEqual(merges(run), [1, 0]);
      assert.equal((await run.world.serverFiles()).get('.neo/sync-report.json'), undefined);
      assert.equal(run.events.reorderSteps, 1);
    });
  }
});

test('moves of chapters that touch leave the first order standing and the second in the sync report', needsMerges, async () => {
  await withRun(3, async (run) => {
    await stepReorder(run, { book: 'book-a', meet: 'same' });
    assert.deepEqual(run.found.violations, [], run.steps.join('\n'));
    assert.deepEqual(merges(run), [1, 0]);
    assert.match((await run.world.serverFiles()).get('.neo/sync-report.json')!.toString('utf8'), /"chapterOrder"/);
    assert.match(run.steps[0], /touching/);
  });
});
