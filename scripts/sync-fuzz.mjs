// Runs many seeded sync histories (tests/fuzz/sync-history.ts) and keeps one JSON line per seed.
//
//   node scripts/sync-fuzz.mjs --from 1 --count 1000 --jobs 3 --out tests/fuzz/results/name.jsonl
//   node scripts/sync-fuzz.mjs --seed 42 --verbose
//   node scripts/sync-fuzz.mjs --seeds tests/fuzz/seeds/recorded.txt --without footnote,late,throw --out new.jsonl --against old.jsonl
//
// TMPDIR=/dev/shm makes a history about a sixth faster: every write in one is fsynced.
//
// Seeds already in the out file are skipped, so a run that was cut off carries on. A failing
// seed's steps go to <name>-failures/<seed>.txt beside it. The same command on a finished file
// prints its summary and runs nothing. Exit 1 when any seed in range failed, or when a batch of
// 200 or more never saw some step or event. --without-merges is for a server that merges no
// stale save (one without PR 38): the events only a merge gives may then be missing. --without undo,tries
// switches those kinds of random step off, to see what the others reach without them.
// --seeds takes the seeds from a file, one a line, where a line that starts with # is a remark.
// --against sets the results beside older ones: each seed whose violation classes, or how many of
// each, are not the same is printed, and exit 1 then means that one was, whatever failed.
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { changedFrom, failedUnder, missing, summary, WHOLE_BATCH } from '../tests/fuzz/lib/summary.ts';
import { runHistory } from '../tests/fuzz/sync-history.ts';

const SELF = fileURLToPath(import.meta.url);
/** A worker silent for this long on one seed is stuck somewhere no step timeout reaches. */
const SEED_LIMIT_MS = 5 * 60_000;
const PROGRESS_EVERY = 100;

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

/** A worker: runs each seed it is sent and sends back the result. */
function serve() {
  process.on('message', async ({ seed, without }) => process.send(await runHistory(seed, { without })));
  process.on('disconnect', () => process.exit(0));
}

/** The results in a file's text, by seed; a torn line is passed over. */
function resultsIn(text) {
  const done = new Map();
  for (const line of text.split('\n')) {
    try { const r = JSON.parse(line); done.set(r.seed, r); } catch { /* empty or torn */ }
  }
  return done;
}

