// Runs one scripted history for a test, and says which classes of violation it gave.
import assert from 'node:assert/strict';
import type { ListTallies } from './list-tallies.ts';
import { newRun, type Run } from './run.ts';
import { classOf } from './violations.ts';
import type { WorldOptions } from './world.ts';

const SEED = 2;

export type Script = (run: Run) => Promise<void>;
export interface Out { classes: string[]; said: string }

/** Runs a script whose state `reached` counts; the classes it failed under. */
export async function played(script: Script, reached: keyof ListTallies | null, options?: WorldOptions): Promise<Out> {
  const run = await newRun(SEED, options);
  try {
    await script(run);
    const said = `${run.steps.join('\n')}\n${run.found.violations.join('\n')}`;
    if (reached) assert.equal(run.events[reached], 1, `the state was reached\n${said}`);
    assert.deepEqual([run.world.problems, run.world.tally.realOffline], [[], []], said);
    return { classes: [...new Set(run.found.violations.map(classOf))].sort(), said };
  } finally { await run.world.close(); }
}

export async function clean(script: Script, reached: keyof ListTallies | null, options?: WorldOptions): Promise<void> {
  const out = await played(script, reached, options);
  assert.deepEqual(out.classes, [], out.said);
}

export async function fails(classes: string[], script: Script, reached: keyof ListTallies | null, options?: WorldOptions): Promise<void> {
  const out = await played(script, reached, options);
  assert.deepEqual(out.classes, classes, `${out.classes.length ? 'it fails another way' : 'it no longer fails: say `clean` here'}\n${out.said}`);
}
