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

/** A result as the runner files it. */
const filed = (seed: number, violations: string[], without: string[] = []) => ({ seed, ok: !violations.length, violations, limits: { count: 0, words: {} }, ms: 1, without });
const [LOST, DOUBLED] = ['Lost-Words step 4: wA1b', 'Doubled-Words step 5: wA2c'];

/** A folder with a list of seeds, and a way to file results by name in it. */
function replayIn(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'neo-fuzz-out-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (name: string) => path.join(dir, name);
  const files = (name: string, results: object[]) => { writeFileSync(at(name), results.map((r) => `${JSON.stringify(r)}\n`).join('')); return at(name); };
  const list = (text: string) => { writeFileSync(at('seeds.txt'), text); return at('seeds.txt'); };
  return { files, list };
}

test('--seeds runs the seeds a file names, one a line, and no others', (t) => {
  const { files, list } = replayIn(t);
  const out = files('r.jsonl', [filed(9, [])]);
  const { status, output } = run('--seeds', list('# found with --without undo\n3\n\n9\n3\n'), '--jobs', '2', '--without', 'undo', '--out', out);
  assert.match(output, /ran 1, already done 1/);
  const made = readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(made.map((r) => r.seed), [9, 3]);
  assert.match(output, /[12] of 2 seeds ok/);
  assert.equal(status, made.every((r) => r.ok) ? 0 : 1);
});

test('--seeds refuses a file with a line that is no seed, or with none', (t) => {
  const { files, list } = replayIn(t);
  for (const [text, why] of [['3\nabc\n', /not abc/], ['# nothing yet\n', /names no seed/]] as const) {
    const { status, output } = run('--seeds', list(text), '--out', files('r.jsonl', []));
    assert.equal(status, 1);
    assert.match(output, why);
  }
});

test('--against tells of each seed whose violation classes or counts are not what they were, and exits 1 for that alone', (t) => {
  const { files, list } = replayIn(t);
  const seeds = list('1\n2\n3\n4\n5\n');
  const out = files('new.jsonl', [filed(1, [LOST]), filed(2, []), filed(3, [LOST, LOST]), filed(4, [DOUBLED, LOST]), filed(5, [])]);
  const against = (old: object[]) => run('--seeds', seeds, '--out', out, '--against', files('old.jsonl', old));
  const told = (output: string) => output.split('\n').filter((line) => /^changed seed/.test(line));

  // the words and the steps may be others, and the order
  const same = against([filed(1, ['Lost-Words step 9: wB7d']), filed(2, []), filed(3, [LOST, LOST]), filed(4, [LOST, DOUBLED]), filed(5, []), filed(6, [LOST])]);
  assert.deepEqual(told(same.output), []);
  assert.match(same.output, /5 seeds compared, none changed/);
  assert.equal(same.status, 0, 'the seeds that fail as they did are no change');

  const other = against([filed(1, []), filed(2, [LOST]), filed(3, [LOST]), filed(4, [LOST])]);
  assert.deepEqual(told(other.output), [
    'changed seed 1: ok, now Lost-Words 1', 'changed seed 2: Lost-Words 1, now ok', 'changed seed 3: Lost-Words 1, now Lost-Words 2',
    'changed seed 4: Lost-Words 1, now Doubled-Words 1, Lost-Words 1', 'changed seed 5: not in the old results, now ok',
  ]);
  assert.equal(other.status, 1);
});

test('--against refuses old results of a seed that was run without other kinds of step: it is another history', (t) => {
  const { files, list } = replayIn(t);
  const out = files('new.jsonl', [filed(1, [], ['late'])]);
  const { status, output } = run('--seeds', list('1\n'), '--out', out, '--against', files('old.jsonl', [filed(1, [])]));
  assert.match(output, /changed seed 1: played without nothing, now without late/);
  assert.equal(status, 1);
});
