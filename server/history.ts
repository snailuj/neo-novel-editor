// The server's history: every accepted change reaches a commit once the library has been
// quiet for the idle period. The tree reports each write with its device; this module
// restarts the idle timer, and the commit that follows names every device whose writes it
// holds in a `Neo-Device` trailer. Commits run inside the tree's exclusive hold, so no
// write lands between staging and committing and the trailers are exact.
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blameChapter, blamePage, textconvCommand, type BlameLine } from './history/blame.ts';
import { Checkpoints, systemClock, type Clock } from './history/checkpoints.ts';
import { openClaims, type Claim } from './history/claims.ts';
import { creditedText } from './history/credit.ts';
import { GateRefused } from './history/gate.ts';
import { commitAll, commitText, stoppedOperation, whoFor, type Identity, type Reason, type Who } from './history/commit.ts';
import { Gate } from './history/gate.ts';
import type { Paired } from './history/layer.ts';
import { attributeLines } from './history/start.ts';
import { blobPath, libraryNames, literalSpec, type LibraryRepo } from './history/pathspec.ts';
import { createGit, GitError, type Git } from './history/runner.ts';
import { dropLeftLines, type LogEntry } from './history/vault-log.ts';
import { type ClaimWrite, currentChannel, currentDevice, recordingWrites } from './device.ts';
import { createRepoGit, topLevel } from './git.ts';
import type { HoardCheck } from './hoard-check.ts';
import type { Log } from './log.ts';
import { checkPath, TEMP_PREFIX } from './paths.ts';

export interface HistoryOptions {
  /** The hoard clone, as the tree was given it. */
  repo: string;
  /** The library's folder name in the clone. */
  library: string;
  /** The state folder; an empty hooks folder is made inside it. */
  state: string;
  /** The commit author; null takes the clone's git config, and a missing identity fails the start. */
  author: Identity | null;
  /** Who the librarian's commits are by, and whose lines blame gives to the librarian. */
  librarian: Identity;
  idleMs: number;
  log: Log;
  /** The tree's exclusive: runs a job with every write and read held. */
  exclusive<T>(job: () => Promise<T>): Promise<T>;
  /** The version the tree holds for a library path, or null: an edit's commit checks its writes still stand. */
  version?: (p: string) => string | null;
  /** Hoard's own commit check, asked of each librarian commit. */
  check?: HoardCheck;
  clock?: Clock;
  /** How long close waits for its last commit. Default 30 s. */
  closeTimeoutMs?: number;
}

