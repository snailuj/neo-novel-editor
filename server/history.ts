// The server's history: every accepted change reaches a commit once the library has been
// quiet for the idle period. The tree reports each write with its device; this module
// restarts the idle timer, and the commit that follows names every device whose writes it
// holds in a `Neo-Device` trailer. Commits run inside the tree's exclusive hold, so no
// write lands between staging and committing and the trailers are exact.
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blameChapter, blamePage, textconvCommand, type BlameLine } from './history/blame.ts';
import { Checkpoints, systemClock, type Clock } from './history/checkpoints.ts';
import { openClaims, type Claim, type Claims } from './history/claims.ts';
import { creditedText, lost, piecesOf, undoneText } from './history/credit.ts';
import { canCommit, checkText, commitAll, commitText, keepTracked, stoppedOperation, whoFor, type Identity, type Moved, type Reason, type Who } from './history/commit.ts';
import { Gate, GateRefused } from './history/gate.ts';
import type { Paired } from './history/layer.ts';
import { attributeLines } from './history/start.ts';
import { linkOn } from './history/links.ts';
import { blobPath, libraryNames, literalSpec, type LibraryRepo } from './history/pathspec.ts';
import { createGit, GitError, type Git } from './history/runner.ts';
import { dropLeftLines, linkedLog, type LogEntry } from './history/vault-log.ts';
import { type BeforePage, currentChannel, currentDevice, recordingWrites } from './device.ts';
import { notServed, servedIn, type Folders, type Served } from './folders.ts';
import { createRepoGit, topLevel } from './git.ts';
import { ApiError } from './errors.ts';
import type { HoardCheck } from './hoard-check.ts';
import type { Log } from './log.ts';
import { checkPath, TEMP_PREFIX } from './paths.ts';
import { createRecovery, type Recovery } from './recovery.ts';

export interface HistoryOptions {
  /** The hoard clone, as the tree was given it. */
  repo: string;
  /** The library's folder name in the clone. */
  library: string;
  /** The names at the clone's top to serve, in place of one library folder. */
  folders?: Folders;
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
  /** The tree's standing: an edit's commit holds only those of its writes that nothing has changed since. */
  standing?: (writes: Iterable<readonly [string, string | null]>) => Promise<string[]>;
  /** Writes a page through the tree, for a job that holds it. False when the disk no longer holds `over`: nothing is written. */
  write(p: string, text: string, over: string, device: string): Promise<boolean>;
  /** Hoard's own commit check, asked of each librarian commit. */
  check?: HoardCheck;
  clock?: Clock;
  /** How long close waits for its last commit. Default 30 s. */
  closeTimeoutMs?: number;
}

export interface History {
  readonly repo: LibraryRepo & { serves: Served };
  /** The file that is there while the sync moves the clone to what the remote brought. */
  readonly pullMarker: string;
  /** Writes that file, and undoes what it says was begun. */
  readonly recovery: Recovery;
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
   * wrote committed, and `wrote` returning false means no second commit. `moved` names the
   * files the edit renames: one git tracked stays tracked, whatever the clone ignores.
   */
  around<T>(paths: readonly string[], apply: () => Promise<T>, as?: Who, wrote?: (result: T) => boolean, moved?: readonly Moved[]): Promise<Paired<T>>;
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
  /**
   * Runs a device's save of a page, and notes what it takes off the page of the lines that edits the device told of took out:
   * a refused edit puts back only those, never a line someone else took off. `base`: the version the save was made on.
   */
  saving<R>(page: string, by: { device?: string; base?: string }, save: () => Promise<R>): Promise<R>;
  /** Takes back a claim this device made with `credit`: the words never came. */
  uncredit(claim: Omit<Claim, 'device' | 'channel'>): Promise<void>;
  /** HEAD of the clone, or null before the first commit. */
  head(): Promise<string | null>;
  /** Who wrote each line of a chapter or a page, as the plugin's blame. */
  blame(target: { bookId: unknown; chId: unknown } | { page: unknown }): Promise<BlameLine[]>;
  /** Of `paths`, those the gate holds out of the writer's commits. */
  held(paths: readonly string[]): string[];
  /** Gives held paths back to the writer's commits: a refused edit's, once its pages are as they were. */
  release(paths: readonly string[]): Promise<void>;
  /**
   * Takes over a refused edit's paths that were not all put back, someone having changed one
   * meanwhile. Holding such a page would keep what they wrote out of the history until a device
   * saves it. Its claim says which words are the edit's, so the next commit takes those off
   * (creditPage) and commits the rest. A file that is as HEAD has it was put back. Any other
   * without a claim stays held: nothing tells the edit's words in it from the author's.
   */
  handOver(paths: readonly string[]): Promise<void>;
  /** A library file (relative to the library) as `commit` holds it; null when it lacks it. */
  show(commit: string, rel: string): Promise<string | null>;
  /**
   * The library files under `under` that commits after `from`, up to `to`, changed, each
   * with whether any of those commits was not the librarian's. Oldest first, as GitLayer.changed.
   */
  changed(from: string, to: string, under: string): Promise<{ rel: string; byAuthor: boolean }[]>;
}

