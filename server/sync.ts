// Shares the clone with its remote on a timer: commit what is waiting, `pull --rebase`,
// `push`. The commit, pull and rescan run inside the tree's exclusive hold, so no client
// write or read meets a library that is half way through a pull. What the pull changed, and
// what was changed by hand since the last cycle, is re-hashed through the tree, which raises
// the seq, so clients see both like any other change. A rebase that conflicts is aborted before its markers can be read.
import { rm, writeFile } from 'node:fs/promises';
import type { Clock } from './history/checkpoints.ts';
import { systemClock } from './history/checkpoints.ts';
import { Discreet, toldError } from './errors.ts';
import { stoppedOperation } from './history/commit.ts';
import { IGNORED, ignoreSpecs, inLibrary, libraryNames, wholeSpecs } from './history/pathspec.ts';
import { GitError } from './history/runner.ts';
import { rebaseInProgress as rebaseInProgressIn, type History } from './history.ts';
import type { Log } from './log.ts';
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

class Conflict extends Discreet {}
/** A conflicted rebase that could not be aborted: the library may hold markers until it is gone. */
class Stuck extends Discreet {}

/** How many blocking files a sync error names; the rest are counted. */
const LISTED = 10;

/** Files the server does not serve, as a device is told of them. */
const unnamed = (n: number) => `${n} ${n === 1 ? 'file' : 'files'} the server does not serve, named in its log`;

