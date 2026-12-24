// Shared by the ops tests: posting an op and waiting on its job, and listing a library's files.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git } from './history-support.ts';
import type { Client } from './support.ts';

/** Every file under `dir`, library-relative with forward slashes. */
export function filesUnder(dir: string, rel = ''): string[] {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const p = rel === '' ? e.name : `${rel}/${e.name}`;
    return e.isDirectory() ? filesUnder(dir, p) : [p];
  });
}

/** Posts an op; a 202 job is waited on, so either way the op's reply comes back. */
export async function opDone(client: Client, channel: string, payload: unknown): Promise<{ status: number; json: any; job: string | null }> {
  const first = await client.call('POST', `/v1/ops/${channel}`, { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } });
  if (first.status !== 202) return { status: first.status, json: first.json, job: null };
  const id = first.json.job.id as string;
  assert.equal(first.json.job.channel, channel);
  for (let i = 0; i < 500; i++) {
    const seen = await client.call('GET', `/v1/ops/jobs/${encodeURIComponent(id)}`);
    assert.equal(seen.status, 200, JSON.stringify(seen.json));
    if (seen.json.state !== 'running') return { status: seen.json.state === 'done' ? 200 : seen.json.error.status, json: seen.json.state === 'done' ? { result: seen.json.result, seq: seen.json.seq } : seen.json.error, job: id };
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`job ${id} never ended`);
}

/**
 * Makes the clone's rebase stick once `library`'s tree has taken `writes` more writes: from
 * then on the sync reports rebase_in_progress, so every write is refused with a 503, as a
 * pull's stuck rebase does. `stuck = false` lifts it.
 */
export function stuckAfter(library: { sync: { status(): any }; tree: object }, writes: number): { stuck: boolean; seen: number } {
  const state = { stuck: false, seen: 0 };
  const real = library.sync.status.bind(library.sync);
  library.sync.status = () => (state.stuck ? { ...real(), state: 'rebase_in_progress', message: 'a rebase is stuck in the clone' } : real());
  const tree = library.tree as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const name of ['put', 'remove', 'move']) {
    const fn = tree[name]!.bind(tree);
    tree[name] = async (...args: unknown[]) => {
      if (state.seen++ === writes) state.stuck = true;
      return fn(...args);
    };
  }
  return state;
}

/**
 * Leaves a merge stopped in the clone, as one that conflicts in `files` is: each holds
 * conflict markers around its words. The function returned ends it, as an abort does.
 */
export function stopMerge(repo: string, ...files: string[]): () => void {
  const head = path.join(repo, '.git', 'MERGE_HEAD');
  const before = files.map((f) => [f, readFileSync(f, 'utf8')] as const);
  writeFileSync(head, `${git(repo, 'rev-parse', 'HEAD').trim()}\n`);
  for (const [f, text] of before) writeFileSync(f, `<<<<<<< HEAD\n${text}\n=======\n<p>Theirs.</p>\n>>>>>>> side\n`);
  return () => {
    for (const [f, text] of before) writeFileSync(f, text);
    rmSync(head);
  };
}