type StandingClaim = ReturnType<Claims['all']>[number];

/** Text compared without regard to how its file ends lines. */
const plain = (text: string) => text.replaceAll('\r\n', '\n');

/** Codes a read gives where no such file is, or can be. */
const NO_FILE: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG', 'EINVAL']);

const TEXTCONV = fileURLToPath(new URL('../tools/git/neo-textconv.js', import.meta.url));

/**
 * In the state folder while the sync writes what the remote brought into the clone
 * (recovery.ts). Found at open, that step stopped part way and is undone.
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

/** A commit refused because the library may be half way through a rebase or a sync; it is retried like any failed commit. */
export class RebaseInProgress extends ApiError {
  constructor(what = 'a rebase is in progress in the clone', until = 'it is finished or aborted') { super('rebase_in_progress', 503, `${what}, so the library is not committed until ${until}`); }
}

/** What hoard's log says of a librarian commit made now, for `device`. */
function logEntry(device: string, channel = currentChannel() ?? ''): LogEntry {
  const [operation, did] = channel.startsWith('ripple.') ? ['ripple', 'applied a proposal of Ripple\'s'] : channel === 'wiki.import' ? ['import', 'imported pages'] : ['edit', 'edited a page'];
  return { operation: operation!, text: `Neohoard's librarian ${did}, asked from ${device}.` };
}