export async function openSync(options: SyncOptions): Promise<Sync> {
  const { history, tree, log } = options;
  const clock = options.clock ?? systemClock;
  const { git, repo } = history;
  const timeoutMs = options.gitTimeoutMs ?? 120_000;
  const identityEnv: Record<string, string> = history.author
    ? { GIT_COMMITTER_NAME: history.author.name, GIT_COMMITTER_EMAIL: history.author.email }
    : {};
  const run = (args: string[]) => git.run(repo.top, args, { timeoutMs, env: identityEnv });

  let current: SyncStatus = { state: 'ok', at: null, message: 'no cycle has run yet' };
  let lastKey = '';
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
    const specs = wholeSpecs(repo);
    const { stdout } = before === null
      ? await run(['diff-tree', '--root', '-r', '--no-renames', '--no-commit-id', '--name-only', '-z', after, '--', ...specs])
      : await run(['diff', '--no-renames', '--name-only', '-z', before, after, '--', ...specs]);
    return libraryNames(repo, stdout.split('\0').filter(Boolean), (level, message, data) => log(level, message, data as Record<string, unknown>));
  }

  /**
   * Tracked files with changes the history did not commit, which `pull --rebase` refuses
   * over: outside the library, inside it and matching the ignore patterns, or inside it and
   * held back for another reason (the gate refused a librarian edit, or the file cannot be read, or something else has its
   * place). They are the person's
   * to deal with, so they are named and never touched.
   */
  async function blockers(): Promise<{ outside: string[]; ignored: string[]; held: string[] }> {
    const changed = async (spec: string[]) => (await run(['status', '--porcelain=v1', '-z', '--untracked-files=no', '--no-renames', '--', ...spec]))
      .stdout.split('\0').filter(Boolean).map((entry) => entry.slice(3)).sort();
    const all = await changed([]);
    const inside = (p: string) => inLibrary(repo, p);
    // The same exclude pathspecs the commits carry, so git decides what is ignored exactly as it does there.
    const notIgnored = new Set(all.some(inside) ? await changed([...wholeSpecs(repo), ...ignoreSpecs(repo, IGNORED)]) : []);
    return {
      outside: all.filter((p) => !inside(p)),
      ignored: all.filter((p) => inside(p) && !notIgnored.has(p)),
      held: all.filter((p) => notIgnored.has(p)),
    };
  }

  /** Why the pull cannot run, one clause per kind of blocking file; '' when nothing blocks. `named` gives the names of files that are not served, for the log alone. */
  function blockedBy({ outside, ignored, held }: Awaited<ReturnType<typeof blockers>>, named: boolean): string {
    const list = (names: string[], show = (p: string) => p) => names.slice(0, LISTED).map(show).join(', ') + (names.length > LISTED ? ` and ${names.length - LISTED} more` : '');
    const why: string[] = [];
    if (outside.length) why.push(`files the server does not commit have uncommitted changes, so it cannot pull until they are committed or reverted by hand: ${named ? list(outside) : unnamed(outside.length)}`);
    // Committing an ignored file by hand would only block its next change, so the cure is to stop tracking it.
    if (ignored.length) why.push(`library files the history ignores are tracked and changed, so it cannot pull until each is untracked with \`git rm --cached <path>\` and committed: ${list(ignored, (p) => `git rm --cached ${p}`)}`);
    if (held.length) why.push(`library files are held back from history, so it cannot pull until each is put right (a librarian edit the gate refused must be fixed and committed or reverted, and a file that cannot be read, or has a pipe, a folder or a link in its place, must be a file the server can read again): ${list(held)}`);
    return why.join('; ');
  }

  async function cycle(): Promise<void> {
    const start = performance.now();
    const branch = (await run(['symbolic-ref', '--short', 'HEAD']).catch(() => ({ stdout: '' }))).stdout.trim();
    if (!branch) throw new Error('HEAD is not on a branch, so there is nothing to pull into or push from');
    // The whole library is looked at while clients write; only what differs is looked at again in the hold.
    const differing = await tree.differing();
    // The pull and rescan hold the tree; the push only sends commits already made, so the
    // clients write and read while it is on the wire.
    const { committed, before, head, outside, changed } = await tree.exclusive(async (held) => {
      // First, so a commit or a pull that fails has still raised them. What a git command
      // stopped part way left on disk is not raised: it may be conflict markers.
      const outside = stoppedOperation(repo.top) ? 0 : await held.rescan(differing);
      const committed = await history.commit('sync');
      // The clone's own HEAD, since the history does not know of a commit or a reset made by hand.
      const before = await history.head();
      // After the commit above, whatever is still changed is a file the server leaves alone.
      const blocking = await blockers();
      const why = blockedBy(blocking, true);
      if (why) throw new Discreet(blockedBy(blocking, false), why);
      let pulled = true;
      // A rebase found at the next start with the marker is this pull's, and is aborted there.
      await writeFile(history.pullMarker, '');
      try {
        await run(['pull', '--rebase', 'origin', branch]);
        await rm(history.pullMarker, { force: true });
      } catch (err) {
        if (!(err instanceof GitError)) throw err;
        if (await rebaseInProgress()) {
          // Aborting puts the library back as it was before the pull, so no client reads conflict markers.
          const files = (await run(['diff', '--name-only', '-z', '--diff-filter=U']).catch(() => ({ stdout: '' }))).stdout.split('\0').filter(Boolean);
          try {
            await run(['rebase', '--abort']);
          } catch (abortErr) {
            // Set before the hold ends, so no read waiting on it reaches the markers. The
            // marker stays: a restart aborts the rebase as the server's own.
            const stuck = (why: string) => `the pull's rebase stopped on a conflict and \`git rebase --abort\` failed (${why}); library reads and writes are refused until it is aborted`;
            set('rebase_in_progress', stuck(toldError(abortErr)));
            throw new Stuck(current.message, stuck(abortErr instanceof Error ? abortErr.message : String(abortErr)));
          }
          await rm(history.pullMarker, { force: true });
          const both = (what: string) => `the remote and the server both changed ${what || 'the same lines'}; the server's version stays until the remote's is merged by hand`;
          const served = files.filter((p) => inLibrary(repo, p));
          throw new Conflict(both([...served, ...(files.length > served.length ? [unnamed(files.length - served.length)] : [])].join(', ')), both(files.join(', ')));
        }
        await rm(history.pullMarker, { force: true });
        // A remote with no such branch yet has nothing to pull; the push below creates it.
        if (!/couldn't find remote ref/i.test(err.stderr)) throw err;
        pulled = false;
      }
      const head = (await run(['rev-parse', '--verify', '-q', 'HEAD'])).stdout.trim();
      let changed = 0;
      if (pulled) {
        if (head !== before) changed = await held.rescan(await changedPaths(before, head));
        history.setLastCommit(head);
      }
      return { committed, before, head, outside, changed };
    });
    await run(['push', 'origin', `HEAD:${branch}`]);
    log('info', 'sync.cycle', { branch, committed, before, head, outsideChanges: outside, pulledChanges: changed, ms: Math.round(performance.now() - start) });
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
      await cycle();
      if (lastKey !== '' && lastKey !== 'ok') log('info', 'sync.recovered: the cycle ran clean', { after: lastKey.split(':')[0] });
      lastKey = 'ok';
      return set('ok', 'in sync with the remote');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof Stuck) {
        once(`stuck:${message}`, () => log('error', 'sync.rebase_stuck: a conflicted rebase could not be aborted', { message }));
        return current;
      }
      if (err instanceof Conflict) {
        once(`conflict:${message}`, () => log('error', 'sync.conflict', { message }));
        return set('conflict', err.told);
      }
      once(`error:${message}`, () => log('error', 'sync.failed', { message }));
      return set('error', toldError(err));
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
