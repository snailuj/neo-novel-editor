// The runner: one line per seed, a cut-off file resumed without running a seed twice.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const runner = fileURLToPath(new URL('../../scripts/sync-fuzz.mjs', import.meta.url));
const run = (...args: string[]) => runUnder({}, ...args);
const runUnder = (env: Record<string, string>, ...args: string[]) => {
  const done = spawnSync(process.execPath, [runner, ...args], { encoding: 'utf8', timeout: 90_000, env: { ...process.env, ...env } });
  return { status: done.status, output: `${done.stdout}${done.stderr}` };
};

test('a rerun over the same file runs only the seeds it lacks, torn last line included', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'neo-fuzz-out-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'r.jsonl');
  const lines = () => readFileSync(out, 'utf8').split('\n').filter(Boolean);
  const without = (made: { without: string[] }[]) => made.map((r) => r.without.join());

  const first = run('--from', '3', '--count', '2', '--jobs', '2', '--out', out);
  assert.ok(first.status === 0 || first.status === 1, first.output);
  assert.match(first.output, /ran 2, already done 0/);
  const made = lines().map((l) => JSON.parse(l));
  assert.deepEqual(made.map((r) => r.seed).sort(), [3, 4]);
  assert.ok(made.every((r) => r.steps >= 30 && r.counts.written > 0 && r.ms > 0));
  assert.deepEqual(without(made), ['', ''], 'each line says what it was run without');
  assert.equal(first.status, made.every((r) => r.ok) ? 0 : 1, 'the exit code says whether any seed failed');

  appendFileSync(out, '{"seed":5,"ok":tr');
  const second = run('--from', '3', '--count', '3', '--jobs', '2', '--without', 'free,undo', '--out', out);
  assert.ok(second.status === 0 || second.status === 1, second.output);
  assert.match(second.output, /ran 1, already done 2/);
  assert.match(second.output, /[0-3] of 3 seeds ok/);
  assert.match(second.output, /per history: mean \d+ ms, median \d+ ms, max \d+ ms/);
  assert.equal(/^class [\w-]+: \d+ seeds, \d+ violations$/m.test(second.output), second.status === 1, 'classes are listed when a seed failed');
  assert.equal(JSON.parse(lines().at(-1)!).seed, 5);
  assert.deepEqual(without([JSON.parse(lines().at(-1)!)]), ['free,undo']);
  assert.equal(lines().length, 4, 'the torn line stays on a line of its own');
});

test('a seed that fails is told of while the batch runs with the count of every class it failed under', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'neo-fuzz-out-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // the worker's results are made to fail on their way out, so the test needs no fault in the product
  const violations = ['Lost-Words step 4: wA1b', 'Unlisted-Chapter step 4: x', 'Lost-Words step 5: wA2c'];
  const fails = path.join(dir, 'fails.mjs');
  writeFileSync(fails, `const send = process.send?.bind(process); if (send) process.send = (r) => send({ ...r, ok: false, violations: ${JSON.stringify(violations)} });`);
  const { status, output } = runUnder({ NODE_OPTIONS: `--import ${pathToFileURL(fails).href}` }, '--from', '3', '--count', '1', '--jobs', '1', '--out', path.join(dir, 'r.jsonl'));
  assert.deepEqual(output.split('\n').filter((line) => /seed 3\b/.test(line)), [
    'seed 3 FAILED: Lost-Words 2, Unlisted-Chapter 1; the first: Lost-Words step 4: wA1b', 'failed seed 3: Lost-Words 2, Unlisted-Chapter 1',
  ]);
  assert.equal(status, 1);
});

test('one seed reruns in this process and prints its steps', () => {
  const one = run('--seed', '3', '--verbose');
  assert.match(one.output, /^1\. A write \[create /m);
  assert.match(one.output, one.status === 0 ? /seed 3: ok/ : /seed 3: FAILED[\s\S]*^violation: /m);
});
