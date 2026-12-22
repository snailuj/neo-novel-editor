// Rules for idempotency keys on ops:
// - Key-Applies-Once: a job run under a key it has run under before is not run again; the
//   caller gets what the first run answered, refusals included, and is told it is a replay;
// - Key-Survives-Restart: a key answered before the server stopped is still answered after;
// - Key-Names-One-Op: a key sent again with a different op or payload is refused, not run;
// - Keys-Expire: a key older than the retention, or beyond the most recent maxEntries, is
//   forgotten, so the store stays bounded; a server error is not kept, so a retry runs again.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ApiError } from '../../../server/errors.ts';
import { openOpKeys, type OpKeysOptions } from '../../../server/op-keys.ts';
import { captureLog, refused } from './hoard.ts';
import { tempDir } from './history/git-support.ts';

const DAY = 24 * 60 * 60_000;

function setup(t: Parameters<typeof tempDir>[0], extra: Partial<OpKeysOptions> = {}) {
  const state = tempDir(t, 'neo-keys-');
  let now = 1_000_000;
  const clock = { now: () => now, advance: (ms: number) => { now += ms; } };
  const open = (more: Partial<OpKeysOptions> = {}) => openOpKeys({ state, log: captureLog().log, now: clock.now, ...extra, ...more });
  return { state, clock, open };
}

test('Key-Applies-Once: the second run under a key answers the first run\'s value and does not run the job', async (t) => {
  const { open } = setup(t);
  const keys = await open();
  let runs = 0;
  const job = async () => { runs += 1; return { result: runs, seq: 5 }; };
  assert.deepEqual(await keys.once('k1', 'fp', job), { value: { result: 1, seq: 5 }, replayed: false });
  assert.deepEqual(await keys.once('k1', 'fp', job), { value: { result: 1, seq: 5 }, replayed: true });
  assert.equal(runs, 1);
});

test('Key-Applies-Once: two runs under one key at the same moment run the job once', async (t) => {
  const { open } = setup(t);
  const keys = await open();
  let runs = 0;
  const job = async () => { runs += 1; await new Promise((resolve) => setTimeout(resolve, 20)); return runs; };
  const [a, b] = await Promise.all([keys.once('k', 'fp', job), keys.once('k', 'fp', job)]);
  assert.equal(runs, 1);
  assert.deepEqual([a.value, b.value], [1, 1]);
  assert.deepEqual([a.replayed, b.replayed].sort(), [false, true]);
});

test('Key-Applies-Once: a refusal is answered again as the same refusal', async (t) => {
  const { open } = setup(t);
  const keys = await open();
  let runs = 0;
  const job = async () => { runs += 1; throw new ApiError('refused', 409, 'taken', { reason: 'taken' }); };
  await refused(keys.once('k', 'fp', job), 'refused', 409);
  const again = await refused(keys.once('k', 'fp', job), 'refused', 409);
  assert.deepEqual(again.extra, { reason: 'taken', replayed: true });
  assert.equal(runs, 1);
});

test('Keys-Expire: a job that fails with a server error is not kept, so its retry runs', async (t) => {
  const { open } = setup(t);
  const keys = await open();
  let runs = 0;
  await assert.rejects(keys.once('k', 'fp', async () => { runs += 1; throw new Error('disk on fire'); }), /disk on fire/);
  assert.deepEqual(await keys.once('k', 'fp', async () => { runs += 1; return 'ok'; }), { value: 'ok', replayed: false });
  assert.equal(runs, 2);
});

test('Key-Survives-Restart: a key answered before a restart is answered after it, without running', async (t) => {
  const { open } = setup(t);
  const first = await open();
  await first.once('k', 'fp', async () => 'first');
  await first.close();
  const second = await open();
  assert.deepEqual(await second.once('k', 'fp', async () => assert.fail('ran again')), { value: 'first', replayed: true });
});

test('Key-Names-One-Op: the same key with another fingerprint is refused as key_reused and not run', async (t) => {
  const { open } = setup(t);
  const keys = await open();
  await keys.once('k', 'fp-a', async () => 'a');
  await refused(keys.once('k', 'fp-b', async () => assert.fail('ran')), 'key_reused', 422);
});

test('Keys-Expire: a key past the retention is forgotten, at open and while running', async (t) => {
  const { open, clock, state } = setup(t, { retentionMs: DAY });
  const keys = await open();
  await keys.once('old', 'fp', async () => 'old');
  clock.advance(DAY + 1);
  assert.deepEqual(await keys.once('old', 'fp', async () => 'new'), { value: 'new', replayed: false });
  await keys.once('fresh', 'fp', async () => 'fresh');
  await keys.close();
  clock.advance(DAY + 1);
  const reopened = await open();
  await reopened.close();
  assert.equal(readFileSync(path.join(state, 'ops-keys.jsonl'), 'utf8'), '', 'compaction at open dropped every expired key');
});

test('Keys-Expire: only the most recent maxEntries keys are kept, and the file is compacted', async (t) => {
  const { open, state } = setup(t, { maxEntries: 3 });
  const keys = await open();
  for (const k of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) await keys.once(k, 'fp', async () => k);
  assert.equal((await keys.once('a', 'fp', async () => 'a again')).replayed, false, 'a was dropped');
  const lines = readFileSync(path.join(state, 'ops-keys.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.ok(lines.length <= 6, `the file stays within twice maxEntries: ${lines.length} lines`);
  await keys.close();
});

test('Keys-Expire: compaction keeps the key whose answer set it off, so its retry after a restart replays', async (t) => {
  const { open } = setup(t, { maxEntries: 3 });
  const keys = await open();
  for (const k of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) await keys.once(k, 'fp', async () => k);
  await keys.close();
  const reopened = await open();
  for (const k of ['e', 'f', 'g']) {
    assert.deepEqual(await reopened.once(k, 'fp', async () => assert.fail(`${k} ran again`)), { value: k, replayed: true });
  }
});
