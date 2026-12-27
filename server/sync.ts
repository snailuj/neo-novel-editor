// Shares the clone with its remote on a timer: commit what is waiting, fetch, work out the
// commit that holds both sides, move the clone to it, push. Only the move writes files: a
// fast-forward to the remote's commit, or to a merge already made in git's object store
// (settle.ts), and one that stops part way is undone (recovery.ts). All but the push runs
// inside the tree's exclusive hold, so no client write or read meets a library that is half
// way through it. What it changed, and what was changed by hand since the last cycle, is
// re-hashed through the tree, which raises the seq, so clients see both like any other change.
// The state is `conflict` only for a clash that cannot be settled: nothing is written, and
// nothing goes either way until a person merges by hand. All this needs git NEEDS or later,
// checked once at open.
import { access } from 'node:fs/promises';
import { listedPath, refuseLinks, telling, unnamed } from './clone-files.ts';
import type { Clock } from './history/checkpoints.ts';
import { systemClock } from './history/checkpoints.ts';
import { Discreet, toldError } from './errors.ts';
import { stoppedOperation } from './history/commit.ts';
import { IGNORED, ignoreSpecs, inLibrary, libraryNames, wholeSpecs } from './history/pathspec.ts';
import { GitError } from './history/runner.ts';
import { rebaseInProgress as rebaseInProgressIn, type History } from './history.ts';
import type { Log } from './log.ts';
import { foldKey } from './paths.ts';
import { settle, Unsettled, type Settled } from './settle.ts';
import type { Tree } from './tree.ts';
import { keepNotice } from './waiting-copies.ts';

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
/** The library may be half way to a new commit, and could not be put back. */
class Stuck extends Discreet {}

/** How many blocking files a sync error names; the rest are counted. */
const LISTED = 10;

/** The first git whose merge-tree takes -X, which settle.ts needs. */
const NEEDS = [2, 43];

/** A person is merging by hand, say. The commit would be refused too, in words that give the clone's place on disk. */
const inTheMiddle = (operation: string) => new Error(`a ${operation} is in progress in the clone, so nothing is committed, pulled or pushed until it is finished or aborted`);

/** What a device is told of clashes that were settled. */
function settledNote({ paths, copies, unserved, moved, renames }: Settled, at: string): string {
  const others = unserved.paths.length - moved.length;
  const kept = renames.filter((pair) => !pair.out).length;
  const where = copies.length ? `the other versions are in Conflicts/ (${copies.length})` : 'each was deleted on one side, so the changed version was kept';
  return [
    ...(paths.length ? [`${paths.length} ${paths.length === 1 ? 'file' : 'files'} clashed with GitHub at ${at}, and ${where}`] : []),
    ...(kept ? [kept === 1 ? '1 file renamed both here and on GitHub kept the name it has here' : `${kept} files renamed both here and on GitHub kept the names they have here`] : []),
    ...(moved.length ? [`${moved.length} ${moved.length === 1 ? 'page was' : 'pages were'} moved out of the served folders on GitHub and clashed at ${at}: ${moved.length === 1 ? 'it is in Conflicts/ as it was' : 'they are in Conflicts/ as they were'} here`] : []),
    ...(others ? [unnamed(others, `clashed with GitHub at ${at}, and what each side had is in the clone`)] : []),
  ].join('; ');
}

/** The files that git says it would write over though they were never added to it, from the clone's top. */
const inTheWay = (stderr: string): string[] => [...stderr.matchAll(/untracked (?:working tree )?files[^\n]*:\r?\n((?:\t[^\n]*\n?)+)/g)].flatMap(([, list]) => list!.split('\n').map((line) => line.trim()).filter(Boolean));

