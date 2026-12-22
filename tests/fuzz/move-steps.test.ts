// The composite step about moved and copied blocks, run against the real server and engines.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newRun, type Run } from './lib/run.ts';
import { stepMove } from './lib/steps-move.ts';

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}

const PAGE = 'wiki/Harbour.html';

test('a shifted block is merged while the other device changes a block it went past', async () => {
  for (const how of ['move', 'swap', 'copy'] as const) {
    await withRun(2, async (run) => {
      await stepMove(run, { path: PAGE, hows: [how], theirs: [{ at: 'passed', how: 'append' }] });
      assert.deepEqual(run.found.violations, [], how);
      assert.equal(run.world.tally.merged, 1, `${how}: the offline send was stale and merged`);
      assert.equal(run.events.moveSteps, 1);
      const step = run.steps[0];
      assert.match(step, new RegExp(`[AB]: ${how} \\w+ block \\d+[^\\]]*\\] \\[[AB]: append to `), step);
      const server = (await run.world.serverFiles()).get(PAGE)!.toString('utf8');
      const appended = /\[[AB]: append to [^\]]*\+(w[AB]\d+[a-z])/.exec(step)![1];
      assert.ok(server.includes(appended), `${how}: the other device's word is on the page`);
    });
  }
});

test('a copy of a block the other device changes leaves both on the page', async () => {
  await withRun(2, async (run) => {
    await stepMove(run, { path: PAGE, hows: ['copy'], theirs: [{ at: 'moved', how: 'append' }] });
    assert.deepEqual(run.found.violations, []);
    assert.ok(run.found.counts!.written > 0 && run.found.counts!.duplicatedOnPage === 0);
    assert.ok([...run.ledger.copies.values()].some((n) => n > 0), 'a word was copied');
  });
});

/** Both of the other device's changes hit the moved blocks, and a third one a block passed. */
const hard = [{ at: 'moved', how: 'append' }, { at: 'moved', how: 'append' }, { at: 'passed', how: 'append' }] as const;

// The rule has to be given what really happened: the blocks moved, the marks the merge made,
// the copy the device kept, from the offline device's send.
test('the rule is given the moved blocks and the proposals of a send that clashed', async () => {
  await withRun(1, async (run) => {
    const judged = await stepMove(run, { path: PAGE, hows: ['swap'], theirs: [...hard] });
    assert.deepEqual(run.found.violations, []);
    assert.equal(judged.moved.length, 2);
    for (const block of judged.moved) assert.ok(judged.base.includes(block.join(' ')) && judged.offline.includes(block.join(' ')), block.join(' '));
    assert.equal(judged.proposed.length, 2);
    for (const text of judged.proposed) assert.ok(judged.offline.includes(text), `the offline side's paragraph: ${text}`);
    assert.ok(judged.proposed.some((text) => judged.moved.some((block) => block.join(' ') === text)), judged.proposed.join(' | '));
    assert.notEqual(judged.offline, judged.base);
    assert.notEqual(judged.other, judged.base);
    assert.deepEqual(judged.keptAside, []);
    const report = JSON.parse((await run.world.serverFiles()).get('.neo/sync-report.json')!.toString()) as { entries: { device: string }[] };
    const mover = /^1\. ([AB]) shifts/.exec(run.steps[0])![1];
    assert.equal(report.entries[0].device, mover, 'the offline side is the one that was merged');
  });
});

test('the rule is given the offline page a device kept when the merge was refused', async () => {
  await withRun(9, async (run) => {
    const judged = await stepMove(run, { path: PAGE, hows: ['swap'], theirs: [...hard] });
    assert.deepEqual(run.found.violations, []);
    assert.deepEqual(judged.keptAside, [judged.offline]);
  });
});
