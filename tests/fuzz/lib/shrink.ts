// Cuts a free stretch that fails down to the few things that make it fail. A history is one
// stretch on a fresh world; things are left out in ever smaller pieces while the same class of
// violation still comes.
import { newRun, worldOf } from './run.ts';
import { stepFree, type FreeOp } from './steps-free.ts';
import { classOf } from './violations.ts';

export interface Played { ops: FreeOp[]; steps: string[]; violations: string[]; classes: Set<string> }

/** One stretch by itself: drawn from the seed, or these things. */
export async function playStretch(seed: number, ops?: readonly FreeOp[], length?: number): Promise<Played> {
  const run = await newRun(seed, worldOf(seed));
  let done: FreeOp[] = [];
  try {
    try { done = await stepFree(run, { book: 'book-a', length, ops }); } catch (err) { run.found.violations.push(`Stopped: ${(err as Error).stack}`); }
    const problems = [...run.world.problems, ...run.world.tally.realOffline].map((p) => `Logged-Problem: ${p}`);
    const violations = [...run.found.violations, ...problems];
    return { ops: ops ? [...ops] : done, steps: run.steps, violations, classes: new Set(violations.map(classOf)) };
  } finally { await run.world.close(); }
}

/** The shortest stretch found that still gives a violation of the class `name`. */
export async function shrink(seed: number, first: Played, name: string, play: typeof playStretch = playStretch): Promise<Played> {
  let best = first;
  for (let size = Math.ceil(best.ops.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) {
    for (let at = best.ops.length - size; at > -size;) {
      const from = Math.max(0, at);
      const less = await play(seed, [...best.ops.slice(0, from), ...best.ops.slice(at + size)]);
      if (less.classes.has(name)) best = less;
      at -= size;
      if (at + size > best.ops.length) at = best.ops.length - size;
    }
  }
  return best;
}
