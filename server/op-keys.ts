// Idempotency keys for ops. A client that sends an op and loses the answer (its own crash, a
// dropped connection) sends it again with the same key; the op then runs once, and the retry
// gets the first answer. Answers are kept in `ops-keys.jsonl` in the state folder, one line
// per key, appended and fsynced before the answer goes out, so they outlive a restart. Kept:
// an answer a retry of the same op would meet again, a value or a refusal (an ApiError under
// 500). Not kept, so the retry runs the op (see `isFinal`): a server error, and a refusal that
// can pass with nothing about the op changing. A crash while the op runs leaves no line, so
// its retry runs the op again.
import { appendFile, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { makeSyncDir, writeFileDurable } from './durable.ts';
import { ApiError } from './errors.ts';
import type { Log } from './log.ts';
import { sameScope, type Scope } from './state.ts';

export interface OpKeysOptions {
  state: string;
  /** What the server serves: an answer kept under another scope is not told (see unsaid). */
  scope: Scope;
  log: Log;
  /** How long a key is remembered. Default 7 days. */
  retentionMs?: number;
  /** How many keys are remembered at most, the newest kept. Default 10,000. */
  maxEntries?: number;
  now?: () => number;
}

export interface OpKeys {
  /**
   * Runs `job` once for `key`. A key already answered gives that answer (a value, or the
   * refusal thrown again) with `replayed`, and `job` does not run. `fingerprint` names the op
   * and its payload: the same key with another fingerprint is refused as `key_reused`.
   */
  once<T>(key: string, fingerprint: string, job: () => Promise<T>): Promise<{ value: T; replayed: boolean }>;
  /** Whether `key` holds an answer or an op running now. */
  has(key: string): boolean;
  close(): Promise<void>;
}

export type Answer = { value: unknown } | { refusal: { code: string; status: number; message: string; extra: Record<string, unknown> } };
interface Record_ { key: string; fp: string; at: number; answer: Answer; /** What was served when it ran. */ scope?: string }

const FILE = 'ops-keys.jsonl';
export const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

// Refusals that pass on their own: a job that ends (busy), a device write that a re-read takes
// in (stale), a page the writer saves (held), a link in .neo that is taken away (linked), a
// rebase that is cleared (rebase_in_progress, 503), and whatever stopped an import part way,
// which importing again finishes (import_stopped).
const PASSING = new Set(['busy', 'stale', 'held', 'linked', 'rebase_in_progress', 'import_stopped']);

/**
 * Whether `answer` is the op's last word, to be kept for its key. A refusal comes as an
 * ApiError, or as an op's result `{ ok: false, reason }` (pages.write, pages.edit); either
 * kind with a reason in PASSING is not.
 */
export function isFinal(answer: Answer): boolean {
  if ('refusal' in answer) return answer.refusal.status < 500 && !PASSING.has(answer.refusal.code);
  const result = (answer.value as { result?: unknown } | null)?.result as { ok?: unknown; reason?: unknown } | null | undefined;
  return !(result?.ok === false && typeof result.reason === 'string' && PASSING.has(result.reason));
}

/**
 * What is told of `answer`, kept while the server served other folders: its words can name or
 * quote a page that is no longer served. An op that ran is not run again, since that could
 * undo what came after it. Its retry is refused, so the client reads what the server holds
 * and keeps its own version aside. A refusal is told by its code alone.
 */
export function unsaid(answer: Answer): { refusal: { code: string; status: number; message: string; extra: Record<string, unknown> } } {
  if ('refusal' in answer) return { refusal: { ...answer.refusal, message: 'refused, before the folders the server serves were changed', extra: {} } };
  return { refusal: { code: 'outcome_unknown', status: 409, message: 'this ran before the folders the server serves were changed, so its answer is no longer told; read the page again', extra: {} } };
}

const reused = (key: string) => new ApiError('key_reused', 422, `idempotency key ${key} was used for a different op or payload`);

function parseLine(line: string): Record_ | null {
  try {
    const r = JSON.parse(line) as Record_;
    if (typeof r.key === 'string' && typeof r.fp === 'string' && Number.isFinite(r.at) && r.answer && typeof r.answer === 'object') return r;
  } catch { /* reported by the caller */ }
  return null;
}

export async function openOpKeys(options: OpKeysOptions): Promise<OpKeys> {
  const { log } = options;
  const retentionMs = options.retentionMs ?? 7 * 24 * 60 * 60_000;
  const maxEntries = options.maxEntries ?? 10_000;
  const now = options.now ?? Date.now;
  const file = path.join(options.state, FILE);
  const sync = makeSyncDir(log);
  /** Insertion order is age order: a key answered again is deleted and set anew. */
  const kept = new Map<string, Record_>();
  const running = new Map<string, { fp: string; done: Promise<unknown> }>();
  let lines = 0;
  let tail: Promise<unknown> = Promise.resolve();

  const expired = (r: Record_) => now() - r.at > retentionMs;
  function remember(r: Record_): void {
    kept.delete(r.key);
    kept.set(r.key, r);
    while (kept.size > maxEntries) kept.delete(kept.keys().next().value!);
  }
  async function compact(): Promise<void> {
    for (const [k, r] of kept) if (expired(r)) kept.delete(k);
    const text = [...kept.values()].map((r) => `${JSON.stringify(r)}\n`).join('');
    await writeFileDurable(file, text, sync);
    lines = kept.size;
    log('info', 'ops.keys.compacted', { keys: kept.size });
  }
  async function append(r: Record_): Promise<void> {
    const write = tail.then(async () => {
      if (lines + 1 > maxEntries * 2) { await compact(); return; }
      const handle = await open(file, 'a');
      try {
        await handle.appendFile(`${JSON.stringify(r)}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      lines += 1;
    });
    tail = write.catch(() => {});
    return write;
  }

  let text = '';
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    await appendFile(file, '');
  }
  let bad = 0;
  for (const line of text.split('\n')) {
    if (line === '') continue;
    lines += 1;
    const r = parseLine(line);
    if (r) remember(r); else bad += 1;
  }
  if (bad) log('warn', 'ops.keys.bad_lines', { file, bad });
  // At open the file is rewritten whenever it holds more than it keeps, so it never grows past twice maxEntries.
  if (lines !== kept.size || [...kept.values()].some(expired)) await compact();
  log('info', 'ops.keys.open', { keys: kept.size, retentionMs, maxEntries });

  const replay = <T>(r: Record_): { value: T; replayed: boolean } => {
    const answer = sameScope(r.scope, options.scope) ? r.answer : unsaid(r.answer);
    if ('refusal' in answer) {
      const { code, status, message, extra } = answer.refusal;
      throw new ApiError(code, status, message, { ...extra, replayed: true });
    }
    return { value: answer.value as T, replayed: true };
  };

  return {
    async once<T>(key: string, fingerprint: string, job: () => Promise<T>) {
      const inFlight = running.get(key);
      if (inFlight) {
        if (inFlight.fp !== fingerprint) throw reused(key);
        await inFlight.done.catch(() => {});
      }
      const found = kept.get(key);
      if (found && !expired(found)) {
        if (found.fp !== fingerprint) throw reused(key);
        log('info', 'ops.keys.replayed', { key });
        return replay<T>(found);
      }
      const run = (async () => {
        let answer: Answer;
        let value: T | undefined;
        let refusal: ApiError | null = null;
        try {
          value = await job();
          answer = { value };
        } catch (err) {
          if (!(err instanceof ApiError) || err.status >= 500) throw err;
          refusal = err;
          answer = { refusal: { code: err.code, status: err.status, message: err.message, extra: err.extra } };
        }
        if (!isFinal(answer)) {
          log('info', 'ops.keys.not-kept', { key, refusal: 'refusal' in answer ? answer.refusal.code : (answer.value as { result: { reason: string } }).result.reason });
          if (refusal) throw refusal;
          return value as T;
        }
        const r: Record_ = { key, fp: fingerprint, at: now(), answer, scope: options.scope.said };
        // Kept before the append, so a compaction the append sets off writes this answer too.
        remember(r);
        try {
          await append(r);
        } catch (err) {
          kept.delete(key);
          throw err;
        }
        if (refusal) throw refusal;
        return value as T;
      })();
      running.set(key, { fp: fingerprint, done: run });
      try {
        return { value: await run, replayed: false };
      } finally {
        running.delete(key);
      }
    },
    has(key) {
      const found = kept.get(key);
      return running.has(key) || (found !== undefined && !expired(found));
    },
    async close() { await tail; },
  };
}
