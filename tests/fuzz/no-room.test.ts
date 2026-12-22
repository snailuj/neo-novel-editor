// A step that changes one text on both devices, after a fault that left them different copies.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newRun, type Run } from './lib/run.ts';
import { stepInsert } from './lib/steps-insert.ts';
import { stepFailing } from './lib/steps-stuck.ts';
import { roomy, unlessNoRoom } from './lib/steps-sync.ts';
import { classOf } from './lib/violations.ts';

const path = 'wiki/Harbour.html';

/** An insert step by `who` in a page that a proxy's own page stood in for on one device, or did not. */
async function insertAfter(fails: boolean, who: 'whole' | 'proxied'): Promise<Run> {
  const run = await newRun(2);
  const { A, B } = run.world.devices;
  try {
    await roomy(run, A, path);
    await stepFailing(run, { kind: 'proxyPage', path, fails });
    assert.equal(run.events.proxyPages, 1, run.steps.join('\n'));
    const proxied = /\n?\d+\. ([AB]) tick, (?:a page|nothing)/.exec(run.steps.join('\n'))![1] === 'A' ? A : B;
    run.found.violations.length = 0;
    const d = who === 'proxied' ? proxied : proxied === A ? B : A;
    await unlessNoRoom(run, () => stepInsert(run, { d, path, lose: 'drop-after', edge: 'none', blind: false, again: false }));
  } finally { await run.world.close(); }
  return run;
}

test('a step that finds the devices with different copies says so, and what keeps them apart is reported', async () => {
  const run = await insertAfter(true, 'whole');
  const said = run.steps.join('\n');
  assert.match(said, /\[no room: the devices do not hold one copy of wiki\/Harbour.html/);
  assert.equal(run.events.insertSteps, 0, 'the step is not counted as taken');
  assert.deepEqual([...new Set(run.found.violations.map(classOf))], ['Diverged'], said);
});

test('twin: with one copy on both devices the step is taken', async () => {
  for (const who of ['whole', 'proxied'] as const) {
    const run = await insertAfter(false, who);
    const said = run.steps.join('\n');
    assert.doesNotMatch(said, /no room/);
    assert.equal(run.events.insertSteps, 1);
    assert.deepEqual(run.found.violations, [], said);
  }
});

test('any other error of a step still stops the history', async () => {
  await assert.rejects(unlessNoRoom({} as Run, () => { throw new Error('harness: broken'); }), /harness: broken/);
});
