// The composite step about the server's disk, run against the real server and engines: the
// calls of a merged write are each reached, and the send goes through afterwards.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DiskFault } from './lib/disk.ts';
import { newRun, type Run } from './lib/run.ts';
import { stepDisk, type DiskStep } from './lib/steps-disk.ts';

/** One faulted step on a fresh world with a page: what was struck, and what the history found. */
async function faulted(seed: number, o: DiskStep & { fault: DiskFault }, body?: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try {
    await stepDisk(run, { action: 'merge', path: 'wiki/Harbour.html', more: false, ...o });
    await body?.(run);
    assert.deepEqual(run.found.violations, [], run.steps.join('\n'));
    assert.deepEqual([run.world.problems, run.world.tally.realOffline], [[], []]);
    return { struck: run.world.struck(), deaths: run.events.serverDeaths, merged: run.world.tally.merged };
  } finally { await run.world.close(); }
}

const die = (after: number): DiskFault => ({ mode: 'die', after });
// a server that dies unheard would leave a step waiting for good
const limit = { timeout: 90_000 };

// a merge that changes the page and keeps a suggestion writes every file there is to write
test('a server that dies at any step of a merged write is replaced, and the send gets through', limit, async () => {
  const steps = [[4, 'die rename side file'], [10, 'die rename sync report'], [16, 'die rename marker'], [19, 'die rename page'],
    [22, 'die rename state.json'], [25, 'die rename merge record'], [27, 'die unlink marker removal']] as const;
  for (const [after, struck] of steps) {
    assert.deepEqual(await faulted(118, { fault: die(after), overlap: 'both' }), { struck: [struck], deaths: 1, merged: 1 }, struck);
  }
});

test('a page write that fails is never answered as saved: the send is merged again', limit, async () => {
  for (const [code, times] of [['ENOSPC', 1], ['EPERM', 8]] as const) {
    const out = await faulted(118, { fault: { mode: 'fail', after: 1, code, times }, overlap: 'apart' });
    assert.deepEqual(out, { struck: ['fail rename page'], deaths: 0, merged: 1 }, code);
  }
});

test('an EPERM that clears part way costs the write nothing', limit, async () => {
  const out = await faulted(118, { fault: { mode: 'fail', after: 1, code: 'EPERM', times: 3 }, overlap: 'apart' });
  assert.deepEqual(out, { struck: ['fail rename page'], deaths: 0, merged: 1 });
});

test('a server that dies or fails under an op leaves the mark once', limit, async () => {
  for (const fault of [die(4), { mode: 'fail', after: 0, code: 'ENOSPC', times: 1 }] as DiskFault[]) {
    const out = await faulted(7, { action: 'op', fault }, async (run) => {
      assert.equal(run.marks.marks.size, 1);
    });
    assert.equal(out.struck.length, 1);
    assert.match(out.struck[0], /side file$/);
  }
});

test('a server that dies under a plain put is replaced, and the put arrives', limit, async () => {
  assert.deepEqual(await faulted(7, { action: 'put', fault: die(2) }), { struck: ['die rename page'], deaths: 1, merged: 0 });
});

test('the other device may write before the retry', limit, async () => {
  const out = await faulted(118, { fault: die(19), overlap: 'both', more: true }, async (run) => {
    assert.match(run.steps.join('\n'), /writes again and ticks before/);
  });
  assert.equal(out.deaths, 1);
});
