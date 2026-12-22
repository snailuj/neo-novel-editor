// A step that changes one text on both devices, when one of them cannot fetch the other's copy.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeOn, fileOf, newRun, readText, type Run } from './lib/run.ts';
import { rest } from './lib/settle.ts';
import { stepInsert } from './lib/steps-insert.ts';
import { roomy, unlessNoRoom } from './lib/steps-sync.ts';
import { classOf } from './lib/violations.ts';

const path = 'wiki/Harbour.html';

/** An insert step by `who` in a page whose every fetch by A is refused, or answered. */
async function insertAfter(fails: boolean, who: 'A' | 'B'): Promise<Run> {
  const run = await newRun(2);
  const { A, B } = run.world.devices;
  try {
    await roomy(run, A, path);
    if (fails) A.link.wall = { path, on: 'get', answer: () => ({ status: 403, body: '' }) };
    await changeOn(run, B, path, (before, mint) => ({ name: 'new paragraph', after: `${before}<p>${mint()}</p>` }));
    await rest(run);
    assert.equal(readText(fileOf(A, path)) !== readText(fileOf(B, path)), fails, 'the copies differ only behind the wall');
    await unlessNoRoom(run, () => stepInsert(run, { d: run.world.devices[who], path, lose: 'drop-after', edge: 'none', blind: false, again: false }));
  } finally { await run.world.close(); }
  return run;
}

test('a step that finds the devices with different copies says so, and what keeps them apart is reported', async () => {
  const run = await insertAfter(true, 'B');
  const said = run.steps.join('\n');
  assert.match(said, /\[no room: the devices do not hold one copy of wiki\/Harbour.html/);
  assert.equal(run.events.insertSteps, 0, 'the step is not counted as taken');
  assert.deepEqual([...new Set(run.found.violations.map(classOf))], ['Diverged'], said);
});

test('twin: with one copy on both devices the step is taken', async () => {
  for (const who of ['A', 'B'] as const) {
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
