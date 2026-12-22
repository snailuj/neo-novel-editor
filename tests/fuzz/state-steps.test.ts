// The composite step about a write the server cannot make to its state folder, and the watchdog
// that ends a run whose server has stopped answering.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { needsIds } from './lib/asks.ts';
import { newRun, type Run } from './lib/run.ts';
import { stepStateDisk, type StateStep } from './lib/steps-state.ts';

const watchdog = new URL('./lib/watchdog.ts', import.meta.url).href;
const child = (work: string) => spawnSync(process.execPath, ['--input-type=module', '-e',
  `import { orDie } from ${JSON.stringify(watchdog)}; console.log(await orDie('a listing', 500, ${work}));`], { encoding: 'utf8', timeout: 30_000 });

test('work that answers is handed back, and the watchdog goes with it', () => {
  const out = child(`async () => 'answered'`);
  assert.deepEqual([out.status, out.stdout.trim(), out.stderr.includes('Server-Frozen')], [0, 'answered', false], out.stderr);
});

test('work spinning in microtasks, which no timer of its thread can stop, ends the process by name', () => {
  const out = child(`async () => { for (;;) await null; }`);
  assert.equal(out.signal, 'SIGKILL', out.stderr);
  assert.match(out.stderr, /Server-Frozen: a listing had no answer after 500 ms/);
});

const limit = { timeout: 90_000 };
const CASES: (Required<Pick<StateStep, 'op' | 'under' | 'code' | 'after'>> & { struck: string; commitFails: boolean })[] = [
  { op: 'open', under: 'saves', code: 'ENOSPC', after: 0, struck: 'fail open temp file', commitFails: true },
  { op: 'rename', under: 'saves', code: 'EPERM', after: 0, struck: 'fail rename save record', commitFails: true },
  { op: 'open', under: 'saves', code: 'EPERM', after: 0, struck: 'fail open temp file', commitFails: true },
  { op: 'rename', under: 'state', code: 'ENOSPC', after: 2, struck: 'fail rename save record', commitFails: true },
  { op: 'rename', under: 'state', code: 'ENOSPC', after: 1, struck: 'fail rename state.json', commitFails: false },
];

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}

for (const { struck, commitFails, ...fault } of CASES) {
  test(`the server still answers after ${fault.code} at ${fault.op} under ${fault.under}, call ${fault.after}, and an idle commit`, { ...limit, ...needsIds }, async () => {
    await withRun(5, async (run) => {
      await stepStateDisk(run, fault);
      const what = `${run.steps.join('\n')} ${JSON.stringify(run.world.tally)}`;
      assert.deepEqual(run.world.struck(), [struck], what);
      assert.equal(run.world.tally.commitFailed > 0, commitFails, what);
      const word = /add a paragraph \+(w[AB]\d+[a-z])/.exec(run.steps.join('\n'))![1];
      assert.ok((await run.world.serverFiles()).get('wiki/Harbour.html')!.toString('utf8').includes(`<p>${word}</p>`), what);
      assert.deepEqual([run.events.stateFaults, run.world.tally.serverFailed], [1, 0], what);
      assert.deepEqual([run.found.violations, run.world.problems, run.world.tally.realOffline], [[], [], []], what);
    });
  });
}
