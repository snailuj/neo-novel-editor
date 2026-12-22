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

const jobsFor = (keep = 50, dir?: string) => openJobs({ log: captureLog().log, seq: () => 7, keep, reported: (err) => err, ...(dir ? { dir } : {}) });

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
  assert.deepEqual(jobs.get(crashed.id).error, { code: 'internal', message: 'boom', status: 500 });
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
