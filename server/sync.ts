// Shares the clone with its remote on a timer: commit what is waiting, `pull --rebase`,
// `push`. The commit, pull and rescan run inside the tree's exclusive hold, so no client
// write or read meets a library that is half way through a pull. What the pull changed is
// re-hashed through the tree, which raises the seq, so clients see the remote's changes
// like any other. A pull that stops part way is undone before anything can read or commit
// it (recovery.ts). A rebase that conflicts is aborted before its markers can be read, and
// the clash is settled by a merge that keeps both versions (settle.ts), so the push still
// goes out. The state is `conflict` only for a clash that cannot be settled so: then nothing
// goes either way until a person merges by hand.
import path from 'node:path';
import type { Clock } from './history/checkpoints.ts';
import { systemClock } from './history/checkpoints.ts';
import { IGNORED, ignoreSpecs, libraryNames, wholeSpec } from './history/pathspec.ts';
import { GitError } from './history/runner.ts';
import type { History } from './history.ts';
import type { Log } from './log.ts';
import { rebaseInProgress as rebaseInProgressIn } from './recovery.ts';
import { settle, Unsettled, type Settled } from './settle.ts';
import type { Tree } from './tree.ts';

export type SyncState = 'ok' | 'conflict' | 'error' | 'rebase_in_progress' | 'off';
export interface SyncStatus { state: SyncState; at: string | null; message: string }

export interface SyncOptions {
  history: History;
  tree: Tree;
  /** Milliseconds between cycles; 0 turns the sync off. */
  intervalMs: number;
  log: Log;
  clock?: Clock;
  /** Each git call may take this long. Default 2 minutes: a push of a large library over a slow link. */
  gitTimeoutMs?: number;
}

export interface Sync {
  status(): SyncStatus;
  /** One cycle now. A cycle already running, or a rebase in progress, skips it. */
  runOnce(): Promise<SyncStatus>;
  /** Arms the timer. */
  start(): void;
  stop(): void;
  /** Resolves once a cycle the timer started has ended. */
  settled(): Promise<void>;
}

class Conflict extends Error {}
/** A pull that stopped part way and could not be undone: the library may hold half of it, or markers, until it is. */
class Stuck extends Error {}

/** How many blocking files a sync error names; the rest are counted. */
const LISTED = 10;

