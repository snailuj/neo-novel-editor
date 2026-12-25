// Rules for the ops' jobs (server/jobs.ts):
// - One-Job-Per-Channel: asking for a channel's job while one runs gets the running job,
//   and a new one starts only after it ends;
// - Jobs-Keep-Their-End: an ended job keeps its result or its error until `keep` newer jobs
//   have ended, then it is gone (404);
// - Jobs-Outlive-A-Restart: a job's record is kept in the state folder, so after a restart a
//   poll still finds it, and a job the restart cut off reads `interrupted`, not 404.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ApiError } from '../../../server/errors.ts';
import { openJobs } from '../../../server/jobs.ts';
import { tempDir } from './history/git-support.ts';
import { captureLog } from './hoard.ts';

const jobsFor = (keep = 50, dir?: string) => openJobs({ scope: { said: 'lore', listed: false }, log: captureLog().log, seq: () => 7, keep, reported: (err) => err, ...(dir ? { dir } : {}) });

test('One-Job-Per-Channel: a second ask while a job runs gets that job', async () => {
  const jobs = await jobsFor();
  let finish!: (v: unknown) => void;
  const first = jobs.start('ripple.run', () => new Promise((resolve) => { finish = resolve; }));
  const again = jobs.start('ripple.run', async () => assert.fail('a second run started'));
  assert.equal(again.id, first.id);
  assert.equal(jobs.start('wiki.import', async () => 1).channel, 'wiki.import', 'another channel runs beside it');
  await new Promise((resolve) => setImmediate(resolve)); // the job's run starts on a later tick
  finish({ made: 1 });
  await jobs.settled();
  assert.deepEqual([jobs.get(first.id).state, jobs.get(first.id).result, jobs.get(first.id).seq], ['done', { made: 1 }, 7]);
  const next = jobs.start('ripple.run', async () => 2);
  assert.notEqual(next.id, first.id, 'a new job starts once the last has ended');
});

test('Jobs-Keep-Their-End: an error is kept as the API reports it, and old jobs go', async () => {
  const jobs = await jobsFor(1);
  const failed = jobs.start('ripple.run', async () => { throw new ApiError('bad_payload', 400, 'no'); });
  await jobs.settled();
  assert.deepEqual(jobs.get(failed.id).error, { code: 'bad_payload', message: 'no', status: 400 });
  const crashed = jobs.start('ripple.run', async () => { throw new Error('boom'); });
  await jobs.settled();
  assert.deepEqual(jobs.get(crashed.id).error, { code: 'internal', message: 'internal error', status: 500 }, 'its own words stay in the log');
  assert.throws(() => jobs.get(failed.id), (e: unknown) => e instanceof ApiError && e.status === 404);
});

test('Busy-Channel-Refuses-Another-Ask: while a job runs, a different ask on its channel is 409 busy, and the same ask gets the running job', async () => {
  const jobs = await jobsFor();
  let finish!: (v: unknown) => void;
  const first = jobs.start('wiki.import', () => new Promise((resolve) => { finish = resolve; }), 'list A');
  assert.equal(jobs.start('wiki.import', async () => assert.fail('ran twice'), 'list A').id, first.id);
  assert.throws(() => jobs.start('wiki.import', async () => assert.fail('ran beside it'), 'list B'), (e: unknown) => e instanceof ApiError && e.status === 409 && e.code === 'busy' && e.extra.job === first.id);
  await new Promise((resolve) => setImmediate(resolve));
  finish(null);
  await jobs.settled();
  assert.equal(jobs.start('wiki.import', async () => 1, 'list B').channel, 'wiki.import', 'once it ends, another ask runs');
});