export async function openSync(options: SyncOptions): Promise<Sync> {
  const { history, tree, log } = options;
  const clock = options.clock ?? systemClock;
  const { git, repo, recovery } = history;
  const timeoutMs = options.gitTimeoutMs ?? 120_000;
  const run = (args: string[]) => git.run(repo.top, args, { timeoutMs });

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
  const idle = (state: SyncState, why: string): Sync => {
    set(state, why);
    return { status: () => current, runOnce: async () => current, start() {}, stop() {}, settled: async () => {} };
  };
  if (options.intervalMs === 0 || !origin) {
    const why = options.intervalMs === 0 ? 'the sync period is 0' : 'the clone has no origin';
    log('warn', `sync.off: ${why}, so nothing is pulled or pushed`);
    return idle('off', why);
  }
  const found = (await run(['version'])).stdout.replace('git version', '').trim();
  const [major, minor] = found.split('.').map(Number);
  if (!(major > NEEDS[0] || (major === NEEDS[0] && minor >= NEEDS[1]))) {
    const why = `the sync needs git ${NEEDS.join('.')} or later and found ${found}, so nothing is pulled or pushed until git is updated and the server started again`;
    log('error', 'sync.git_too_old', { message: why });
    return idle('error', why);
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
   * Tracked files with changes the history did not commit, which the move to a new commit
   * could meet: outside the library, inside it and matching the ignore patterns, or inside it
   * and held back for another reason (the gate refused a librarian edit, or the file cannot be
   * read, or something else has its place). They are the person's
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
    if (outside.length) why.push(`files the server does not commit have uncommitted changes and the pull would change them too, so it cannot pull until they are committed or reverted by hand: ${named ? list(outside) : unnamed(outside.length)}`);
    // Committing an ignored file by hand would only block its next change, so the cure is to stop tracking it.
    if (ignored.length) why.push(`library files the history ignores are tracked and changed, so it cannot pull until each is untracked with \`git rm --cached <path>\` and committed: ${list(ignored, (p) => `git rm --cached ${p}`)}`);
    if (held.length) why.push(`library files are held back from history, so it cannot pull until each is put right (a librarian edit the gate refused must be fixed and committed or reverted, and a file that cannot be read, or has a pipe, a folder or a link in its place, must be a file the server can read again): ${list(held)}`);
    return why.join('; ');
  }

  const holds = async (commit: string, other: string) => (await run(['rev-list', '-n1', other, `^${commit}`])).stdout.trim() === '';

  /**
   * Fetches, and gives the commit that holds both sides, or null when HEAD does already. No file
   * is touched. A commit the server has is never dropped: one that a force-push withdrew is merged
   * back, and an unrelated history is a Conflict. A page is withdrawn by a revert or a delete.
   */
  async function target(branch: string): Promise<Settled | null> {
    try {
      await run(['fetch', 'origin', branch]);
    } catch (err) {
      // A remote with no such branch yet has nothing to bring in; the push creates it.
      if (err instanceof GitError && /couldn't find remote ref/i.test(err.stderr)) return null;
      throw err;
    }
    const remote = (await run(['rev-parse', 'FETCH_HEAD^{commit}'])).stdout.trim();
    const server = await history.head();
    if (server && await holds(server, remote)) return null;
    if (!server || await holds(remote, server)) return { server, remote, commit: remote, paths: [], copies: [], unserved: { paths: [], copies: [] }, moved: [], renames: [] };
    try {
      return await settle({ git, repo, author: history.author, timeoutMs, server, remote });
    } catch (err) {
      if (!(err instanceof Unsettled)) throw err;
      const why = (what: string) => `the remote and the server ${what ? `both changed ${what}` : 'could not be merged'}; the server's version stays until the remote's is merged by hand`;
      throw new Conflict(why(telling(repo, err.paths)), why(err.paths.join(', ')), { cause: err });
    }
  }

  /** Undoes a move that stopped part way, or answers true when it was whole after all. Where that fails the library is held. */
  async function undo(ended: boolean): Promise<boolean> {
    try {
      return await recovery.recover(ended);
    } catch (err) {
      // Set before the hold ends, so no read waiting on it reaches the files.
      const { message, cause } = err as Error;
      const until = 'library reads and writes are refused until it is undone';
      set('rebase_in_progress', `a sync stopped part way and could not be undone (${toldError(cause ?? err)}); ${until}`);
      throw new Stuck(current.message, `${message}; ${until}`);
    }
  }

  /** The next commit would bring back a file that was deleted on the other side and is still on disk. */
  function assertGone(left: string[]): void {
    if (!left.length) return;
    const why = (names: string) => `files deleted on the other side are held open by a program on the server, so nothing is committed or synced until it closes them: ${names}`;
    throw new Discreet(why(telling(repo, left)), why(left.join(', ')));
  }

  function refuseBlocked(blocking: Awaited<ReturnType<typeof blockers>>): void {
    const why = blockedBy(blocking, true);
    if (why) throw new Discreet(blockedBy(blocking, false), why);
  }

  /**
   * Throws when the move would write or delete a file beyond a link, or one of `changed`, the files
   * outside the library with changes that nobody committed. The whole clone moves, so every path of
   * it is asked. A change by hand that the move does not meet stays as it is, staged or not.
   */
  async function assertCanMove({ server, commit }: Settled, changed: string[]): Promise<void> {
    const names = async (args: string[]) => (await run(args)).stdout.split('\0').filter(Boolean);
    const paths = await names(server ? ['diff', '--no-renames', '--name-only', '-z', server, commit] : ['ls-tree', '-r', '--name-only', '-z', commit]);
    // A link's mode is 120000.
    const kept = (await names(['ls-files', '-s', '-z'])).filter((entry) => entry.startsWith('120000 ')).map((entry) => entry.slice(entry.indexOf('\t') + 1));
    refuseLinks(repo, paths, new Set(kept));
    const met = new Set(paths.map(foldKey));
    refuseBlocked({ outside: changed.filter((p) => met.has(foldKey(p))), ignored: [], held: [] });
  }

  /** A move that git refused, in words a device may be told where the cause is known. */
  function refusal(err: unknown): unknown {
    const names = err instanceof GitError ? inTheWay(err.stderr) : [];
    if (!names.length) return err;
    const why = (what: string) => `files that git does not track are where the pull would put its own, so nothing is pulled until each is moved, deleted or committed by hand: ${what}`;
    return new Discreet(why(telling(repo, names)), why(names.join(', ')), { cause: err });
  }

  /** The changes tellLeftAlone was last given; null before the first cycle. */
  let leftAlone: string | null = null;
  /**
   * Logs the files off the list that have changes nobody committed, when they are not those of the
   * cycle before: they are on this disk alone. The first cycle adds those git does not track, a new
   * page whose folder left the list at a restart for one. Later ones do not look for them, since
   * that reads the whole clone.
   */
  async function tellLeftAlone(changed: string[]): Promise<void> {
    const loose = leftAlone === null
      ? (await run(['ls-files', '-z', '--others', '--exclude-standard', '--directory', '--no-empty-directory'])).stdout.split('\0').filter((p) => p && listedPath(repo, p.replace(/\/$/, '')) === undefined)
      : [];
    const names = [...changed, ...loose].sort();
    const now = changed.join('\0');
    if (names.length && now !== leftAlone) log('warn', 'sync.left_alone: files the server does not serve have changes that nobody committed, so they are on this disk alone', { files: names.slice(0, LISTED), count: names.length });
    leftAlone = now;
  }

  /** The one step that writes files: moves the clone to `commit`, or leaves it as it was. */
  async function move(next: Settled, changed: string[]): Promise<void> {
    const { server, remote, commit, paths, copies, unserved, moved, renames } = next;
    await assertCanMove(next, changed);
    await access(repo.library); // git would make a folder that is not there again, with what the pull changed alone in it
    await recovery.mark(commit);
    try {
      // In English, for inTheWay.
      await git.run(repo.top, ['merge', '--ff-only', '-q', commit], { timeoutMs, env: { LC_ALL: 'C' } });
    } catch (err) {
      // A git that ran out of time may have a process still at work.
      if (!await undo(!(err instanceof GitError) || err.kind === 'exit')) throw refusal(err);
    }
    if (!paths.length && !unserved.paths.length && !renames.length) return;
    log('warn', 'sync.clash_settled', { paths, copies, ...(unserved.paths.length ? { unserved, moved } : {}), ...(renames.length ? { renames } : {}), server, remote, commit });
    clean = ['in sync with the remote', settledNote(next, new Date().toISOString())].filter(Boolean).join('; ');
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
      const operation = stoppedOperation(repo.top);
      const outside = operation ? 0 : await held.rescan(differing);
      if (operation) throw inTheMiddle(operation);
      const committed = await history.commit('sync');
      // The clone's own HEAD, since the history does not know of a commit or a reset made by hand.
      const before = await history.head();
      // After the commit above, whatever is still changed is a file the server leaves alone.
      const blocking = await blockers();
      await tellLeftAlone(blocking.outside);
      refuseBlocked({ ...blocking, outside: [] });
      const next = await target(branch);
      if (next) await move(next, blocking.outside);
      const left = next ? await recovery.finish() : [];
      let head = await history.head();
      let changed = 0;
      if (head) {
        if (head !== before) changed = await held.rescan(await changedPaths(before, head));
        history.setLastCommit(head);
      }
      assertGone(left);
      if (await keepNotice({ git, top: repo.top, tree, log })) head = await history.commit('sync') ?? head;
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
      if (recovery.pending()) await tree.exclusive(async () => (await undo(false) ? assertGone(await recovery.finish()) : log('info', 'sync.undone: the sync that stopped part way is undone')));
      await cycle();
      if (lastKey !== '' && lastKey !== 'ok') log('info', 'sync.recovered: the cycle ran clean', { after: lastKey.split(':')[0] });
      lastKey = 'ok';
      return set('ok', clean);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof Stuck) {
        once(`stuck:${message}`, () => log('error', 'sync.stuck: a sync stopped part way could not be undone', { message }));
        return current;
      }
      if (err instanceof Conflict) {
        once(`conflict:${message}`, () => log('error', 'sync.conflict', { message, why: err.cause instanceof Error ? err.cause.message : undefined }));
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