export async function openSync(options: SyncOptions): Promise<Sync> {
  const { history, tree, log } = options;
  const clock = options.clock ?? systemClock;
  const { git, repo, recovery } = history;
  const timeoutMs = options.gitTimeoutMs ?? 120_000;
  const identityEnv: Record<string, string> = history.author
    ? { GIT_COMMITTER_NAME: history.author.name, GIT_COMMITTER_EMAIL: history.author.email }
    : {};
  const run = (args: string[]) => git.run(repo.top, args, { timeoutMs, env: identityEnv });

  let current: SyncStatus = { state: 'ok', at: null, message: 'no cycle has run yet' };
  let lastKey = '';
  /** What a cycle that ran clean says: the last clash settled, so a person who looks later still hears of it. */
  let clean = 'in sync with the remote';
  const set = (state: SyncState, message: string): SyncStatus => {
    current = { state, at: new Date().toISOString(), message };
    return current;
  };
  /** The same outcome on every cycle would fill the log; it is logged when it changes. */
  const once = (key: string, write: () => void) => {
    if (key === lastKey) return;
    lastKey = key;
    write();
  };

  let origin = true;
  try {
    await git.run(repo.top, ['remote', 'get-url', 'origin']);
  } catch (err) {
    if (!(err instanceof GitError && err.kind === 'exit')) throw err;
    origin = false;
  }
  if (options.intervalMs === 0 || !origin) {
    const why = options.intervalMs === 0 ? 'the sync period is 0' : 'the clone has no origin';
    log('warn', `sync.off: ${why}, so nothing is pulled or pushed`);
    set('off', why);
    return { status: () => current, runOnce: async () => current, start() {}, stop() {}, settled: async () => {} };
  }

  const rebaseInProgress = () => rebaseInProgressIn(git, repo.top);

  /** Library paths between two commits, relative to the library; `before` null lists everything `after` holds. */
  async function changedPaths(before: string | null, after: string): Promise<string[]> {
    const spec = wholeSpec(repo);
    const { stdout } = before === null
      ? await run(['diff-tree', '--root', '-r', '--no-renames', '--no-commit-id', '--name-only', '-z', after, '--', spec])
      : await run(['diff', '--no-renames', '--name-only', '-z', before, after, '--', spec]);
    return libraryNames(repo, stdout.split('\0').filter(Boolean), (level, message, data) => log(level, message, data as Record<string, unknown>));
  }

  /**
   * Tracked files with changes the history did not commit, which `pull --rebase` refuses
   * over: outside the library, inside it and matching the ignore patterns, or inside it and
   * held back for another reason (the gate refused a librarian edit). They are the person's
   * to deal with, so they are named and never touched.
   */
  async function blockers(): Promise<{ outside: string[]; ignored: string[]; held: string[] }> {
    const changed = async (spec: string[]) => (await run(['status', '--porcelain=v1', '-z', '--untracked-files=no', '--no-renames', '--', ...spec]))
      .stdout.split('\0').filter(Boolean).map((entry) => entry.slice(3)).sort();
    const all = await changed([]);
    const inLibrary = (p: string) => repo.prefix !== '' && p.startsWith(repo.prefix);
    // The same exclude pathspecs the commits carry, so git decides what is ignored exactly as it does there.
    const notIgnored = new Set(all.some(inLibrary) ? await changed([wholeSpec(repo), ...ignoreSpecs(repo, IGNORED)]) : []);
    return {
      outside: all.filter((p) => !inLibrary(p)),
      ignored: all.filter((p) => inLibrary(p) && !notIgnored.has(p)),
      held: all.filter((p) => notIgnored.has(p)),
    };
  }

  /** Why the pull cannot run, one clause per kind of blocking file; '' when nothing blocks. */
  function blockedBy({ outside, ignored, held }: Awaited<ReturnType<typeof blockers>>): string {
    const list = (names: string[], show = (p: string) => p) => names.slice(0, LISTED).map(show).join(', ') + (names.length > LISTED ? ` and ${names.length - LISTED} more` : '');
    const why: string[] = [];
    if (outside.length) why.push(`files the server does not commit have uncommitted changes, so it cannot pull until they are committed or reverted by hand: ${list(outside)}`);
    // Committing an ignored file by hand would only block its next change, so the cure is to stop tracking it.
    if (ignored.length) why.push(`library files the history ignores are tracked and changed, so it cannot pull until each is untracked with \`git rm --cached <path>\` and committed: ${list(ignored, (p) => `git rm --cached ${p}`)}`);
    if (held.length) why.push(`library files are held back from history, for example a librarian edit the gate refused, so it cannot pull until each edit is fixed and committed or reverted: ${list(held)}`);
    return why.join('; ');
  }

  /** HEAD holds a merge no push has sent. A rebase would drop it, and with it what the merge settled. */
  const mergeWaiting = async () => (await run(['rev-list', '--merges', '-n1', 'HEAD', '--not', '--remotes=origin'])).stdout.trim() !== '';

  /** Pulls by rebase. A waiting merge rules a rebase out: then the remote's commits are still to be merged, and [] says no file is known to clash. */
  async function pull(branch: string): Promise<string[] | null> {
    // Fetched on its own first, so the marker can name where the pull goes before a file changes.
    await run(['fetch', 'origin', branch]);
    await recovery.mark((await run(['rev-parse', 'FETCH_HEAD^{commit}'])).stdout.trim());
    if (await mergeWaiting()) return [];
    await run(['pull', '--rebase', 'origin', branch]);
    return null;
  }

  /** The git that stopped part way gave its exit code: one that ran out of time may have a process still at work. */
  let gitEnded = false;
  /**
   * Puts the library back as it was before a pull or a merge that `err` ended, so no client
   * reads half of it or a conflict marker, and gives the files the rebase stopped on (null when
   * none was stopped). `err` is null for one an earlier cycle could not undo. Where that fails, the library is held and Stuck thrown; the marker stays,
   * so the next cycle or the next start tries again.
   */
  async function undo(err: unknown): Promise<string[] | null> {
    try {
      const files = await rebaseInProgress()
        ? (await run(['diff', '--name-only', '--diff-filter=U']).catch(() => ({ stdout: '' }))).stdout.split('\n').filter(Boolean) : null;
      if (err !== null) gitEnded = !(err instanceof GitError) || err.kind === 'exit';
      await recovery.recover(gitEnded);
      return files;
    } catch (undoErr) {
      // Set before the hold ends, so no read waiting on it reaches the files.
      set('rebase_in_progress', `a pull stopped part way and could not be undone (${undoErr instanceof Error ? undoErr.message : String(undoErr)}); library reads and writes are refused until it is`);
      throw new Stuck(current.message);
    }
  }

  /** Moves the clone to a merge already made, or leaves it as it was. */
  async function forward(commit: string): Promise<void> {
    await recovery.mark(commit);
    await run(['merge', '--ff-only', '-q', commit]);
    await recovery.clear();
  }

  /** Merges what the rebase could not take (`files`; null when it took everything), or throws the Conflict a person has to end. */
  async function settleClash(files: string[] | null): Promise<void> {
    if (!files) return;
    let settled: Settled;
    try {
      settled = await settle({ git, repo, author: history.author, state: path.dirname(history.pullMarker), timeoutMs, forward });
    } catch (err) {
      if (!(err instanceof Unsettled)) {
        await undo(err);
        throw err;
      }
      const named = files.length ? files : err.paths;
      throw new Conflict(`the remote and the server both changed ${named.length ? named.join(', ') : 'the same lines'}; the server's version stays until the remote's is merged by hand`, { cause: err });
    }
    const { paths, copies, server, remote, commit } = settled;
    if (!paths.length) return;
    log('warn', 'sync.clash_settled', { paths, copies, server, remote, commit });
    const count = `${paths.length} ${paths.length === 1 ? 'file' : 'files'}`;
    clean = `in sync with the remote; ${count} clashed with GitHub at ${new Date().toISOString()}, and ${copies.length ? `the other versions are in Conflicts/ (${copies.length})` : 'each was deleted on one side, so the changed version was kept'}`;
  }

  async function cycle(): Promise<void> {
    const start = performance.now();
    const branch = (await run(['symbolic-ref', '--short', 'HEAD']).catch(() => ({ stdout: '' }))).stdout.trim();
    if (!branch) throw new Error('HEAD is not on a branch, so there is nothing to pull into or push from');
    // The pull and rescan hold the tree; the push only sends commits already made, so the
    // clients write and read while it is on the wire.
    const { committed, before, head, changed } = await tree.exclusive(async (held) => {
      const committed = await history.commit('sync');
      const before = history.lastCommit();
      // After the commit above, whatever is still changed is a file the server leaves alone.
      const why = blockedBy(await blockers());
      if (why) throw new Error(why);
      let pulled = true;
      let clashed: string[] | null = null;
      try {
        clashed = await pull(branch);
        await recovery.clear();
      } catch (err) {
        clashed = await undo(err);
        if (!clashed) {
          // A remote with no such branch yet has nothing to pull; the push below creates it.
          if (!(err instanceof GitError && /couldn't find remote ref/i.test(err.stderr))) throw err;
          pulled = false;
        }
      }
      await settleClash(clashed);
      const head = (await run(['rev-parse', '--verify', '-q', 'HEAD'])).stdout.trim();
      let changed = 0;
      if (pulled && head !== before) {
        changed = await held.rescan(await changedPaths(before, head));
        history.setLastCommit(head);
      }
      return { committed, before, head, changed };
    });
    await run(['push', 'origin', `HEAD:${branch}`]);
    log('info', 'sync.cycle', { branch, committed, before, head, pulledChanges: changed, ms: Math.round(performance.now() - start) });
  }

  /**
   * Whether a rebase is in the clone. While the library is held for one, a check that fails
   * keeps the hold, since the rebase may still be there; only a check that finds none lifts it.
   */
  async function rebaseCheck(): Promise<boolean> {
    try {
      return await rebaseInProgress();
    } catch (err) {
      if (current.state !== 'rebase_in_progress') throw err;
      const message = err instanceof Error ? err.message : String(err);
      once(`check:${message}`, () => log('error', 'sync.rebase_check_failed: the hold stays until a check finds no rebase', { message }));
      return true;
    }
  }

  let running = false;
  async function runOnce(): Promise<SyncStatus> {
    if (running) {
      log('warn', 'sync.skipped: the previous cycle is still running');
      return current;
    }
    running = true;
    try {
      if (await rebaseCheck()) {
        once('rebase', () => log('warn', 'sync.skipped: a rebase is in progress in the clone, so no cycle runs until it is finished or aborted'));
        return set('rebase_in_progress', 'a rebase is in progress in the clone');
      }
      if (recovery.pending()) await tree.exclusive(() => undo(null).then(() => log('info', 'sync.undone: the pull that stopped part way is undone')));
      await cycle();
      if (lastKey !== '' && lastKey !== 'ok') log('info', 'sync.recovered: the cycle ran clean', { after: lastKey.split(':')[0] });
      lastKey = 'ok';
      return set('ok', clean);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof Stuck) {
        once(`stuck:${message}`, () => log('error', 'sync.rebase_stuck: a pull stopped part way could not be undone, its rebase aborted or its files put back', { message }));
        return current;
      }
      if (err instanceof Conflict) {
        once(`conflict:${message}`, () => log('error', 'sync.conflict', { message, why: err.cause instanceof Error ? err.cause.message : undefined }));
        return set('conflict', message);
      }
      once(`error:${message}`, () => log('error', 'sync.failed', { message }));
      return set('error', message);
    } finally {
      running = false;
    }
  }

  let timer: unknown = null;
  let inFlight: Promise<unknown> = Promise.resolve();
  const arm = () => {
    timer = clock.setTimeout(() => {
      timer = null;
      inFlight = runOnce().then(() => { if (stopped === false) arm(); });
    }, options.intervalMs);
  };
  let stopped = true;

  return {
    status: () => current,
    runOnce,
    start() {
      if (!stopped) return;
      stopped = false;
      arm();
    },
    stop() {
      stopped = true;
      clock.clearTimeout(timer);
      timer = null;
    },
    settled: async () => { await inFlight; },
  };
}