test('Jobs-Outlive-A-Restart: an ended job is found after a restart, and one the restart cut off reads interrupted', async (t) => {
  const dir = tempDir(t, 'jobs-');
  const before = await jobsFor(50, dir);
  const done = before.start('ripple.run', async () => ({ made: 2 }));
  await before.settled();
  const cut = before.start('wiki.import', () => new Promise(() => {}), 'list A'); // never ends: the server stops first
  for (let i = 0; i < 200 && !existsSync(path.join(dir, `${cut.id}.json`)); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  const after = await jobsFor(50, dir);
  assert.deepEqual([after.get(done.id).state, after.get(done.id).result], ['done', { made: 2 }]);
  const seen = after.get(cut.id);
  assert.equal(seen.state, 'interrupted');
  assert.equal(seen.error?.code, 'interrupted');
  assert.ok(seen.endedAt, 'an interrupted job has ended');
  assert.equal(after.start('wiki.import', async () => 1, 'list B').channel, 'wiki.import', 'an interrupted job holds its channel no longer');
  await after.settled();
});

// Rule Job-Keys-Replay-Final-Ends: a job started under an Idempotency-Key is the answer to that
// key, running or ended, after a restart too, unless it failed with a refusal that can pass on
// its own (a stuck rebase, a stale write, a busy channel, or a restart cutting it off): then the
// key runs the op again. Another op under the same key is refused.
test('Job-Keys-Replay-Final-Ends: a key gets its job back unless the job failed in a way that passes', async (t) => {
  const dir = tempDir(t);
  const jobs = await jobsFor(50, dir);
  assert.equal(jobs.forKey('k-done', 'fp'), null, 'the baseline: an unused key has no job');
  const done = jobs.start('ripple.run', async () => 1, '', { key: 'k-done', fp: 'fp' });
  assert.equal(jobs.forKey('k-done', 'fp')?.id, done.id, 'a running job is the key\'s answer');
  await jobs.settled();
  assert.equal(jobs.forKey('k-done', 'fp')?.id, done.id, 'and so is an ended one');
  assert.throws(() => jobs.forKey('k-done', 'other'), (err: unknown) => err instanceof ApiError && err.code === 'key_reused');
  const final = jobs.start('ripple.run', async () => { throw new ApiError('bad_payload', 400, 'no'); }, '', { key: 'k-final', fp: 'fp' });
  const passing = jobs.start('wiki.import', async () => { throw new ApiError('rebase_in_progress', 503, 'stuck'); }, '', { key: 'k-pass', fp: 'fp' });
  await jobs.settled();
  assert.equal(jobs.forKey('k-final', 'fp')?.id, final.id, 'a refusal that stands is replayed');
  assert.equal(jobs.get(passing.id).state, 'failed', 'the baseline: the job failed');
  assert.equal(jobs.forKey('k-pass', 'fp'), null, 'a stuck rebase lets the key run the op again');
  const rerun = jobs.start('wiki.import', async () => 2, '', { key: 'k-pass', fp: 'fp' });
  await jobs.settled();
  assert.equal(jobs.forKey('k-pass', 'fp')?.id, rerun.id, 'the newest job under the key answers it');
  const reopened = await jobsFor(50, dir);
  assert.equal(reopened.forKey('k-done', 'fp')?.id, done.id, 'keys outlive a restart with their jobs');
});

test('Job-Keys-Replay-Final-Ends: a job a restart cut off runs again under its key', async (t) => {
  const dir = tempDir(t, 'jobs-');
  const before = await jobsFor(50, dir);
  const cut = before.start('wiki.import', () => new Promise(() => {}), 'list A', { key: 'k-cut', fp: 'fp' }); // never ends: the server stops first
  assert.equal(before.forKey('k-cut', 'fp')?.id, cut.id, 'the baseline: the running job answers its key');
  for (let i = 0; i < 200 && !existsSync(path.join(dir, `${cut.id}.json`)); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  const after = await jobsFor(50, dir);
  assert.equal(after.get(cut.id).state, 'interrupted', 'the baseline: the restart cut it off');
  assert.equal(after.forKey('k-cut', 'fp'), null, 'so its key runs the op again');
  const rerun = after.start('wiki.import', async () => 1, 'list A', { key: 'k-cut', fp: 'fp' });
  await after.settled();
  assert.equal(after.forKey('k-cut', 'fp')?.id, rerun.id);
});
