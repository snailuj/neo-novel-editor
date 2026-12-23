// The free stretch: the same seed gives the same one, it does what it says, and a kind of step
// switched off never comes up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomStep, weightsWithout } from './lib/actions.ts';
import { newRun, worldOf, type Run } from './lib/run.ts';
import { shrink, type Played } from './lib/shrink.ts';
import { stepFree, type FreeOp } from './lib/steps-free.ts';

const limit = { timeout: 180_000 };
async function run<T>(seed: number, fn: (r: Run) => Promise<T>): Promise<T> {
  const r = await newRun(seed, worldOf(seed));
  try { return await fn(r); } finally { await r.world.close(); }
}
const free = (seed: number) => run(seed, async (r) => { await stepFree(r, { length: 40 }); return { said: r.steps, events: { ...r.events }, problems: [...r.world.problems, ...r.world.tally.realOffline] }; });

test('one seed gives one stretch, with no failure it did not ask for', limit, async () => {
  const [one, two] = [await free(11), await free(11)];
  const plain = (steps: string[]) => steps.map((s) => s.replace(/\d{4}-\d\d-\d\dT[\d-]+Z/g, '')).join('\n');
  assert.equal(plain(one.said), plain(two.said));
  assert.deepEqual(one.problems, []);
});

test('ten stretches reach every kind of thing there is in one', limit, async () => {
  const seen: Record<string, number> = {};
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) for (const [k, n] of Object.entries((await free(seed)).events)) seen[k] = (seen[k] ?? 0) + n;
  for (const k of ['freeStretches', 'freeRefusals', 'freeHeld', 'freeFaults', 'freeMeanwhile', 'freeRepeats', 'freePulls', 'freeBreaks', 'freeThirds', 'windowAdds', 'windowMoves', 'windowTitles', 'windowTyping', 'windowAhead', 'windowLooks', 'windowSaves', 'windowSplits', 'windowMerges', 'windowDeletes', 'windowDarlings', 'windowUndoes', 'windowRedoes', 'windowCloses']) assert.ok(seen[k] > 0, `${k} never came up`);
});

test('a kind of step that is switched off never comes up, and one that does not exist is refused', limit, async () => {
  assert.throws(() => weightsWithout(['nothing']), /no step nothing/);
  const only = weightsWithout(Object.keys(weightsWithout([])).filter((k) => k !== 'save' && k !== 'time'));
  const drawn = await run(3, async (r) => { for (let n = 0; n < 20; n += 1) await randomStep(r, only); return r.drawn; });
  assert.deepEqual(Object.keys(drawn).sort(), ['save', 'time']);
});

test('a stretch that fails is cut down to the things that make it, whatever else was in it', async () => {
  const things = Array.from({ length: 23 }, (_x, seed): FreeOp => ({ d: 'A', kind: 'type', seed }));
  const needs = (ops: readonly FreeOp[]) => [4, 17].every((n) => ops.some((op) => op.seed === n));
  const play = async (_seed: number, ops: readonly FreeOp[] = things): Promise<Played> =>
    ({ ops: [...ops], steps: [], violations: [], classes: new Set(needs(ops) ? ['Lost-Words'] : ['Doubled-Words']) });
  const least = await shrink(1, await play(1), 'Lost-Words', play);
  assert.deepEqual(least.ops.map((op) => op.seed), [4, 17]);
});
