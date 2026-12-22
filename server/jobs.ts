// Ops that can outrun a request run as jobs: the op answers 202 with the job, and
// `GET /v1/ops/jobs/<id>` gives its state, then its result or its error, as the hoard tool
// jobs do (hoard.ts). One job per channel runs at a time: the same ask (by its key) while it
// runs gets the running job, and a different one is refused as busy. Finished jobs are kept, oldest dropped first, up to `keep`. Jobs live
// in memory: a restart forgets them, and a client that asks for one gets 404.
import { randomUUID } from 'node:crypto';
import { ApiError } from './errors.ts';
import type { Log } from './log.ts';

export interface OpJob {
  id: string;
  channel: string;
  state: 'running' | 'done' | 'failed';
  startedAt: string;
  endedAt: string | null;
  ms: number | null;
  /** The op's result, once it is done. */
  result?: unknown;
  /** Why it failed, as the API reports an error. */
  error?: { code: string; message: string; status: number } & Record<string, unknown>;
  /** The seq when it ended. */
  seq: number | null;
}

export interface OpJobs {
  /**
   * A new job running `run`, or the running job for `channel` when it was asked with the
   * same `key`. A running job asked with another key is a 409 `busy` naming it.
   */
  start(channel: string, run: () => Promise<unknown>, key?: string): OpJob;
  get(id: string): OpJob;
  /** Resolves once every running job has ended. */
  settled(): Promise<void>;
}

export function openJobs(o: { log: Log; seq: () => number; keep?: number; reported: (err: unknown, channel: string) => unknown }): OpJobs {
  const keep = o.keep ?? 50;
  const jobs = new Map<string, OpJob>();
  const running = new Map<string, { job: OpJob; done: Promise<void>; key: string }>();
  const ended: string[] = [];

  return {
    start(channel, run, key = '') {
      const live = running.get(channel);
      if (live?.key === key) return live.job;
      if (live) throw new ApiError('busy', 409, `${channel} is running another job; wait for it to end`, { job: live.job.id });
      const t0 = performance.now();
      const job: OpJob = { id: randomUUID(), channel, state: 'running', startedAt: new Date().toISOString(), endedAt: null, ms: null, seq: null };
      jobs.set(job.id, job);
      o.log('info', 'ops.job.start', { id: job.id, channel });
      const end = (state: 'done' | 'failed') => {
        job.state = state;
        job.endedAt = new Date().toISOString();
        job.ms = Math.round(performance.now() - t0);
        job.seq = o.seq();
        running.delete(channel);
        ended.push(job.id);
        for (const old of ended.splice(0, Math.max(0, ended.length - keep))) jobs.delete(old);
        o.log(state === 'done' ? 'info' : 'warn', 'ops.job.end', { id: job.id, channel, state, ms: job.ms, seq: job.seq, ...(job.error ? { code: job.error.code } : {}) });
      };
      const done = Promise.resolve().then(run).then((result) => {
        job.result = result ?? null;
        end('done');
      }, (err: unknown) => {
        const reported = o.reported(err, channel);
        if (reported instanceof ApiError) {
          job.error = { code: reported.code, message: reported.message, status: reported.status, ...reported.extra };
        } else {
          o.log('error', 'ops.job.failed', { id: job.id, channel, stack: err instanceof Error ? err.stack : String(err) });
          job.error = { code: 'internal', message: err instanceof Error ? err.message : String(err), status: 500 };
        }
        end('failed');
      });
      running.set(channel, { job, done, key });
      return job;
    },
    get(id) {
      const job = jobs.get(id);
      if (!job) throw new ApiError('not_found', 404, 'no such job');
      return job;
    },
    async settled() {
      await Promise.all([...running.values()].map((r) => r.done));
    },
  };
}