/** The library as a folder of the clone or a list of names at its top, with the tree's temp files kept out of every commit. */
async function locate(repo: string, library: string, folders?: Folders): Promise<LibraryRepo & { serves: Served }> {
  const top = path.resolve(await topLevel(repo));
  const inner = folders ? [] : checkPath(library.replace(/\/+$/, '')).split('/');
  const libraryDir = path.join(await realpath(repo), ...inner);
  const rel = path.relative(top, libraryDir).split(path.sep).join('/');
  if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) throw new Error(`the library ${libraryDir} is not inside the work tree ${top}`);
  // the list's names are the top's own, and git's names are all from there
  if (folders && rel !== '') throw new Error(`--folders needs --repo to be the top of its clone, ${top}`);
  return { top, prefix: rel === '' ? '' : `${rel}/`, library: libraryDir, ignore: [`${TEMP_PREFIX}*`], serves: servedIn(libraryDir, folders), ...(folders ? { folders } : {}) };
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
  const repo = await locate(options.repo, options.library, options.folders);
  const pullMarker = path.join(options.state, PULL_MARKER);
  const recovery = createRecovery({ git, repo, marker: pullMarker, log });
  // The server begins no rebase, so one found here is somebody's hand work, which an abort would throw away.
  if (await rebaseInProgress(git, repo.top)) throw new Error(`a rebase is in progress in ${options.repo} that the server did not start; finish or abort the rebase, then start the server again`);
  // A crash while the sync wrote the library leaves files half changed, which the tree must never read.
  if (await recovery.recover(false)) await recovery.finish();
  // A missing identity must stop the server here, not at the first commit an hour later.
  const identity = options.author ?? await configuredAuthor(git, repo.top);
  // Blame tells the two apart by email, and a clone set up for the librarian's own work has theirs in its git config.
  if (identity.email.toLowerCase() === options.librarian.email.toLowerCase()) throw new Error(`the author and the librarian would both commit as ${identity.email}, so nobody could tell their lines apart: give the author with --author "Name <email>" (NEO_SERVER_AUTHOR), or in the clone's git config`);
  const link = linkedLog(repo.top);
  if (link !== null) log('warn', 'history.log_linked: no line of hoard\'s log is written, as a link leads to its folder', { link });
  const left = await dropLeftLines(git, repo.top);
  if (left.length) log('info', 'history.log_lines: lines of the log whose commit was never made were removed', { lines: left });
  const gate = new Gate({ library: () => repo.library, log: gitLog, serves: repo.serves });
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
  /** The claims of refused edits, by page, until the page is put back. */
  const refused = new Map<string, string[]>();
  /** Library paths of the edits running now, with how many hold each: kept out of every other commit. */
  const editing = new Map<string, number>();
  /** The write records of jobs that commit their own files (keepOut): kept out of every other commit too. */
  const keptOut = new Set<ReadonlyMap<string, unknown>>();
  /** A file git holds, by its version or as `commit:path`; null when it holds none. */
  async function blob(name: string): Promise<string | null> {
    try {
      return (await git.run(repo.library, ['cat-file', 'blob', name])).stdout;
    } catch (err) {
      if (err instanceof GitError && err.kind === 'exit') return null;
      throw err;
    }
  }

  /** What a commit holds of a library file; null when it lacks it, or the file is not served. */
  async function show(commit: string, rel: string): Promise<string | null> {
    if (!repo.serves(rel)) return null;
    const text = await blob(`${commit}:${blobPath(repo, rel)}`);
    // a link's blob is the name it leads to, on one line; the path may have been a link then
    if (text === null || text.includes('\n')) return text;
    return (await git.run(repo.top, ['ls-tree', commit, '--', blobPath(repo, rel)])).stdout.startsWith('120000') ? null : text;
  }

  /** Whether `rel` can never be a page's file: a folder is there, or a file stands where its folder should be. */
  async function badPage(rel: string): Promise<boolean> {
    try {
      return !(await stat(path.join(repo.library, ...rel.split('/')))).isFile();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!NO_FILE.has(code)) throw err;
      if (code !== 'ENOENT') return true;
      // Windows says ENOENT too where a parent is a file
      const parent = path.posix.dirname(rel);
      if (parent === '.') return false;
      const above = await stat(path.join(repo.library, ...parent.split('/'))).catch(() => null);
      return above ? !above.isDirectory() : badPage(parent);
    }
  }

  /** What the library's file holds; null where there is none, where no file of that name can be, or where a link leads to it, which git keeps as a link. */
  async function onDisk(rel: string): Promise<string | null> {
    try {
      if (linkOn(repo.library, rel) !== null) return null;
      return await readFile(path.join(repo.library, ...rel.split('/')), 'utf8');
    } catch (err) {
      if (NO_FILE.has((err as NodeJS.ErrnoException).code ?? '')) return null;
      throw err;
    }
  }

  /**
   * Commits what waits in one page with claims on it: first the page as the writer has it, as
   * theirs, then each librarian edit, as the librarian's. An edit a check refuses is put back,
   * with any later one made on its words, so a line of the author's that it replaced is on the
   * page again. True when the check could not run, or
   * the page was changed while it did: the page must wait for the rest.
   */
  async function creditPage(page: string, claimed: readonly StandingClaim[], reason: Reason, devices: readonly string[]): Promise<boolean> {
    const raw = await onDisk(page);
    const head = await show('HEAD', page);
    // Nothing of these is in the page. One that a save has taken lines off for has been there; another may still come.
    const absent = async (none: readonly StandingClaim[]) => {
      await claims.drop(none.filter((c) => c.sent?.took?.length).map((c) => c.id));
      await claims.lapse(none.filter((c) => !c.sent?.took?.length).map((c) => c.id));
    };
    const lapse = () => absent(claimed).then(() => false);
    if (raw === null || raw === head) return lapse();
    // where git ends lines its own way in the work tree, HEAD's are the ones compared
    const lines = (text: string) => (head !== null && !head.includes('\r\n') ? text.replaceAll('\r\n', '\n') : text);
    const disk = lines(raw);
    const commitPage = async (text: string, claim?: StandingClaim) => {
      const sha = await commitText(git, repo, page, text, {
        who: claim ? 'librarian' : 'author', reason: claim ? 'librarian-after' : reason, librarian: options.librarian, author: options.author, gate, log: gitLog,
        trailers: (claim ? [claim.device] : devices).map((d) => `Neo-Device: ${d}`),
        entry: claim && logEntry(claim.device, claim.channel), check: options.check,
      });
      if (sha) last = sha;
      log('info', 'history.credit: words that waited in a page with a librarian edit were committed', { page, as: claim ? 'librarian' : 'author', commit: sha });
    };
    const edits = claimed.filter((c) => c.before !== null).map((c) => ({ ...c, before: lines(c.before!), after: lines(c.after) }));
    const makes = claimed.filter((c) => c.before === null);
    if (head !== null) await claims.drop(makes.map((c) => c.id)); // the page is in the history, so its making is
    let base = head ?? '';
    for (const claim of head === null ? makes : []) {
      const text = creditedText('', disk, { before: '', after: claim.after });
      if (text === '') continue;
      try {
        await commitPage(text, claim);
      } catch (err) {
        if (!(err instanceof GateRefused)) throw err;
        if (err.unrun) return true;
        // nothing of the author's was there to put back
        log('warn', 'history.credit: a check refused a page the librarian made, so all of it is the author\'s', { page, findings: err.findings });
        await claims.drop(claimed.map((c) => c.id));
        return false;
      }
      await claims.drop([claim.id]);
      base = text;
    }

    // The page without the last edit, without the last two, and so on: each edit's own change is between two of them.
    let texts = [disk];
    // A line goes back once, whichever device's save took it off. One the server never had was typed on the device that sent the edit.
    const took = edits.flatMap((c) => c.sent?.took ?? []);
    const mayReturn = ({ sent }: StandingClaim) => {
      if (!sent || sent.stood !== undefined) return undefined;
      return (piece: string) => {
        const at = took.indexOf(plain(piece));
        if (at !== -1) took.splice(at, 1);
        return at !== -1 || !sent.known?.includes(plain(piece));
      };
    };
    for (const claim of edits.toReversed()) texts.unshift(undoneText(texts[0]!, base, claim, mayReturn(claim)));
    if (texts[0] === disk) return lapse();
    if (texts[0] !== base) await commitPage(texts[0]!);
    let stands = raw;
    for (const [i, claim] of edits.entries()) {
      if (texts[i + 1] === texts[i]) { await absent([claim]); continue; }
      try {
        await commitPage(texts[i + 1]!, claim);
      } catch (err) {
        if (!(err instanceof GateRefused)) throw err;
        if (err.unrun) return true;
        const without = [...texts.slice(0, i + 1), texts[i]!];
        for (let j = i + 1; j < edits.length; j++) without.push(texts[j + 1] === texts[j] ? without[j]! : creditedText(without[j]!, texts[j + 1]!, edits[j]!));
        const off = edits.filter((_, j) => j > i && texts[j + 1] !== texts[j] && without[j + 1] === without[j]);
        const text = without.at(-1)!;
        const was = texts.at(-1)!;
        texts = without;
        // The page first: a stop before the claim is dropped finds nothing of the edit left, and one before the page is written tries again.
        if (text !== was) {
          const bytes = disk === raw ? text : text.replaceAll('\n', '\r\n');
          // the checks take seconds, and the tree's hold stops no other program: words typed meanwhile are not written over
          if (!await options.write(page, bytes, stands, claim.device)) {
            log('info', 'history.credit: the page was changed before the edit could be taken off it, so it waits for the next commit', { page });
            return true;
          }
          if (await onDisk(page) !== bytes) throw new Error(`${page} does not hold what was put back in it, so it is not committed`);
          stands = bytes;
        }
        const kept = await claims.setAside([claim, ...off].map((c) => c.id));
        log('warn', 'history.credit: a check refused a librarian edit accepted away from the server, so it was taken off the page, the lines it replaced were put back, and it is kept in the state folder', { page, edits: 1 + off.length, kept, findings: err.findings });
        continue;
      }
      await claims.drop([claim.id]);
    }
    return false;
  }

  /** Commits, page by page, the librarian's words that wait in the library, before a commit of the author's takes the pages whole. */
  async function creditClaims(leave: ReadonlySet<string>, reason: Reason, devices: readonly string[]): Promise<void> {
    const waiting = new Set<string>();
    // a merge is committed whole or not at all, so nothing can go before it
    const stopped = stoppedOperation(repo.top) !== undefined;
    // an edit whose device has saved nothing since is not in the library
    const { coming = [], here = [] } = Object.groupBy(claims.all(), (c) => (c.sent && Object.keys(c.sent).length === 0 ? 'coming' : 'here'));
    await claims.lapse(coming.map((c) => c.id));
    for (const [page, claimed] of Map.groupBy(here, (c) => c.path)) {
      if (leave.has(page)) { if (gate.waiting().has(page)) waiting.add(page); continue; }
      // it may have been claimed under another list, or never be committed at all
      if (!await canCommit(git, repo, page)) { await claims.lapse(claimed.map((c) => c.id)); continue; }
      if (stopped ? await onDisk(page) !== await show('HEAD', page) : await creditPage(page, claimed, reason, devices)) waiting.add(page);
    }
    gate.setWaiting(waiting);
  }

  /** Refuses a commit of a library that a rebase or a sync may have left half way. */
  async function assertWhole(): Promise<void> {
    if (await rebaseInProgress(git, repo.top)) throw new RebaseInProgress();
    if (recovery.pending()) throw new RebaseInProgress('a sync stopped part way in the clone', 'it is undone');
  }

  async function commit(reason: Reason, edit?: { who: Who; paths: readonly string[]; device: string }): Promise<string | null> {
    const start = performance.now();
    await assertWhole();
    // An edit's commit holds only its paths, so the writers' pending devices wait for the next one.
    const devices = edit ? new Set([edit.device]) : pending;
    if (!edit) pending = new Set();
    try {
      const names = devices.size ? [...devices].sort() : ['server'];
      const exclude = edit ? undefined : [...new Set([...editing.keys(), ...[...keptOut].flatMap((w) => [...w.keys()])])];
      if (exclude) await creditClaims(new Set([...exclude, ...gate.refused()]), reason, names);
      const made = await commitAll(git, repo, {
        who: edit?.who ?? whoFor(reason), reason, librarian: options.librarian, author: options.author, gate, log: gitLog,
        paths: edit?.paths,
        exclude,
        trailers: names.map((d) => `Neo-Device: ${d}`),
        entry: logEntry(names.join(', ')),
        check: options.check,
      });
      lastFailure = '';
      if (!gate.waiting().size) clearRetry();
      else if (!edit) armRetry('idle');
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

  async function around<T>(paths: readonly string[], apply: () => Promise<T>, as: Who = 'librarian', wrote: (result: T) => boolean = () => true, moved?: readonly Moved[]): Promise<Paired<T>> {
    const [first, second]: [Reason, Reason] = as === 'author' ? ['page-before', 'page-rename'] : ['librarian-before', 'librarian-after'];
    const device = deviceName(currentDevice());
    const start = performance.now();
    // The pending writing on these paths, before the edit, is the author's.
    const before = await options.exclusive(() => commit(first));
    // The edit's commit would take the waiting words with it, as whoever makes it.
    const waits = paths.filter((p) => gate.waiting().has(p));
    if (waits.length) throw new ApiError('busy', 409, `hoard's check has yet to judge an earlier librarian edit of ${waits.join(', ')}; try again when it has`);
    for (const p of paths) editing.set(p, (editing.get(p) ?? 0) + 1);
    const writes = new Map<string, string | null>();
    // A page is checked before the librarian writes it, so a refused text is never on it. The
    // commit is checked too: it holds the edit's other files, and HEAD may have moved. Each page
    // it writes is claimed until its commit is made, or its words are put back.
    const claimed = new Map<string, string[]>();
    const channel = currentChannel();
    const beforeWrite: BeforePage | undefined = as === 'author' ? undefined : async (p, was, text) => {
      await options.exclusive(() => checkText(git, repo, p, text, {
        who: as, reason: second, librarian: options.librarian, author: options.author, gate, log: gitLog,
        trailers: [`Neo-Device: ${device}`], entry: logEntry(device), check: options.check,
      }));
      if (was === undefined) return async () => {};
      const id = await claims.add({ path: p, before: was, after: text, device, channel });
      claimed.set(p, [...(claimed.get(p) ?? []), id]);
      return () => claims.drop([id]);
    };
    const letGo = (of: readonly string[]) => claims.drop(of.flatMap((p) => claimed.get(p) ?? []));
    const commitEdit = () => options.exclusive(async () => {
      await keepTracked(git, repo, moved, gitLog);
      const standing = await options.standing?.([...writes].filter(([p]) => paths.includes(p))) ?? [];
      const dropped = paths.filter((p) => !standing.includes(p));
      if (dropped.length) log('info', 'history.edit: paths the edit did not write, or something else wrote over, wait for the author\'s next commit', { paths: dropped });
      if (!standing.length) return null;
      try {
        const sha = await commit(second, { who: as, paths: standing, device });
        await letGo(standing);
        return sha;
      } catch (err) {
        // Refused: whoever asked puts the page back, and its claims go with `release`. Any other failure leaves the words waiting.
        if (err instanceof GateRefused) for (const p of standing) refused.set(p, [...(refused.get(p) ?? []), ...(claimed.get(p) ?? [])]);
        throw err;
      }
    });
    try {
      let result: T;
      try {
        result = await recordingWrites(writes, apply, beforeWrite);
      } catch (err) {
        // The page was not written. What the edit wrote before it is held until whoever asked has put it back.
        if (err instanceof GateRefused) gate.refuse(paths.filter((p) => writes.has(p)), err.findings);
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
    repo, git, author: options.author, pullMarker, recovery, gate, around,
    keepOut(writes) {
      keptOut.add(writes);
      return () => {
        if (!keptOut.delete(writes)) return;
        // A device write held out while the job ran is the author's: let the idle commit take it.
        if (pending.size) checkpoints.wrote();
      };
    },
    async credit(claim) {
      // first, as what follows says whether a file is there
      if (!repo.serves(claim.path)) throw notServed(claim.path);
      if (await badPage(claim.path)) throw new ApiError('bad_path', 400, `no page can be at ${JSON.stringify(claim.path)}`);
      await claims.add({ ...claim, device: deviceName(currentDevice()), channel: currentChannel(), sent: {} });
    },
    async saving(page, { device, base }, save) {
      // a page told of under another list is not read: its save is refused
      const told = () => (repo.serves(page) ? claims.all().filter((c) => c.path === page && c.device === deviceName(device) && c.sent) : []);
      if (!told().length) return save();
      // held, so that no other write or commit comes between the save and the note of it
      return options.exclusive(async () => {
        const was = plain(await onDisk(page) ?? '');
        const edits = told();
        // noted first: a stop before the end leaves the edit on a page that may hold it
        for (const c of edits) await claims.mark(c.id, { stood: was, ...c.sent });
        let saved = false;
        try {
          const answer = await save();
          saved = true;
          return answer;
        } finally {
          const now = plain(await onDisk(page) ?? '');
          const on = base === undefined ? '' : plain((/^[0-9a-f]{40,64}$/.test(base) ? await blob(base) : null) ?? was);
          const had = new Set([on, was, now].flatMap(piecesOf));
          for (const { id, before, after, sent } of edits) {
            const { took = [], known = [], stood = was } = sent!;
            const out = lost(plain(before ?? ''), plain(after));
            const gone = new Set(lost(stood, now));
            await claims.mark(id, saved || now !== was ? { took: [...took, ...out.filter((p) => gone.has(p))], known: [...new Set([...known, ...out.filter((p) => had.has(p))])] } : sent!);
          }
        }
      });
    },
    async uncredit(claim) {
      if (!repo.serves(claim.path)) throw notServed(claim.path);
      // held, as a commit under way may be using it
      const held = await options.exclusive(() => claims.withdraw({ ...claim, device: deviceName(currentDevice()) }));
      log('info', 'history.uncredit: the page with a librarian edit in it was refused, so the edit is forgotten', { page: claim.path, held });
    },
    async head() { return heads.head(); },
    async blame(target) {
      const start = performance.now();
      const file = String('page' in target ? target.page : `${target.bookId}/chapters/${target.chId}.html`);
      if (!repo.serves(file)) throw notServed(file);
      const lines = 'page' in target
        ? await blamePage(git, repo.library, target.page, blameOptions)
        : await blameChapter(git, repo.library, target, blameOptions);
      // a pull can put a link in the page's place while git reads it
      if (!repo.serves(file)) throw notServed(file);
      log('debug', 'history.blame', { ...target, lines: lines.length, ms: Math.round(performance.now() - start) });
      return lines;
    },
    held: (paths) => { const held = new Set(gate.held()); return paths.filter((p) => held.has(p)); },
    async release(paths) {
      gate.release(paths);
      const ids = paths.flatMap((p) => refused.get(p) ?? []);
      for (const p of paths) refused.delete(p);
      await claims.drop(ids);
    },
    async handOver(paths) {
      const free: string[] = [];
      for (const p of paths) {
        const ids = refused.get(p) ?? [];
        if (await onDisk(p) === await show('HEAD', p)) await claims.drop(ids);
        else if (!ids.length) continue;
        refused.delete(p);
        free.push(p);
      }
      if (!free.length) return;
      gate.release(free, 'a refused edit could not all be put back, so the next commit takes its words off');
      checkpoints.wrote();
    },
    show,
    async changed(from, to, under) {
      // The second -c names the files a merge changed from all its parents: an edit that followed
      // the other side's rename is in no other commit. A merge names nothing without it.
      const { stdout } = await git.run(repo.library, ['-c', 'core.quotepath=off', 'log', '-c', '--reverse', '--format=@@%ae', '--name-only', `${from}..${to}`, '--', literalSpec(repo, under)]);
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