export interface History {
  readonly repo: LibraryRepo;
  /** The sync writes this file just before `pull --rebase` and removes it once the pull ends. */
  readonly pullMarker: string;
  readonly git: Git;
  readonly author: Identity | null;
  /** The tree accepted a change from `device`: restarts the idle timer. */
  wrote(device: string | undefined): void;
  /**
   * One commit of the library now, or null when nothing changed. Call it only inside
   * `exclusive`. With `edit`, only its paths, as `edit.who`, naming `edit.device`.
   */
  commit(reason: Reason, edit?: { who: Who; paths: readonly string[]; device: string }): Promise<string | null>;
  /** Commits whatever the library holds uncommitted, as `recovered`. Call once the tree is open. */
  start(): Promise<void>;
  /** The newest commit the server knows of: its own, or HEAD after a pull. */
  lastCommit(): string | null;
  setLastCommit(sha: string | null): void;
  /** Resolves once no commit is running or queued. */
  drained(): Promise<void>;
  /** Stops the timer and makes one last commit, waiting at most closeTimeoutMs. */
  close(): Promise<void>;
  /** The gate every commit runs; told of the author's page saves, it gives held pages back. */
  readonly gate: Gate;
  /**
   * An edit between two commits: the pending writing as the author's, then `apply`, then
   * those of `paths` (library-relative) that the edit wrote as `as`'s. The tree is held only
   * for each commit, never while `apply` runs, so a store queue `apply` waits on can never
   * wait on the tree in turn. While the edit runs its paths are kept out of every other
   * commit, and its second commit takes a path only while the tree still holds the version
   * the edit wrote: a device's write that lands on top is left for the author's next commit.
   * The second commit names the device the edit was asked from (`asDevice`). As
   * GitLayer.around: a failed first commit refuses the edit, a failed apply still has what it
   * wrote committed, and `wrote` returning false means no second commit.
   */
  around<T>(paths: readonly string[], apply: () => Promise<T>, as?: Who, wrote?: (result: T) => boolean): Promise<Paired<T>>;
  /**
   * Keeps the paths of `writes` (library-relative, as recordingWrites fills it) out of every
   * commit without an edit until the returned release is called: for a job like an import,
   * which learns its paths as it writes them and commits them itself.
   */
  keepOut(writes: ReadonlyMap<string, unknown>): () => void;
  /**
   * Claims a librarian edit whose words are in the library, or will be, and in no commit of
   * the librarian's: the next commit of the page credits them to it. An `around` claims its own.
   */
  credit(claim: Omit<Claim, 'device' | 'channel'>): Promise<void>;
  /** HEAD of the clone, or null before the first commit. */
  head(): Promise<string | null>;
  /** Who wrote each line of a chapter or a page, as the plugin's blame. */
  blame(target: { bookId: unknown; chId: unknown } | { page: unknown }): Promise<BlameLine[]>;
  /** Of `paths`, those the gate holds out of the writer's commits. */
  held(paths: readonly string[]): string[];
  /** Gives held paths back to the writer's commits. */
  release(paths: readonly string[]): void;
  /** A library file (relative to the library) as `commit` holds it; null when it lacks it. */
  show(commit: string, rel: string): Promise<string | null>;
  /**
   * The library files under `under` that commits after `from`, up to `to`, changed, each
   * with whether any of those commits was not the librarian's. Oldest first, as GitLayer.changed.
   */
  changed(from: string, to: string, under: string): Promise<{ rel: string; byAuthor: boolean }[]>;
}

const TEXTCONV = fileURLToPath(new URL('../tools/git/neo-textconv.js', import.meta.url));

/**
 * In the state folder while the server's own `pull --rebase` runs. A rebase found at open
 * with it is one the server started and may abort; without it, the rebase is somebody's
 * hand work and is left alone.
 */
export const PULL_MARKER = 'pull-in-progress';

/** The longest wait between retries of a failed commit. */
export const RETRY_MAX_MS = 10 * 60_000;

/** A device name as a trailer value: letters, digits, dot, dash and underscore, 64 at most; else `unknown`. */
export function deviceName(raw: unknown): string {
  const cleaned = typeof raw === 'string' ? raw.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) : '';
  return cleaned === '' ? 'unknown' : cleaned;
}

/** A rebase is stopped in the clone, so the work tree may hold conflict markers. */
export async function rebaseInProgress(git: Git, top: string): Promise<boolean> {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    const { stdout } = await git.run(top, ['rev-parse', '--git-path', name]);
    if (existsSync(path.resolve(top, stdout.trim()))) return true;
  }
  return false;
}

/** A commit refused because a rebase is in progress; it is retried like any failed commit. */
export class RebaseInProgress extends Error {
  constructor() { super('a rebase is in progress in the clone, so the library is not committed until it is finished or aborted'); }
}

/** What hoard's log says of a librarian commit made now, for `device`. */
function logEntry(device: string, channel = currentChannel() ?? ''): LogEntry {
  const [operation, did] = channel.startsWith('ripple.') ? ['ripple', 'applied a proposal of Ripple\'s'] : channel === 'wiki.import' ? ['import', 'imported pages'] : ['edit', 'edited a page'];
  return { operation: operation!, text: `Neohoard's librarian ${did}, asked from ${device}.` };
}

