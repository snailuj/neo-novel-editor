// Plays free stretches by themselves (tests/fuzz/lib/steps-free.ts), and cuts each that fails
// down to the things that make it fail.
//
//   node tests/fuzz/shrink-free.mjs --from 1 --count 100 --length 25 [--classes Lost-Words,Doubled-Words] [--part 0/4]
import { parseArgs } from 'node:util';
import { playStretch, shrink } from './lib/shrink.ts';

const { values } = parseArgs({ options: {
  from: { type: 'string', default: '1' }, count: { type: 'string', default: '1' }, length: { type: 'string', default: '25' },
  classes: { type: 'string', default: '' }, part: { type: 'string', default: '0/1' },
} });
const [part, parts] = values.part.split('/').map(Number);
const wanted = values.classes.split(',').filter(Boolean);
let ran = 0;
let failed = 0;
for (let seed = Number(values.from); seed < Number(values.from) + Number(values.count); seed += 1) {
  if (seed % parts !== part) continue;
  const first = await playStretch(seed, undefined, Number(values.length));
  ran += 1;
  const name = wanted.length ? wanted.find((c) => first.classes.has(c)) : [...first.classes][0];
  if (!name) continue;
  failed += 1;
  const least = await shrink(seed, first, name);
  console.log([`=== seed ${seed}, ${first.ops.length} things cut to ${least.ops.length}: ${[...least.classes].join(' ')}`, ...least.steps, ...least.violations.slice(0, 5)].join('\n'));
}
console.log(`${ran} stretches, ${failed} failed`);
