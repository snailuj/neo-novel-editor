// Ops that can outrun a request run as jobs: the op answers 202 with the job, and
// `GET /v1/ops/jobs/<id>` gives its state, then its result or its error, as the hoard tool
// jobs do (hoard.ts). One job per channel runs at a time: the same ask (by its key) while
// it runs gets the running job, and a different one is refused as busy. Ended jobs are
// kept, oldest dropped first, up to `keep`.
//
// With `dir` (a folder in the server's state, outside the library), every job's record is
// written there when it starts and when it ends, so a poll after a restart still finds it.
// A job still running when the server stopped is read back as `interrupted`.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { makeSyncDir, writeFileDurable } from './durable.ts';
import { ApiError } from './errors.ts';
import type { Log } from './log.ts';
import { isFinal, unsaid } from './op-keys.ts';
import { sameScope, type Scope } from './state.ts';

export interface OpJob {
  id: string;
  channel: string;
  /** interrupted: the server stopped while it ran, so its work may be part done. */
  state: 'running' | 'done' | 'failed' | 'interrupted';
  startedAt: string;
  endedAt: string | null;
  ms: number | null;
  /** The op's result, once it is done. */
  result?: unknown;
  /** Why it failed, as the API reports an error. */
  error?: { code: string; message: string; status: number } & Record<string, unknown>;
  /** The seq when it ended. */
  seq: number | null;
  /** The Idempotency-Keys it answers, with their op's fingerprint: the one it started under first. */
  idems?: { key: string; fp: string }[];
  /** What the server served when it ran; not told to a client. */
  scope?: string;
}

export interface OpJobs {
  /**
   * A new job running `run`, or the running job for `channel` when it was asked with the
   * same `key`, which then answers `idem` too. A running job asked with another key is a 409
   * `busy` naming it.
   */
  start(channel: string, run: () => Promise<unknown>, key?: string, idem?: { key: string; fp: string }): OpJob;
  /**
   * The job that answers Idempotency-Key `key`: the newest started under it, unless that one
   * failed with a refusal that can pass on its own (op-keys' isFinal), or the server cut it
   * off; null then, and when no job has it, so the op runs. A job under `key` for another op
   * (`fp`) is a 422 `key_reused`.
   */
  forKey(key: string, fp: string): OpJob | null;
  get(id: string): OpJob;
  /** Resolves once every running job has ended and its record is written. */
  settled(): Promise<void>;
}

const ID = /^[0-9a-f-]{36}$/;
const INTERRUPTED = { code: 'interrupted', message: 'the server stopped before this job ended, so its work may be part done; ask for it again', status: 503 };

