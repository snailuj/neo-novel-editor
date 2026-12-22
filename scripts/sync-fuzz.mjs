// Runs many seeded sync histories (tests/fuzz/sync-history.ts) and keeps one JSON line per seed.
//
//   node scripts/sync-fuzz.mjs --from 1 --count 1000 --jobs 3 --out tests/fuzz/results/name.jsonl
//   node scripts/sync-fuzz.mjs --seed 42 --verbose
//
// TMPDIR=/dev/shm makes a history about a sixth faster: every write in one is fsynced.
//
// Seeds already in the out file are skipped, so a run that was cut off carries on. A failing
// seed's steps go to <name>-failures/<seed>.txt beside it. Exit 1 when any seed in range failed.
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { classCounts } from '../tests/fuzz/lib/violations.ts';
import { runHistory } from '../tests/fuzz/sync-history.ts';

const SELF = fileURLToPath(import.meta.url);
/** A worker silent for this long on one seed is stuck somewhere no step timeout reaches. */
const SEED_LIMIT_MS = 5 * 60_000;
const PROGRESS_EVERY = 100;

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

/** A worker: runs each seed it is sent and sends back the result. */
function serve() {
  process.on('message', async ({ seed }) => process.send(await runHistory(seed)));
  process.on('disconnect', () => process.exit(0));
}

/** The results already on file, by seed; a torn line is passed over, so its seed runs again. */
function readResults(out) {
  const done = new Map();
  let text = '';
  try { text = fs.readFileSync(out, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  for (const line of text.split('\n')) {
    try { const r = JSON.parse(line); done.set(r.seed, r); } catch { /* empty or torn */ }
  }
  // the next line must start on its own
  if (text !== '' && !text.endsWith('\n')) fs.appendFileSync(out, '\n');
  return done;
}

const report = (r) => [
  ...r.steps, '', `seed ${r.seed}: ${r.ok ? 'ok' : 'FAILED'} in ${seconds(r.ms)}`,
  ...r.violations.map((v) => `violation: ${v}`),
  ...Object.entries(r.limits.words).filter(([, words]) => words.length).map(([name, words]) => `known limit ${name}: ${words.join(' ')}`),
  `counts ${JSON.stringify(r.counts)}`, `kept on a device only ${JSON.stringify(r.kept)}`, `events ${JSON.stringify(r.events)}`, `struck ${JSON.stringify(r.struck)}`,
].join('\n');

/** Appends the seed's line and, when it failed, its steps. */
function keep(out, r) {
  const { steps, ...line } = r;
  fs.appendFileSync(out, `${JSON.stringify({ ...line, steps: steps.length })}\n`);
  if (r.ok) return;
  const dir = `${out.replace(/\.jsonl$/, '')}-failures`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${r.seed}.txt`), `${report(r)}\n`);
}

/** The result to file for a seed whose worker died or hung. */
const failed = (seed, why) => ({ seed, ok: false, steps: [], violations: [`Stopped: ${why}`], limits: { count: 0, words: {} }, counts: {}, kept: {}, events: {}, struck: {}, ms: 0 });

/** One worker process taking seeds off `queue` until none is left; a worker that dies or hangs is replaced. */
function work(queue, onResult) {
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
      child.send({ seed });
    };
    next();
  });
}

function addUp(results, key) {
  const total = {};
  for (const r of results) for (const [name, n] of Object.entries(r[key] ?? {})) total[name] = (total[name] ?? 0) + n;
  return total;
}

const ms = (n) => `${Math.round(n)} ms`;

function timing(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const mean = sorted.reduce((a, b) => a + b, 0) / (sorted.length || 1);
  const half = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[half] : ((sorted[half - 1] ?? 0) + (sorted[half] ?? 0)) / 2;
  return `per history: mean ${ms(mean)}, median ${ms(median)}, max ${ms(sorted.at(-1) ?? 0)}`;
}

function summarise(results, wanted) {
  const bad = results.filter((r) => !r.ok);
  console.log(`${results.length - bad.length} of ${wanted} seeds ok, ${bad.length} failed`);
  if (bad.length) console.log(`failed seeds: ${bad.map((r) => r.seed).join(' ')}`);
  console.log(`words ${JSON.stringify(addUp(results, 'counts'))}`);
  console.log(`kept on a device only ${JSON.stringify(addUp(results, 'kept'))}`);
  console.log(`events ${JSON.stringify(addUp(results, 'events'))}`);
  console.log(`struck ${JSON.stringify(addUp(results, 'struck'))}`);
  for (const [name, n] of Object.entries(classCounts(results))) console.log(`class ${name}: ${n.seeds} seeds, ${n.violations} violations`);
  console.log(timing(results.map((r) => r.ms)));
}

async function batch({ from, count, jobs, out }) {
  const started = performance.now();
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  const seeds = Array.from({ length: count }, (_, i) => from + i);
  const done = readResults(out);
  const queue = seeds.filter((s) => !done.has(s));
  const total = queue.length;
  console.log(`seeds ${from} to ${from + count - 1}: ${total} to run with ${jobs} jobs`);
  let ran = 0;
  let badSoFar = 0;
  const onResult = (r) => {
    keep(out, r);
    ran += 1;
    if (!r.ok) { badSoFar += 1; console.log(`seed ${r.seed} FAILED: ${r.violations[0].split('\n')[0]}`); }
    if (ran % PROGRESS_EVERY === 0) console.log(`${ran}/${total} run, ${badSoFar} failed, ${seconds(performance.now() - started)}`);
  };
  await Promise.all(Array.from({ length: Math.min(jobs, total) }, () => work(queue, onResult)));
  console.log(`ran ${ran}, already done ${count - total}, in ${seconds(performance.now() - started)}`);
  const all = readResults(out);
  const results = seeds.flatMap((s) => (all.has(s) ? [all.get(s)] : []));
  summarise(results, count);
  return results.length === count && results.every((r) => r.ok);
}

async function single(seed, verbose) {
  const r = await runHistory(seed);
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
    },
  });
  if (values.worker) return serve();
  if (values.seed !== undefined) return finish(await single(whole(values.seed, 'seed', 0), values.verbose));
  if (!values.out) throw new Error('give --out <file.jsonl>, or --seed <n>');
  const from = whole(values.from, 'from', 0);
  return finish(await batch({ from, count: whole(values.count, 'count', 1), jobs: whole(values.jobs, 'jobs', 1), out: values.out }));
}

function finish(ok) {
  process.exitCode = ok ? 0 : 1;
}

await main();
