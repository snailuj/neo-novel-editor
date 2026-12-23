// The free stretch: the same seed gives the same one, it does what it says, and a kind of step
// switched off never comes up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomStep, weightsWithout } from './lib/actions.ts';
import { newRun, worldOf, type Run } from './lib/run.ts';
import { playHistory, shapeOf, shrink, stretchOf, type Played } from './lib/shrink.ts';
import { stepFree, type FreeOp } from './lib/steps-free.ts';
import { runHistory } from './sync-history.ts';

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

test('a history ends with the stretch asked for, and played with all its own things it is the same history', limit, async () => {
  const plain = (steps: string[]) => steps.map((s) => s.replace(/\d{4}-\d\d-\d\dT[\d-]+Z/g, '')).join('\n');
  let seed = 1;
  let whole = await runHistory(seed);
  while (whole.stretches.length < 2 || whole.stretches[1].length < 4) whole = await runHistory(seed += 1);
  const play = playHistory(1);
  const own = await play(seed);
  assert.deepEqual(own.ops, whole.stretches[1]);
  assert.ok(plain(whole.steps).startsWith(plain(own.steps.slice(0, -2))), 'the same as far as the stretch');
  assert.equal(plain((await play(seed, own.ops)).steps), plain(own.steps));
  const less = await play(seed, own.ops.slice(0, 1));
  const at = own.steps.findLastIndex((line) => / a free stretch in /.test(line));
  assert.equal(plain(less.steps.slice(0, at)), plain(own.steps.slice(0, at)));
  assert.ok(less.steps[at].length < own.steps[at].length, 'the stretch does less');
});

test('a violation is laid at the stretch its settle ended, and at none when another step came between', () => {
  const steps = ['1. settle', '2. a free stretch in 2 windows on book-a', '3. settle', '4. A tick', '5. settle', '6. a free stretch in 2 windows on book-b', '7. settle'];
  assert.deepEqual([3, 5, 7].map((n) => stretchOf(steps, `Lost-Words step ${n}: wA1q`)), [0, null, 1]);
  assert.equal(shapeOf('Lost-Words step 3: wA1q, written to book-a/chapters/cB12.html'), shapeOf('Lost-Words step 9: wB20s, written to book-b/chapters/c1.html'));
  assert.notEqual(shapeOf('Lost-Words step 3: wA1q, written to book-a/chapters/c1.html'), shapeOf('Lost-Words step 3: wA1q, written to book-a/darlings.json'));
});

test('a stretch played again from its list leaves the numbers of the history where it left them the first time', limit, async () => {
  const [ops, next] = await run(5, async (r) => [await stepFree(r, { length: 20 }), r.rng.int(2 ** 31)] as const);
  assert.ok(ops.length > 5);
  assert.equal(await run(5, async (r) => { await stepFree(r, { length: 20, ops }); return r.rng.int(2 ** 31); }), next);
});
