// The composite step about the server's disk, run against the real server and engines: the
// calls of a merged write are each reached, and the send goes through afterwards.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsIds, needsMerges } from './lib/asks.ts';
import type { DiskFault } from './lib/disk.ts';
import { newRun, type Run } from './lib/run.ts';
import { stepDisk, type DiskStep } from './lib/steps-disk.ts';

/** One faulted step on a fresh world with a page: what was struck, and what the history found. */
async function faulted(seed: number, o: DiskStep & { fault: DiskFault }, body?: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try {
    await stepDisk(run, { action: 'merge', path: 'wiki/Harbour.html', overlap: 'apart', more: false, ...o });
    await body?.(run);
    assert.deepEqual(run.found.violations, [], run.steps.join('\n'));
    assert.deepEqual([run.world.problems, run.world.tally.realOffline], [[], []]);
    const { tally } = run.world;
    return { struck: run.world.struck(), inMerge: run.world.struckInMerge(), deaths: run.events.serverDeaths, merged: tally.merged, refused: tally.mergeRefused };
  } finally { await run.world.close(); }
}

const die = (after: number): DiskFault => ({ mode: 'die', after });
// a server that dies unheard would leave a step waiting for good
const limit = { timeout: 90_000 };
const struckInAMerge = (struck: string) => ({ struck: [struck], inMerge: 1, deaths: 1, merged: 1, refused: 0 });

test('a server that dies at any step of a merged write is replaced, and the send gets through', { ...limit, ...needsMerges }, async () => {
  const steps = [[1, 'die rename marker'], [4, 'die rename page'], [7, 'die rename state.json'], [10, 'die rename save record'], [12, 'die unlink marker removal']] as const;
  for (const [after, struck] of steps) {
    assert.deepEqual(await faulted(118, { fault: die(after) }), struckInAMerge(struck), struck);
  }
});

// moves of one chapter list that touch: the merge writes the sync report ahead of the list
test('a server that dies while a merge writes its sync report or the list is replaced, and the dropped order is kept', { ...limit, ...needsMerges }, async () => {
  const steps = [[2, 'die rename sync report'], [5, 'die rename state.json'], [8, 'die rename marker'], [11, 'die rename other library file'], [19, 'die unlink marker removal']] as const;
  for (const [after, struck] of steps) {
    const out = await faulted(118, { fault: die(after), overlap: 'order', path: 'book-a/book.json' }, async (run) => {
      assert.match((await run.world.serverFiles()).get('.neo/sync-report.json')!.toString(), /"chapterOrder"/);
    });
    assert.deepEqual(out, struckInAMerge(struck), struck);
  }
});

test('a send that touches the other\'s change writes nothing, so no fault strikes it, and its words are kept aside', { ...limit, ...needsMerges }, async () => {
  const out = await faulted(118, { fault: die(0), overlap: 'clash' }, async (run) => {
    assert.ok(run.found.counts!.keptOnDeviceOnly > 0, run.steps.join('\n'));
  });
  assert.deepEqual(out, { struck: [], inMerge: 0, deaths: 0, merged: 0, refused: 1 });
});

test('a page write that fails is never answered as saved: the send is merged again', { ...limit, ...needsMerges }, async () => {
  for (const [code, times] of [['ENOSPC', 1], ['EPERM', 8]] as const) {
    const out = await faulted(118, { fault: { mode: 'fail', after: 1, code, times } });
    assert.deepEqual(out, { struck: ['fail rename page'], inMerge: 1, deaths: 0, merged: 1, refused: 0 }, code);
  }
});

test('an EPERM that clears part way costs the write nothing', { ...limit, ...needsMerges }, async () => {
  const out = await faulted(118, { fault: { mode: 'fail', after: 1, code: 'EPERM', times: 3 } });
  assert.deepEqual(out, { struck: ['fail rename page'], inMerge: 1, deaths: 0, merged: 1, refused: 0 });
});

test('a server that dies or fails under an op leaves the mark once', limit, async () => {
  for (const fault of [die(4), { mode: 'fail', after: 0, code: 'ENOSPC', times: 1 }] as DiskFault[]) {
    const out = await faulted(7, { action: 'op', fault }, async (run) => {
      assert.equal(run.marks.marks.size, 1);
    });
    assert.equal(out.struck.length, 1);
    assert.match(out.struck[0], /side file$/);
    assert.equal(out.inMerge, 0);
  }
});

test('a server that dies under a plain put is replaced, and the put arrives', { ...limit, ...needsIds }, async () => {
  assert.deepEqual(await faulted(7, { action: 'put', fault: die(5) }), { struck: ['die rename page'], inMerge: 0, deaths: 1, merged: 0, refused: 0 });
});

test('the other device may write before the retry', { ...limit, ...needsMerges }, async () => {
  const out = await faulted(118, { fault: die(4), more: true }, async (run) => {
    assert.match(run.steps.join('\n'), /writes again and ticks before/);
  });
  assert.deepEqual([out.deaths, out.inMerge], [1, 1]);
});