/** The library as a folder of the clone, with the tree's temp files kept out of every commit. */
async function locate(repo: string, library: string): Promise<LibraryRepo> {
  const top = path.resolve(await topLevel(repo));
  const libraryDir = path.join(await realpath(repo), ...checkPath(library.replace(/\/+$/, '')).split('/'));
  const rel = path.relative(top, libraryDir).split(path.sep).join('/');
  if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) throw new Error(`the library ${libraryDir} is not inside the work tree ${top}`);
  return { top, prefix: rel === '' ? '' : `${rel}/`, library: libraryDir, ignore: [`${TEMP_PREFIX}*`] };
}

/** The author git would commit as, or an error that names the way to give one. */
async function configuredAuthor(git: Git, cwd: string): Promise<Identity> {
  const read = async (key: string) => {
    try {
      return (await git.run(cwd, ['config', '--get', key])).stdout.trim();
    } catch (err) {
      if (err instanceof GitError && err.kind === 'exit') return '';
      throw err;
    }
  };
  const [name, email] = [await read('user.name'), await read('user.email')];
  if (!name || !email) throw new Error('no commit author: set user.name and user.email in the hoard clone\'s git config, or give --author "Name <email>" (NEO_SERVER_AUTHOR)');
  return { name, email };
}

export async function openHistory(options: HistoryOptions): Promise<History> {
  const { log } = options;
  const hooks = path.join(options.state, 'no-hooks');
  await mkdir(hooks, { recursive: true });
  const asData = (data: unknown): Record<string, unknown> | undefined => (data !== null && typeof data === 'object' ? data as Record<string, unknown> : data === undefined ? undefined : { data });
  const gitLog = (level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown) => log(level, message, asData(data));
  const git = createGit({ hooksPath: hooks, log: gitLog });
  const repo = await locate(options.repo, options.library);
  const pullMarker = path.join(options.state, PULL_MARKER);
  // A crash mid-pull leaves the rebase stopped with markers in the library; the tree must
  // never read them, so the rebase is undone before it opens. Only the server's own: a
  // rebase begun by hand holds work that an abort would throw away.
  const ours = existsSync(pullMarker);
  if (await rebaseInProgress(git, repo.top)) {
    if (!ours) throw new Error(`a rebase is in progress in ${options.repo} that the server did not start; finish or abort the rebase, then start the server again`);
    try {
      await git.run(repo.top, ['rebase', '--abort']);
    } catch (err) {
      throw new Error(`a rebase is in progress in ${repo.top} and \`git rebase --abort\` failed (${err instanceof Error ? err.message : String(err)}); finish or abort it by hand, then start the server again`);
    }
    log('warn', 'history.rebase_aborted: a rebase left in progress was aborted, so the library is as it was before it', { top: repo.top });
  }
  if (ours) await rm(pullMarker, { force: true });
  // A missing identity must stop the server here, not at the first commit an hour later.
  const identity = options.author ?? await configuredAuthor(git, repo.top);
  // Blame tells the two apart by email, and a clone set up for the librarian's own work has theirs in its git config.
  if (identity.email.toLowerCase() === options.librarian.email.toLowerCase()) throw new Error(`the author and the librarian would both commit as ${identity.email}, so nobody could tell their lines apart: give the author with --author "Name <email>" (NEO_SERVER_AUTHOR), or in the clone's git config`);
  const left = await dropLeftLines(git, repo.top);
  if (left.length) log('info', 'history.log_lines: lines of the log whose commit was never made were removed', { lines: left });
  const gate = new Gate({ library: () => repo.library, log: gitLog });
  const heads = createRepoGit(repo.top);
  let last = await heads.head();
  /** Devices whose writes are not yet in a commit. */
  let pending = new Set<string>();
  let lastFailure = '';
  const clock = options.clock ?? systemClock;
  // A failed idle or recovered commit has no later trigger of its own: with the sync off,
  // nothing would commit the writes until the next one. The wait starts at the idle period
  // and doubles, up to RETRY_MAX_MS, and a success clears it.
  let retryMs = 0;
  let retryTimer: unknown = null;
  let closed = false;
  const clearRetry = () => {
    clock.clearTimeout(retryTimer);
    retryTimer = null;
    retryMs = 0;
  };

  const claims = await openClaims(path.join(options.state, 'librarian-claims'), gitLog);
  /** Library paths of the edits running now, with how many hold each: kept out of every other commit. */
  const editing = new Map<string, number>();
  /** The write records of jobs that commit their own files (keepOut): kept out of every other commit too. */
  const keptOut = new Set<ReadonlyMap<string, unknown>>();
  /** What HEAD holds of a library file; null when it lacks it. */
  async function show(commit: string, rel: string): Promise<string | null> {
    try {
      return (await git.run(repo.library, ['cat-file', 'blob', `${commit}:${blobPath(repo, rel)}`])).stdout;
    } catch (err) {
      if (err instanceof GitError && err.kind === 'exit') return null;
      throw err;
    }
  }

  /**
   * Commits, as the librarian's, the claimed words that wait in the pages, before a commit of
   * the author's takes the pages whole. A claim whose words are not in its page yet is kept.
   */
  async function creditClaims(leave: ReadonlySet<string>): Promise<void> {
    for (const { id, ...claim } of claims.all()) {
      // a merge is committed whole or not at all, so nothing can go before it
      if (leave.has(claim.path) || stoppedOperation(repo.top)) continue;
      const disk = await readFile(path.join(repo.library, ...claim.path.split('/')), 'utf8').catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return null;
        throw err;
      });
      const head = await show('HEAD', claim.path) ?? '';
      if (disk === null || disk === head) continue;
      // where git ends lines its own way in the work tree, HEAD's are the ones compared
      const lines = (text: string) => (head !== '' && !head.includes('\r\n') ? text.replaceAll('\r\n', '\n') : text);
      const text = creditedText(head, lines(disk), { before: lines(claim.before ?? ''), after: lines(claim.after) });
      if (text === head) continue;
      try {
        const sha = await commitText(git, repo, claim.path, text, {
          who: 'librarian', reason: 'librarian-after', librarian: options.librarian, author: options.author, gate, log: gitLog,
          trailers: [`Neo-Device: ${claim.device}`], entry: logEntry(claim.device, claim.channel), check: options.check,
        });
        if (sha) last = sha;
        log('info', 'history.credit: words of a librarian edit that waited in the page were committed as the librarian\'s', { page: claim.path, commit: sha });
      } catch (err) {
        if (!(err instanceof GateRefused)) throw err;
        log('warn', 'history.credit: a check refused the librarian\'s part of the page, so all of it is the author\'s', { page: claim.path, findings: err.findings });
      }
      await claims.drop([id]);
    }
  }

  async function commit(reason: Reason, edit?: { who: Who; paths: readonly string[]; device: string }): Promise<string | null> {
    const start = performance.now();
    if (await rebaseInProgress(git, repo.top)) throw new RebaseInProgress();
    // An edit's commit holds only its paths, so the writers' pending devices wait for the next one.
    const devices = edit ? new Set([edit.device]) : pending;
    if (!edit) pending = new Set();
    try {
      const names = devices.size ? [...devices].sort() : ['server'];
      const exclude = edit ? undefined : [...new Set([...editing.keys(), ...[...keptOut].flatMap((w) => [...w.keys()])])];
      if (exclude) await creditClaims(new Set([...exclude, ...gate.held()]));
      const made = await commitAll(git, repo, {
        who: edit?.who ?? whoFor(reason), reason, librarian: options.librarian, author: options.author, gate, log: gitLog,
        paths: edit?.paths,
        exclude,
        trailers: names.map((d) => `Neo-Device: ${d}`),
        entry: logEntry(names.join(', ')),
        check: options.check,
      });
      lastFailure = '';
      clearRetry();
      if (!made) {
        log('debug', 'history.commit', { reason, commit: null });
        return null;
      }
      last = made.commit;
      if (made.leftOut.length) log('warn', 'history.left_out: books with a repository of their own are kept out of the history', { books: made.leftOut });
      log('info', 'history.commit', { reason, commit: made.commit, files: made.files, devices: names, ms: Math.round(performance.now() - start) });
      return made.commit;
    } catch (err) {
      // The writes are still uncommitted: the next commit must name their devices.
      if (!edit) for (const d of devices) pending.add(d);
      throw err;
    }
  }

  const checkpoints = new Checkpoints({
    idleMs: options.idleMs,
    clock: options.clock,
    commit: (reason) => options.exclusive(() => commit(reason)),
    // The same failure on every pause would fill the log; it is logged when it changes.
    onError: (err, reason) => {
      const key = err instanceof GitError ? `${err.kind}:${err.stderr.trim()}` : String(err);
      if (key !== lastFailure) {
        lastFailure = key;
        if (err instanceof RebaseInProgress) log('warn', `history.commit.skipped: ${err.message}`, { reason });
        else log('error', 'history.commit.failed', { reason, message: err instanceof Error ? err.message : String(err) });
      }
      armRetry(reason);
    },
  });
  function armRetry(reason: Reason): void {
    if (closed || (reason !== 'idle' && reason !== 'recovered')) return;
    retryMs = retryMs === 0 ? options.idleMs : Math.min(retryMs * 2, RETRY_MAX_MS);
    clock.clearTimeout(retryTimer);
    const wait = retryMs;
    retryTimer = clock.setTimeout(() => {
      retryTimer = null;
      log('info', 'history.commit.retry', { reason, waitedMs: wait });
      checkpoints.now(reason);
    }, wait);
  }
  log('info', 'history.open', { top: repo.top, prefix: repo.prefix, author: identity.email, librarian: options.librarian.email, idleMs: options.idleMs, head: last });

  // Blame reads a paragraph per line; a global attributes file names paths from the clone's top.
  const attributesFile = path.join(options.state, 'blame-attributes');
  await writeFile(attributesFile, `${attributeLines(repo.prefix).join('\n')}\n`);
  const blameOptions = { librarian: options.librarian, attributesFile, textconv: textconvCommand(process.execPath, TEXTCONV), top: repo.top };

  async function around<T>(paths: readonly string[], apply: () => Promise<T>, as: Who = 'librarian', wrote: (result: T) => boolean = () => true): Promise<Paired<T>> {
    const [first, second]: [Reason, Reason] = as === 'author' ? ['page-before', 'page-rename'] : ['librarian-before', 'librarian-after'];
    const device = deviceName(currentDevice());
    const start = performance.now();
    // The pending writing on these paths, before the edit, is the author's.
    const before = await options.exclusive(() => commit(first));
    for (const p of paths) editing.set(p, (editing.get(p) ?? 0) + 1);
    const writes = new Map<string, string | null>();
    // Each page the librarian writes here is claimed until its commit is made, or its words are put back.
    const claimed = new Map<string, string[]>();
    const channel = currentChannel();
    const claim: ClaimWrite | undefined = as === 'author' ? undefined : async (p, was, after) => {
      const id = await claims.add({ path: p, before: was, after, device, channel });
      claimed.set(p, [...(claimed.get(p) ?? []), id]);
      return () => claims.drop([id]);
    };
    const letGo = (of: readonly string[]) => claims.drop(of.flatMap((p) => claimed.get(p) ?? []));
    const commitEdit = () => options.exclusive(async () => {
      const current = options.version ?? (() => undefined);
      const standing = paths.filter((p) => writes.has(p) && current(p) === writes.get(p));
      const dropped = paths.filter((p) => !standing.includes(p));
      if (dropped.length) log('info', 'history.edit: paths the edit did not write, or a device wrote over, wait for the author\'s next commit', { paths: dropped });
      if (!standing.length) return null;
      try {
        const sha = await commit(second, { who: as, paths: standing, device });
        await letGo(standing);
        return sha;
      } catch (err) {
        // refused, so whoever asked puts the page back; any other failure leaves the words waiting
        if (err instanceof GateRefused) await letGo(standing);
        throw err;
      }
    });
    try {
      let result: T;
      try {
        result = await recordingWrites(writes, apply, claim);
      } catch (err) {
        await commitEdit().catch((late: unknown) => {
          log('error', 'history.edit: the edit failed, and so did its commit', { message: String(late) });
        });
        throw err;
      }
      if (!wrote(result)) {
        log('info', 'history.edit: the edit wrote nothing, so no commit follows it', { paths, before });
        return { result, before, after: null };
      }
      const after = await commitEdit();
      log('info', 'history.edit', { as, paths, before, after, device, ms: Math.round(performance.now() - start) });
      return { result, before, after };
    } finally {
      for (const p of paths) {
        const n = (editing.get(p) ?? 1) - 1;
        if (n === 0) editing.delete(p); else editing.set(p, n);
      }
      // A device write held out while the edit ran is the author's: let the idle commit take it.
      if (pending.size) checkpoints.wrote();
    }
  }

  return {
    repo, git, author: options.author, pullMarker, gate, around,
    keepOut(writes) {
      keptOut.add(writes);
      return () => {
        if (!keptOut.delete(writes)) return;
        // A device write held out while the job ran is the author's: let the idle commit take it.
        if (pending.size) checkpoints.wrote();
      };
    },
    async credit(claim) { await claims.add({ ...claim, device: deviceName(currentDevice()), channel: currentChannel() }); },
    async head() { return heads.head(); },
    async blame(target) {
      const start = performance.now();
      const lines = 'page' in target
        ? await blamePage(git, repo.library, target.page, blameOptions)
        : await blameChapter(git, repo.library, target, blameOptions);
      log('debug', 'history.blame', { ...target, lines: lines.length, ms: Math.round(performance.now() - start) });
      return lines;
    },
    held: (paths) => { const held = new Set(gate.held()); return paths.filter((p) => held.has(p)); },
    release: (paths) => gate.release(paths),
    show,
    async changed(from, to, under) {
      const { stdout } = await git.run(repo.library, ['-c', 'core.quotepath=off', 'log', '--reverse', '--format=@@%ae', '--name-only', `${from}..${to}`, '--', literalSpec(repo, under)]);
      // Names are the top's; they are mapped one commit at a time so the author flag stays with its files.
      const files = new Map<string, boolean>();
      let byAuthor = false;
      let names: string[] = [];
      const flush = () => {
        for (const rel of libraryNames(repo, names, gitLog)) files.set(rel, (files.get(rel) ?? false) || byAuthor);
        names = [];
      };
      for (const line of stdout.split('\n')) {
        if (line.startsWith('@@')) { flush(); byAuthor = line.slice(2).trim() !== options.librarian.email; continue; }
        if (line.trim()) names.push(line);
      }
      flush();
      return [...files].map(([rel, author]) => ({ rel, byAuthor: author }));
    },
    wrote(device) {
      pending.add(deviceName(device));
      checkpoints.wrote();
    },
    commit,
    async start() {
      // A failure here (a lock left by a crash, say) is logged and retried like an idle commit.
      checkpoints.now('recovered');
      await checkpoints.drained();
    },
    lastCommit: () => last,
    setLastCommit(sha) { last = sha; },
    drained: () => checkpoints.drained(),
    async close() {
      closed = true;
      clearRetry();
      checkpoints.stop();
      checkpoints.now('close');
      const timeoutMs = options.closeTimeoutMs ?? 30_000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), timeoutMs); });
      const done = await Promise.race([checkpoints.drained().then(() => 'done' as const), late]);
      clearTimeout(timer);
      if (done === 'late') log('warn', 'history.close: the last commit was still running; it is made at the next start', { timeoutMs });
    },
  };
}