export async function openJobs(o: { scope: Scope; log: Log; seq: () => number; keep?: number; reported: (err: unknown, channel: string) => unknown; dir?: string }): Promise<OpJobs> {
  const keep = o.keep ?? 50;
  const jobs = new Map<string, OpJob>();
  const running = new Map<string, { job: OpJob; done: Promise<void>; key: string }>();
  const ended: string[] = [];
  const syncDir = makeSyncDir(o.log);
  const file = (id: string) => path.join(o.dir!, `${id}.json`);
  // Each job's writes in order; a record that cannot be written is logged, and the job goes on in memory.
  const writes = new Map<string, Promise<void>>();
  const save = (job: OpJob): Promise<void> => {
    if (!o.dir) return Promise.resolve();
    const bytes = `${JSON.stringify(job)}\n`;
    const next = (writes.get(job.id) ?? Promise.resolve()).then(() => writeFileDurable(file(job.id), bytes, syncDir)).catch((err: unknown) => {
      o.log('warn', 'ops.job.unsaved: a job record was not written, so a restart forgets it', { id: job.id, message: String(err) });
    });
    writes.set(job.id, next);
    return next;
  };
  const drop = (id: string) => {
    jobs.delete(id);
    if (!o.dir) return;
    const removed = (writes.get(id) ?? Promise.resolve()).then(() => rm(file(id), { force: true })).catch((err: unknown) => {
      o.log('warn', 'ops.job.not_removed', { id, message: String(err) });
    }).then(() => { writes.delete(id); });
    writes.set(id, removed);
  };
  /** An ended job of a server that served other folders is known as op-keys' `unsaid` tells it; its record stays as it is. */
  const told = (job: OpJob): OpJob => {
    if (sameScope(job.scope, o.scope) || job.state === 'interrupted') return job;
    const { result, error, ...rest } = job;
    const { code, message, status } = unsaid(error ? { refusal: { ...error, extra: {} } } : { value: result }).refusal;
    return { ...rest, state: 'failed', error: { code, message, status } };
  };
  const evict = (id: string) => {
    ended.push(id);
    for (const old of ended.splice(0, Math.max(0, ended.length - keep))) drop(old);
  };

  if (o.dir) {
    await mkdir(o.dir, { recursive: true });
    const found: OpJob[] = [];
    for (const name of await readdir(o.dir)) {
      if (!name.endsWith('.json') || !ID.test(name.slice(0, -5))) continue;
      try {
        found.push(JSON.parse(await readFile(path.join(o.dir, name), 'utf8')) as OpJob);
      } catch (err) {
        o.log('warn', 'ops.job.unreadable: a job record does not read, so it is left out', { file: name, message: String(err) });
      }
    }
    let interrupted = 0;
    for (const job of found) {
      if (job.state !== 'running') continue;
      Object.assign(job, { state: 'interrupted', endedAt: new Date().toISOString(), error: INTERRUPTED });
      interrupted++;
      await save(job);
    }
    found.sort((a, b) => (a.endedAt ?? '').localeCompare(b.endedAt ?? ''));
    for (const job of found) jobs.set(job.id, told(job));
    for (const job of found) evict(job.id);
    o.log('info', 'ops.jobs.open', { kept: jobs.size, interrupted });
  }

  return {
    forKey(key, fp) {
      let newest: OpJob | null = null;
      for (const job of jobs.values()) if (job.idems?.some((i) => i.key === key) && (!newest || job.startedAt >= newest.startedAt)) newest = job;
      if (!newest) return null;
      if (newest.idems!.find((i) => i.key === key)!.fp !== fp) throw new ApiError('key_reused', 422, `idempotency key ${key} was used for a different op or payload`);
      if (newest.state === 'interrupted') return null;
      if (newest.state === 'failed' && newest.error && !isFinal({ refusal: { code: newest.error.code, status: newest.error.status, message: newest.error.message, extra: {} } })) return null;
      return newest;
    },
    start(channel, run, key = '', idem) {
      const live = running.get(channel);
      if (live?.key === key) {
        if (idem && !live.job.idems?.some((i) => i.key === idem.key)) {
          live.job.idems = [...(live.job.idems ?? []), idem];
          save(live.job).catch(() => {}); // save logs its own failure
        }
        return live.job;
      }
      if (live) throw new ApiError('busy', 409, `${channel} is running another job; wait for it to end`, { job: live.job.id });
      const t0 = performance.now();
      const job: OpJob = { id: randomUUID(), channel, state: 'running', startedAt: new Date().toISOString(), endedAt: null, ms: null, seq: null, scope: o.scope.said, ...(idem ? { idems: [idem] } : {}) };
      jobs.set(job.id, job);
      save(job).catch(() => {}); // save logs its own failure
      o.log('info', 'ops.job.start', { id: job.id, channel });
      const end = (state: 'done' | 'failed') => {
        job.state = state;
        job.endedAt = new Date().toISOString();
        job.ms = Math.round(performance.now() - t0);
        job.seq = o.seq();
        running.delete(channel);
        const saved = save(job);
        evict(job.id);
        o.log(state === 'done' ? 'info' : 'warn', 'ops.job.end', { id: job.id, channel, state, ms: job.ms, seq: job.seq, ...(job.error ? { code: job.error.code } : {}) });
        return saved;
      };
      const done = Promise.resolve().then(run).then((result) => {
        job.result = result ?? null;
        return end('done');
      }, (err: unknown) => {
        const reported = o.reported(err, channel);
        if (reported instanceof ApiError) {
          job.error = { code: reported.code, message: reported.message, status: reported.status, ...reported.extra };
        } else {
          o.log('error', 'ops.job.failed', { id: job.id, channel, stack: err instanceof Error ? err.stack : String(err) });
          // its own words can name any file, so they stay in the log
          job.error = { code: 'internal', message: 'internal error', status: 500 };
        }
        return end('failed');
      });
      running.set(channel, { job, done, key });
      return job;
    },
    get(id) {
      const job = jobs.get(id);
      if (!job) throw new ApiError('not_found', 404, 'no such job');
      const { scope, ...rest } = job;
      return rest;
    },
    async settled() {
      await Promise.all([...running.values()].map((r) => r.done));
      await Promise.all(writes.values());
    },
  };
}
