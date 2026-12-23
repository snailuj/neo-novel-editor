// Cuts a free stretch that fails down to the few things that make it fail. A history is one
// stretch on a fresh world, or a whole seeded one that ends with the stretch; things are left out
// in ever smaller pieces while the same violation still comes.
import { runHistory } from '../sync-history.ts';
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

/** A violation without its own words, chapters and steps, so that one cause reads alike in two histories. */
export const shapeOf = (violation: string): string => violation.split('\n')[0]
  .replace(/ step \d+(?=:)| at step \d+/g, '').replace(/\bw[ABCO]\d+[a-z]/g, 'WORD').replace(/\b(?:book-[ab]|[ABC])\b/g, '_').replace(/\b(?:c|o|c[ABC])\d+\b/g, 'ID');

/** Which free stretch a violation came out of, counted from 0: the one its settle ended. Null when another step made it. */
export function stretchOf(steps: readonly string[], violation: string): number | null {
  const at = Number(/ step (\d+):/.exec(violation)?.[1] ?? 0);
  const isStretch = (line: string | undefined) => / a free stretch in /.test(line ?? '');
  return isStretch(steps[at - 2]) ? steps.slice(0, at - 2).filter(isStretch).length : null;
}

/** A seeded history as far as its `nth` stretch, which does these things in place of its own. */
export const playHistory = (nth: number): typeof playStretch => async (seed, ops) => {
  const r = await runHistory(seed, { stretch: { nth, ops } });
  const { violations } = r;
  return { ops: ops ? [...ops] : r.stretches[nth] ?? [], steps: r.steps, violations, classes: new Set(violations.flatMap((v) => [classOf(v), shapeOf(v)])) };
};

/** The shortest stretch found that still gives a violation of the class, or of the shape, `name`. */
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
