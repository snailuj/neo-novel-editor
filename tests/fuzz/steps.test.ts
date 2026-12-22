// The composite steps, each run once on a fresh world: that it reaches the state it is there
// to reach. Whether words are lost there is the runner's to say.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFile, newRun } from './lib/run.ts';
import { stepClash } from './lib/steps-sync.ts';
import { settle } from './lib/settle.ts';


async function withRun(seed: number, body: (run: Awaited<ReturnType<typeof newRun>>) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}

const stale = (run: Awaited<ReturnType<typeof newRun>>) => run.world.tally.merged + run.world.tally.stale;
const wroteBy = (run: Awaited<ReturnType<typeof newRun>>, device: 'A' | 'B') => [...run.ledger.written.keys()].filter((w) => w.startsWith(`w${device}`)).length;

test('a clash step has both devices change one unit offline, so one send reaches the server stale', async () => {
  for (const path of ['wiki/Harbour.html', 'notes.md', 'library.json']) {
    await withRun(3, async (run) => {
      await createFile(run, run.world.devices.A, path);
      await settle(run);
      assert.equal(stale(run), 0, 'a clean settle sends nothing stale');
      const before = [wroteBy(run, 'A'), wroteBy(run, 'B')];
      await stepClash(run, path, ['append', 'append']);
      assert.ok(stale(run) >= 1, `${path}: ${run.steps.join('\n')}`);
      assert.ok(wroteBy(run, 'A') > before[0] && wroteBy(run, 'B') > before[1], `${path}: both devices wrote`);
      const line = run.steps.find((s) => s.includes('same-block clash'))!;
      const units = [...line.matchAll(/(?:A|B): (append to .*?)(?=[,\]])/g)].map((m) => m[1]);
      assert.equal(units.length, 2, line);
      assert.equal(units[0], units[1], `${path}: the same unit on both`);
      assert.match(run.steps.at(-1)!, / settle$/);
      assert.equal(run.events.clashSteps, 1);
    });
  }
});