/** The results already on file; the seed of a torn line runs again. */
function readResults(out) {
  let text = '';
  try { text = fs.readFileSync(out, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  const done = resultsIn(text);
  // the next line must start on its own
  if (text !== '' && !text.endsWith('\n')) fs.appendFileSync(out, '\n');
  return done;
}

const report = (r) => [
  ...r.steps, '', `seed ${r.seed}: ${r.ok ? 'ok' : 'FAILED'} in ${seconds(r.ms)}`,
  ...r.violations.map((v) => `violation: ${v}`),
  ...Object.entries(r.limits.words).filter(([, words]) => words.length).map(([name, words]) => `known limit ${name}: ${words.join(' ')}`),
  `counts ${JSON.stringify(r.counts)}`, `kept on a device only ${JSON.stringify(r.kept)}`, `steps ${JSON.stringify(r.drawn)}`, `events ${JSON.stringify(r.events)}`, `struck ${JSON.stringify(r.struck)}`,
].join('\n');

/** Appends the seed's line, with what it was run without so that it can be run again, and, when it failed, its steps. */
function keep(out, r, without) {
  const { steps, stretches: _played, ...line } = r;
  fs.appendFileSync(out, `${JSON.stringify({ ...line, without, steps: steps.length })}\n`);
  if (r.ok) return;
  const dir = `${out.replace(/\.jsonl$/, '')}-failures`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${r.seed}.txt`), `${report(r)}\n`);
}

/** The result to file for a seed whose worker died or hung. */
const failed = (seed, why) => ({ seed, ok: false, steps: [], violations: [`Stopped: ${why}`], limits: { count: 0, words: {} }, counts: {}, kept: {}, drawn: {}, events: {}, struck: {}, ms: 0 });

/** One worker process taking seeds off `queue` until none is left; a worker that dies or hangs is replaced. */
function work(queue, onResult, without) {
  return new Promise((resolve, reject) => {
    let child = null;
    let seed = null;
    let timer = null;
    const settle = (result) => {
      clearTimeout(timer);
      seed = null;
      try { onResult(result); next(); } catch (err) { child?.kill(); reject(err); }
    };
    const drop = () => { child.removeAllListeners(); child.kill('SIGKILL'); child = null; };
    const start = () => {
      child = fork(SELF, ['--worker']);
      // A step that timed out may still be running in there, so that process is not used again.
      child.on('message', (r) => { if (r.violations.some((v) => v.includes('timeout:'))) drop(); settle(r); });
      child.on('exit', (code, signal) => { child = null; settle(failed(seed, `the worker exited (${signal ?? code})`)); });
    };
    const next = () => {
      if (queue.length === 0) { child?.disconnect(); child?.removeAllListeners('exit'); resolve(); return; }
      if (!child) start();
      seed = queue.shift();
      timer = setTimeout(() => { drop(); settle(failed(seed, `no result after ${seconds(SEED_LIMIT_MS)}`)); }, SEED_LIMIT_MS);
      child.send({ seed, without });
    };
    next();
  });
}

/** The seeds a file names, one a line, each once. */
function seedsIn(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  if (!lines.length) throw new Error(`${file} names no seed`);
  return [...new Set(lines.map((line) => whole(line, 'seeds', 0)))];
}

/** Prints what is not as it was in the older results; true when nothing is. */
function compare(results, against) {
  const lines = changedFrom(results, resultsIn(fs.readFileSync(against, 'utf8')));
  console.log([...lines, `${results.length} seeds compared, ${lines.length || 'none'} changed`].join('\n'));
  return lines.length === 0;
}

/** Runs those of `seeds` that `out` lacks; the results of all of them. `said` names them. */
async function batch({ seeds, said, jobs, out, without }) {
  const started = performance.now();
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  const done = readResults(out);
  const queue = seeds.filter((s) => !done.has(s));
  const total = queue.length;
  console.log(`seeds ${said}: ${total} to run with ${jobs} jobs`);
  let ran = 0;
  let badSoFar = 0;
  const onResult = (r) => {
    keep(out, r, without);
    ran += 1;
    if (!r.ok) { badSoFar += 1; console.log(`seed ${r.seed} FAILED: ${failedUnder(r)}; the first: ${r.violations[0].split('\n')[0]}`); }
    if (ran % PROGRESS_EVERY === 0) console.log(`${ran}/${total} run, ${badSoFar} failed, ${seconds(performance.now() - started)}`);
  };
  await Promise.all(Array.from({ length: Math.min(jobs, total) }, () => work(queue, onResult, without)));
  console.log(`ran ${ran}, already done ${seeds.length - total}, in ${seconds(performance.now() - started)}`);
  const all = readResults(out);
  const results = seeds.flatMap((s) => (all.has(s) ? [all.get(s)] : []));
  console.log(summary(results, seeds.length).join('\n'));
  return results;
}

/** Prints the steps and events that never came up; false when they should have. */
function allCameUp(results, { picked, withoutMerges, without }) {
  const empty = missing(results, { withoutMerges });
  // with kinds switched off some things cannot come up, and seeds picked by hand are no sample
  const whole = !picked && results.length >= WHOLE_BATCH && !without.length;
  if (empty.length) console.log(`${whole ? 'NEVER CAME UP' : 'too few histories to expect'}: ${empty.join(', ')}`);
  return !(whole && empty.length);
}

/** The seeds the arguments name, and how they are said. */
function chosen({ seeds: file, from, count }) {
  if (file !== undefined) return { seeds: seedsIn(file), said: `of ${file}` };
  const [first, n] = [whole(from, 'from', 0), whole(count, 'count', 1)];
  return { seeds: Array.from({ length: n }, (_, i) => first + i), said: `${first} to ${first + n - 1}` };
}

/** A batch by its arguments: true when all is well. */
async function many(values, without) {
  if (!values.out) throw new Error('give --out <file.jsonl>, or --seed <n>');
  const { seeds, said } = chosen(values);
  const results = await batch({ seeds, said, jobs: whole(values.jobs, 'jobs', 1), out: values.out, without });
  const cameUp = allCameUp(results, { picked: values.seeds !== undefined, withoutMerges: values['without-merges'], without });
  if (values.against !== undefined) return compare(results, values.against) && results.length === seeds.length;
  return results.length === seeds.length && results.every((r) => r.ok) && cameUp;
}

async function single(seed, verbose, without) {
  const r = await runHistory(seed, { without });
  console.log(verbose ? report(r) : `seed ${seed}: ${r.ok ? 'ok' : `FAILED\n${r.violations.join('\n')}`}`);
  return r.ok;
}

function whole(value, name, min) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new Error(`--${name} takes a whole number of at least ${min}, not ${value}`);
  return n;
}

async function main() {
  const { values } = parseArgs({
    options: {
      from: { type: 'string', default: '1' }, count: { type: 'string', default: '100' }, jobs: { type: 'string', default: '3' },
      out: { type: 'string' }, seed: { type: 'string' }, verbose: { type: 'boolean', default: false }, worker: { type: 'boolean', default: false },
      seeds: { type: 'string' }, against: { type: 'string' }, without: { type: 'string', default: '' },
      'without-merges': { type: 'boolean', default: false },
    },
  });
  if (values.worker) return serve();
  const without = values.without.split(',').filter(Boolean);
  if (values.seed !== undefined) return finish(await single(whole(values.seed, 'seed', 0), values.verbose, without));
  return finish(await many(values, without));
}

function finish(ok) {
  process.exitCode = ok ? 0 : 1;
}

await main();
