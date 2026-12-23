// Plays free stretches by themselves (tests/fuzz/lib/steps-free.ts), and cuts each that fails
// down to the things that make it fail.
//
// With --history a whole seeded history (scripts/sync-fuzz.mjs) is played instead, and the stretch
// each kind of violation came out of is cut, with all that went before it left as it was.
//
//   node tests/fuzz/shrink-free.mjs --history --from 100001 --count 1
//   node tests/fuzz/shrink-free.mjs --from 1 --count 100 --length 25 [--classes Lost-Words,Doubled-Words] [--part 0/4]
import { parseArgs } from 'node:util';
import { runHistory } from './sync-history.ts';
import { playHistory, playStretch, shapeOf, shrink, stretchOf } from './lib/shrink.ts';

const { values } = parseArgs({ options: {
  from: { type: 'string', default: '1' }, count: { type: 'string', default: '1' }, length: { type: 'string', default: '25' },
  classes: { type: 'string', default: '' }, part: { type: 'string', default: '0/1' }, history: { type: 'boolean', default: false },
} });
const [part, parts] = values.part.split('/').map(Number);
const wanted = values.classes.split(',').filter(Boolean);

/** Every shape of violation of one history, each cut down in the stretch it came out of. */
async function cutHistory(seed) {
  const { steps, violations } = await runHistory(seed);
  const met = new Map(violations.map((v) => [shapeOf(v), v]).reverse());
  for (const [shape, violation] of [...met].reverse()) {
    if (wanted.length && !wanted.some((c) => shape.startsWith(c))) continue;
    const nth = stretchOf(steps, violation);
    const head = `=== seed ${seed}: ${violation.split('\n')[0]}`;
    if (nth === null) { console.log([`${head}\n    from no free stretch, whole history:`, ...steps].join('\n')); continue; }
    const play = playHistory(nth);
    const first = await play(seed);
    if (!first.classes.has(shape)) throw new Error(`seed ${seed} gave no ${shape} when played again`);
    const least = await shrink(seed, first, shape, play);
    const at = least.steps.findIndex((line) => / a free stretch in /.test(line) && stretchOf(least.steps, ` step ${Number(line.split('.')[0]) + 1}:`) === nth);
    console.log([`${head}\n    ${first.ops.length} things cut to ${least.ops.length}`, ...least.steps.slice(at), ...least.violations.slice(0, 4)].join('\n'));
  }
}

let ran = 0;
let failed = 0;
for (let seed = Number(values.from); seed < Number(values.from) + Number(values.count); seed += 1) {
  if (seed % parts !== part) continue;
  if (values.history) { await cutHistory(seed); continue; }
  const first = await playStretch(seed, undefined, Number(values.length));
  ran += 1;
  const name = wanted.length ? wanted.find((c) => first.classes.has(c)) : [...first.classes][0];
  if (!name) continue;
  failed += 1;
  const least = await shrink(seed, first, name);
  console.log([`=== seed ${seed}, ${first.ops.length} things cut to ${least.ops.length}: ${[...least.classes].join(' ')}`, ...least.steps, ...least.violations.slice(0, 5)].join('\n'));
}
if (!values.history) console.log(`${ran} stretches, ${failed} failed`);
