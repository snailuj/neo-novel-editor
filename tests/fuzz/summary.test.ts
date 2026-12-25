// The summary of a batch: its words and its classes, and the kinds that never came up, which a
// batch of 200 may not lack. The files are made up, so no history runs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { STEP_KINDS } from './lib/actions.ts';
import { missing, NEED_MERGES, type Filed } from './lib/summary.ts';
import { EVENT_KINDS } from './sync-history.ts';

const runner = fileURLToPath(new URL('../../scripts/sync-fuzz.mjs', import.meta.url));
const each = (kinds: readonly string[], n = 1) => Object.fromEntries(kinds.map((k) => [k, n]));

/** A history in which every step and event came up once. */
const history = (seed: number, over: object = {}): Filed => ({
  seed, ok: true, violations: [], ms: 10, limits: { count: 0, words: {} }, counts: { written: 5 }, kept: {},
  drawn: each(STEP_KINDS), events: each(EVENT_KINDS), struck: {}, ...over,
}) as unknown as Filed;
const histories = (n: number, over: object = {}) => Array.from({ length: n }, (_, i) => history(i + 1, over));

/** The runner on a finished file of these results. */
function summed(t: TestContext, results: Filed[], ...args: string[]) {
  const dir = mkdtempSync(path.join(tmpdir(), 'neo-fuzz-sum-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'r.jsonl');
  const text = results.map((r) => `${JSON.stringify(r)}\n`).join('');
  writeFileSync(out, text);
  const done = spawnSync(process.execPath, [runner, '--from', '1', '--count', String(results.length), '--out', out, ...args], { encoding: 'utf8', timeout: 60_000 });
  assert.match(done.stdout, new RegExp(`ran 0, already done ${results.length}`), done.stderr);
  assert.equal(readFileSync(out, 'utf8'), text, 'a finished file is left as it is');
  return { status: done.status, output: done.stdout };
}
const without = (kinds: readonly string[], gone: readonly string[]) => ({ ...each(kinds), ...each(gone, 0) });

test('a finished file prints its words, by cause, and runs nothing', (t) => {
  const { status, output } = summed(t, [
    history(1, { kept: { clashWithOther: 2, unexplained: 1 }, limits: { count: 2, words: { 'Split-Of-A-Changed-Chapter-Doubles': ['wA1b', 'wA2c'] } } }),
    history(2, { ok: false, counts: { written: 7 }, kept: { clashWithOther: 1 }, violations: ['Lost-Words step 1: wA1b', 'Doubled-Words step 1: wA2c', 'Doubled-With-Deletion-Proposed step 2: wA3d', 'Diverged step 2: x'] }),
  ]);
  for (const line of [
    'histories: 2', 'failed seed 2: Lost-Words 1, Doubled-Words 1, Doubled-With-Deletion-Proposed 1, Diverged 1', 'words written: 12', 'words lost: 1', 'words doubled: 2',
    'words kept only on a device: 4 (clashWithOther 3, unexplained 1)', 'words under known limits: 2 (Split-Of-A-Changed-Chapter-Doubles 2)',
    'class Diverged: 1 seeds, 1 violations',
  ]) assert.ok(output.split('\n').includes(line), `${line}\n${output}`);
  assert.equal(status, 1, 'a seed failed');
});

test('each failing seed is named with the count of every class it failed under, and one that did not fail is not', (t) => {
  const lost = (n: number) => Array.from({ length: n }, (_, i) => `Lost-Words step 3: wA${i}b`);
  const { output } = summed(t, [
    history(1, { ok: false, violations: ['Unlisted-Chapter step 2: x', ...lost(3), 'Unlisted-Chapter step 4: y'] }), history(2),
    history(3, { ok: false, violations: ['Stopped: the worker exited (1)', 'Logged-Problem: z'] }),
  ]);
  assert.deepEqual(output.split('\n').filter((line) => line.startsWith('failed seed')), [
    'failed seed 1: Unlisted-Chapter 2, Lost-Words 3', 'failed seed 3: Stopped 1, Logged-Problem 1',
  ]);
});

test('the histories that hit a known limit are counted by class, one with both once', (t) => {
  const [SPLIT, MERGE] = ['Split-Of-A-Changed-Chapter-Doubles', 'Merge-Of-A-Changed-Chapter-Doubles'];
  const hit = (split: string[], merge: string[]) => ({ limits: { count: split.length + merge.length, words: { [SPLIT]: split, [MERGE]: merge } } });
  const { output } = summed(t, [history(1, hit(['wA1b', 'wA2c'], [])), history(2, hit(['wA3d'], ['wA4f'])), history(3, hit([], []))]);
  assert.match(output, new RegExp(`^histories that hit a known limit: 2 \\(${SPLIT} 2, ${MERGE} 1\\)$`, 'm'));
  assert.match(summed(t, [history(1)]).output, /^histories that hit a known limit: 0$/m);
});

test('words under a known limit fail nothing', (t) => {
  const { status, output } = summed(t, [history(1, { limits: { count: 1, words: { 'Merge-Of-A-Changed-Chapter-Doubles': ['wA1b'] } } })]);
  assert.match(output, /^failed seeds: none$/m);
  assert.equal(status, 0, output);
});

test('a batch of 200 fails when a step or an event never came up, and names it; a smaller one only says so', (t) => {
  const clean = summed(t, histories(200));
  assert.equal(clean.status, 0, clean.output);
  assert.doesNotMatch(clean.output, /NEVER CAME UP/);
  const gone = { drawn: without(STEP_KINDS, ['wall']), events: without(EVENT_KINDS, ['windowMerges']) };
  const bad = summed(t, histories(200, gone));
  assert.match(bad.output, /^NEVER CAME UP: step wall, event windowMerges$/m);
  assert.equal(bad.status, 1);
  const small = summed(t, histories(199, gone));
  assert.match(small.output, /^too few histories to expect: step wall, event windowMerges$/m);
  assert.equal(small.status, 0, small.output);
});

test('a batch with no merge fails unless it was run --without-merges, which excuses nothing else', (t) => {
  const noMerges = histories(200, { events: without(EVENT_KINDS, NEED_MERGES) });
  const said = summed(t, noMerges);
  assert.match(said.output, new RegExp(`^NEVER CAME UP: ${NEED_MERGES.map((k) => `event ${k}`).join(', ')}$`, 'm'));
  assert.equal(said.status, 1);
  assert.equal(summed(t, noMerges, '--without-merges').status, 0);
  const more = summed(t, histories(200, { events: without(EVENT_KINDS, [...NEED_MERGES, 'stale']) }), '--without-merges');
  assert.match(more.output, /^NEVER CAME UP: event stale$/m);
  assert.equal(more.status, 1);
});

test('a kind the file does not even name counts as never seen, but for the ones only a script reaches', () => {
  const scripted = ['sameBaseRefusals', 'emptyThenDelete', 'emptyThenType', 'emptyThenMerge'];
  assert.deepEqual(missing([history(1, { drawn: {}, events: {} })]), [
    ...STEP_KINDS.map((k) => `step ${k}`), ...EVENT_KINDS.filter((k) => !scripted.includes(k)).map((k) => `event ${k}`),
  ]);
});
