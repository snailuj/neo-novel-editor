// The library tree: the only module that writes library files. It owns the path-to-version
// index and the seq, and one queue serialises every write, so the HTTP handlers and any
// later server code that go through it cannot disagree about either.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { existsSync, type Dirent } from 'node:fs';
import { access, mkdir, readFile, readdir, rename, rmdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from './errors.ts';
import { makeSyncDir, renameRetrying, whileLocked, writeFileDurable, type RenameOptions, type SyncDir, type WriteDurable } from './durable.ts';
import { keptFor, notServed, pageOf, servedIn, type Folders, type Served } from './folders.ts';
import { unreadable } from './history/links.ts';
import { createRepoGit } from './git.ts';
import type { Log } from './log.ts';
import { BOOK_RULES } from './merge/book.ts';
import { mergeHtml } from './merge/html.ts';
import { mergeJsonText, type MergeOptions } from './merge/json.ts';
import { addSuggestions, heldMarks, isMarksPath, joinRepeats, marksPathFor, NO_MARKS, settleAnswers, waits } from './merge/marks.ts';
import { keepUnread } from './merge/unread.ts';
import { appendReport, REPORT_CAP, REPORT_PATH, type Kept, type ReportEntry } from './merge/report.ts';
import { checkPath, foldKey, TEMP_PREFIX } from './paths.ts';
import { openSaves } from './saves.ts';
import { assertOutsideRepo, builtFor, loadState, saveState, type Entry, type Scope } from './state.ts';

export interface TreeOptions {
  repo: string; library: string; state: string; log: Log;
  /** When given, the library is the clone's top, serving these names only; `library` is not read. */
  folders?: Folders;
  /** What of the library may be touched, where the caller asks the same; made from the library and `folders` when absent. */
  serves?: Served;
  /** Folder fsync; a test records the calls. */
  syncDir?: SyncDir;
  /** Reads a library file; a test interleaves a write with it. */
  readFile?: (file: string) => Promise<Buffer>;
  /** Puts a library file in place; a test refuses it, as Windows does while another program has the file open. */
  rename?: RenameOptions['rename'];
  /** Every durable write the tree makes, library and state folder alike; a test fails or stops one. */
  writeFile?: WriteDurable;
  /** Runs in the queue ahead of every step, which does not run if it throws; a test fails it. */
  beforeStep?: () => Promise<void>;
  /** Looks at the disk for rescan; a test folds case as NTFS and APFS do. */
  disk?: Disk;
  /** Called after every accepted put, delete and move, and once for the changes reconcile found, with the writing device. */
  onChange?: (device: string | undefined) => void;
  /** An error every library read and write fails with while it returns one: the files may hold conflict markers, which a later abort would put back over any write. */
  hold?: () => ApiError | null;
  /** Fields added to the state reply; the history's last commit and sync result go here. */
  stateExtra?: () => Record<string, unknown>;
}
export interface Disk {
  stat(file: string): Promise<{ isFile(): boolean }>;
  /** The names in a folder, spelt as the disk stores them. */
  readdir(dir: string): Promise<string[]>;
}

/** What a job run by `exclusive` may do while it holds the tree. */
export interface Held {
  /** Hashes `paths` (library-relative) again and raises the seq for each one whose bytes or presence changed. Returns how many did. */
  rescan(paths: readonly string[]): Promise<number>;
}
export interface Preconditions {
  ifMatch?: string; ifNoneMatch?: string;
  /** The writer's X-Neo-Device: its saves are remembered apart from other devices'. */
  device?: string;
  /** The id the device gave this save (Idempotency-Key). Without one, a stale write is always refused. */
  saveId?: string;
}
/**
 * A write that is in. `sent` is the version of the bytes sent; `merged` when the file at
 * `version` is not those bytes, so the writer must fetch it. `version` is null only for a save
 * sent again whose file has since been deleted or moved.
 */
export interface PutResult { version: string; seq: number; sent: string; merged?: true }
export type SaveResult = Omit<PutResult, 'version'> & { version: string | null };
export interface Change { path: string; version: string | null }

export interface Tree {
  state(): Promise<{ epoch: string; seq: number; head: string | null; library: string; serverTime: string } & Record<string, unknown>>;
  currentSeq(): number;
  /** Whether a path is on the list of folders served; every path is where there is no list. */
  lists(p: string): boolean;
  /** What this start serves; an answer kept from a start that served something else is not repeated. */
  readonly scope: Scope;
  changes(since: number, limit: number): { epoch: string; seq: number; changes: Change[]; more: boolean };
  read(p: string): Promise<{ bytes: Buffer; version: string }>;
  put(p: string, bytes: Buffer, pre: Preconditions & { saveId?: undefined }): Promise<PutResult>;
  put(p: string, bytes: Buffer, pre: Preconditions): Promise<SaveResult>;
  remove(p: string, ifMatch: string | undefined, device?: string): Promise<{ seq: number }>;
  move(from: string, to: string, ifMatch: string | undefined, device?: string): Promise<{ version: string; seq: number }>;
  /**
   * Runs `job` once the queued writes are done, and holds every later write and file read
   * until it ends. For work that changes the library from outside the tree (a pull) or
   * must see it still (a commit). The job's own writes and reads (put, remove, move,
   * read) run at once inside the hold, so a librarian edit can write between two commits.
   */
  exclusive<T>(job: (held: Held) => Promise<T>): Promise<T>;
  /** The version the tree holds for `p`, or null when it holds none. */
  version(p: string): string | null;
  /** The version `bytes` would have, without storing them. */
  hash(bytes: Buffer): Promise<string>;
  /** Those of `writes` (each path and the version its writer left) that the disk still holds; a change the server did not make is raised. */
  standing(writes: Iterable<readonly [string, string | null]>): Promise<string[]>;
  /** `Held.rescan` for a caller that holds nothing: it waits its turn like a write. */
  rescan(paths: readonly string[]): Promise<number>;
  /** The paths whose file on disk is not what the index holds: changed, made or gone. It waits for nothing and raises nothing, so `rescan` looks at them again. */
  differing(): Promise<string[]>;
  /** Waits for queued writes to finish. */
  close(): Promise<void>;
}

const stale = (version: string | null) => new ApiError('stale', 412, 'the base version is not the current version', { version });
/** What a write throws when a program that had `p` open changed it first; `now` is the version it left. */
type Refusal = (p: string, now: string | null) => ApiError;
const staleNow: Refusal = (_, now) => stale(now);
/**
 * For a save with an id. Its suggestions may be written already, and they hold its words, so it is
 * not refused as stale, which would have the device put the page aside: the device sends it again as it is.
 */
const changedMeanwhile: Refusal = (p) => new ApiError('busy', 503, `another program changed ${p} while the save was written; send the save again`);
const notFound = (p: string) => new ApiError('not_found', 404, `no such file: ${p}`);

/** Files a stale write is merged into rather than refused. */
const mergeKind = (p: string): 'html' | 'json' | null => (/\.html$/i.test(p) ? 'html' : /\.json$/i.test(p) ? 'json' : null);
/** The files a save of `p` may write besides it. */
const besides = (p: string): string[] => [REPORT_PATH, marksPathFor(p) ?? p];
const isBookJson = (p: string) => /^book-[^/]+\/book\.json$/.test(p);
const needsPrecondition = () => new ApiError('precondition_required', 428, 'send If-Match with the version you saw, or If-None-Match: * to create');

/** Whether a name at the clone's top is listed: as the file or folder it is, and a link as either, so a listed one is reported. */
const listedAtTop = (folders: Folders, entry: Dirent) =>
  (!entry.isDirectory() && folders.serves(entry.name)) || (!entry.isFile() && folders.serves(`${entry.name}/_`));

/** Removes one leftover temp file of the server's own, in the folder `dir`. */
async function clearTemp(dir: string, entry: Dirent, relative: string, log: Log): Promise<void> {
  // Only this process writes here, and it has not started yet, so a temp file is the debris of a crash.
  if (!entry.isFile()) { log('warn', 'reconcile.skip_bad_path', { path: relative }); return; }
  try {
    await unlink(path.join(dir, entry.name));
    log('warn', 'reconcile.temp_removed', { path: relative });
  } catch (e) {
    log('warn', 'reconcile.temp_remove_failed', { path: relative, code: (e as NodeJS.ErrnoException).code });
  }
}

/**
 * Every file under `root` whose relative path is acceptable; the rest are logged and skipped.
 * With `folders`, a name at the top that is not listed is passed over in silence.
 * `clearTemps` removes the debris of a crash, so it is given only before this process writes.
 */
async function walk(root: string, log: Log, clearTemps: boolean, folders?: Folders): Promise<string[]> {
  const found: string[] = [];
  async function visit(abs: string, rel: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch (e) {
      // A root that is not there is no library to compare with, not one whose every file is deleted.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' && rel !== '') return;
      throw e;
    }
    for (const entry of entries) {
      const relative = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.name.startsWith(TEMP_PREFIX)) {
        if (clearTemps) await clearTemp(abs, entry, relative, log);
        continue;
      }
      if (rel === '' && folders && !listedAtTop(folders, entry)) continue;
      try { checkPath(relative); } catch { log('warn', 'reconcile.skip_bad_path', { path: relative }); continue; }
      if (entry.isDirectory()) await visit(path.join(abs, entry.name), relative);
      else if (entry.isFile()) found.push(relative);
      else log('warn', 'reconcile.skip_special', { path: relative });
    }
  }
  await visit(root, '');
  return found.sort();
}

/** `files` without those that cannot be read, which stay as the index has them: told as gone, a device would delete its copy. */
function readableOf(root: string, files: readonly string[], log: Log): string[] {
  // one that is not there has a name that is not text, which the listing gave in another spelling
  const closed = files.filter((p) => unreadable(root, p) || !existsSync(path.join(root, p)));
  if (closed.length) log('warn', 'reconcile.unreadable: files that cannot be read are left as they were last known', { paths: closed });
  return files.filter((p) => !closed.includes(p));
}

/**
 * The library's folder on the disk and in the clone (`./` for the clone's top), how /v1/state says what is
 * served, that answer again as the scope the saved index is kept for, whether a path is on
 * the list, and whether it may be touched (servedIn).
 */
function servedBy({ repo, folders, library, serves }: TreeOptions) {
  const libraryName = folders ? '' : checkPath(library.replace(/\/+$/, ''));
  const said = folders ? { library: '', folders: folders.names() } : { library: `${libraryName}/` };
  const libraryDir = path.join(repo, ...libraryName.split('/'));
  return { libraryDir, root: folders ? './' : said.library, said, scope: { said: JSON.stringify(said), listed: folders !== undefined }, isListed: (p: string) => folders?.serves(p) ?? true, serves: serves ?? servedIn(libraryDir, folders) };
}

/** `\\?\D:\x` as `D:\x`, and `\\?\UNC\server\share` as `\\server\share`. Other paths are unchanged. */
function plainWindowsPath(p: string): string {
  return p.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
}

/**
 * The folders that gained an entry when `mkdir` made `first` and all below it down to `dir`,
 * highest first. Windows answers `first` as `\\?\...`, so `first` only says how far up to go
 * and every folder returned is spelt from `dir`.
 */
export function parentsOfMade(first: string, dir: string, paths: path.PlatformPath = path): string[] {
  const below = paths.relative(plainWindowsPath(first), plainWindowsPath(dir)).split(paths.sep).filter(Boolean).length;
  const parents = [paths.dirname(dir)];
  for (let i = 0; i < below; i += 1) parents.unshift(paths.dirname(parents[0]));
  return parents;
}

/** How the tree writes to disk: durably, unless a test watches or fails it. */
function writing({ log, syncDir, writeFile }: TreeOptions): { sync: SyncDir; writeBytes: WriteDurable } {
  const sync = syncDir ?? makeSyncDir(log);
  return { sync, writeBytes: writeFile ?? ((file, bytes, how) => writeFileDurable(file, bytes, sync, how)) };
}

export async function openTree(options: TreeOptions): Promise<Tree> {
  const { repo, state: stateDir, log } = options;
  const { sync, writeBytes } = writing(options);
  const { libraryDir, root, said, scope, isListed, serves } = servedBy(options);
  const git = createRepoGit(repo);
  const readBytes = options.readFile ?? ((file: string) => readFile(file));
  const onDisk = (p: string) => path.join(libraryDir, ...p.split('/'));
  const disk: Disk = options.disk ?? { stat: (file) => stat(file), readdir: (dir) => readdir(dir) };

  await assertOutsideRepo(stateDir, repo);
  try {
    await readdir(libraryDir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    await mkdir(libraryDir, { recursive: true });
    log('info', 'library.created', { dir: libraryDir });
  }

  /** Asked in the queue, just before the disk is touched: a pull can bring a link while a request waits. */
  const refuseUnserved = (...paths: string[]) => {
    const no = paths.find((p) => !serves(p));
    if (no !== undefined) throw notServed(no);
  };

  const loaded = builtFor(await loadState(stateDir, log), scope, log);
  if (loaded === null) log('warn', 'state.fresh', { stateDir, note: 'seq restarts from 0: clients must resync when state.seq is below their own' });
  // A fresh or rebuilt index starts a new epoch: its seqs mean nothing to a client of the old one.
  const epoch = loaded?.epoch ?? randomUUID();
  let seq = loaded?.seq ?? 0;
  const index = new Map<string, Entry>(Object.entries(loaded?.entries ?? {}));
  /** Fold key of every live path, for the case-clash scan. */
  const folds = new Map<string, string>();
  for (const [p, e] of index) if (e.version !== null) folds.set(p, foldKey(p));

  const version = (p: string) => (isListed(p) ? index.get(p)?.version ?? null : null);
  function setEntry(p: string, version: string | null, at: number): void {
    index.set(p, { version, seq: at });
    if (version === null) folds.delete(p); else folds.set(p, foldKey(p));
  }
  /** Creates the folders above `dir`, and fsyncs the parent of each one it made. */
  async function mkdirDurable(dir: string): Promise<void> {
    const first = await mkdir(dir, { recursive: true });
    if (first === undefined) return;
    for (const parent of parentsOfMade(first, dir)) await sync(parent);
  }

  /** Removes the folders `p` sat in that are now empty, up to the library root, and fsyncs the one it stopped at. */
  async function pruneEmptyParents(p: string): Promise<void> {
    let removed = false;
    let stoppedAt = libraryDir;
    for (let dir = path.posix.dirname(p); dir !== '.'; dir = path.posix.dirname(dir)) {
      try {
        await rmdir(onDisk(dir));
        removed = true;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') continue;
        if (code !== 'ENOTEMPTY' && code !== 'EEXIST') log('warn', 'prune.failed', { dir, code });
        stoppedAt = onDisk(dir);
        break;
      }
    }
    if (removed) await sync(stoppedAt);
  }
  /** The library's files, without the marks and details of a page that is not served. */
  const files = async (said: Log, clearTemps: boolean) => (await walk(libraryDir, said, clearTemps, options.folders)).filter((p) => pageOf(p) === null || serves(p));
  const persist = () => saveState(stateDir, { format: options.folders ? 2 : 1, epoch, seq, entries: Object.fromEntries(index), scope: scope.said }, writeBytes);
  const saves = openSaves(stateDir, root, writeBytes, sync, log);

  // Reconcile the index with the disk: whatever differs was changed while the server was
  // down (or the state folder was lost), and gets a seq like any other change.
  {
    const found = await files(log, true);
    const present = new Set(found);
    const read = readableOf(libraryDir, found, log);
    const versions = await git.hashPaths(read.map(onDisk));
    let changed = 0;
    // Vanished files first: a rename the server did not finish recording then replays as delete, then create.
    for (const [p, e] of [...index].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (e.version === null || present.has(p)) continue;
      seq += 1; changed += 1;
      setEntry(p, null, seq);
      log('info', 'reconcile.vanished', { path: p, seq });
    }
    read.forEach((p, i) => {
      if (index.get(p)?.version === versions[i]) return;
      seq += 1; changed += 1;
      setEntry(p, versions[i], seq);
      log('info', 'reconcile.changed', { path: p, version: versions[i], seq });
    });
    // an index from before the scope was recorded gets it at once, so that the next start can tell a change
    if (changed > 0 || loaded?.scope !== scope.said) await persist();
    log('info', 'reconcile.done', { files: found.length, changed, seq });
    if (changed > 0) options.onChange?.('server');
  }
  // A save the last run was writing when it stopped counts only if its file holds the result.
  await saves.recover((p) => index.get(p)?.version ?? null);

  // One write at a time. `busy` lets a read of a path being written wait for the write.
  let tail: Promise<unknown> = Promise.resolve();
  const busy = new Map<string, number>();
  /** Exclusive jobs queued or running; file reads wait while there is one. */
  let exclusives = 0;
  /** A read of `p` must wait: a write of it is queued, or an exclusive job holds the tree. */
  const mustWait = (p: string) => busy.has(p) || exclusives > 0;
  /** Set while an exclusive job runs; work started from inside it sees `active` until the job ends. */
  const holder = new AsyncLocalStorage<{ active: boolean }>();
  const insideHold = () => holder.getStore()?.active === true;
  /** Checked inside each queued write, since the hold can begin while the write waits. */
  const checkHold = () => {
    const held = options.hold?.();
    if (held) throw held;
  };
  function enqueue<T>(paths: string[], job: () => Promise<T>): Promise<T> {
    // The job holding the tree is the only writer now; queueing behind itself would never run.
    if (insideHold()) return job();
    for (const p of paths) busy.set(p, (busy.get(p) ?? 0) + 1);
    // A save whose record was not yet filed is filed (or dropped) before anything else is written.
    const result = tail.then(async () => { await options.beforeStep?.(); await saves.settle(); return job(); });
    tail = result.then(() => {}, () => {});
    const release = () => { for (const p of paths) { const n = (busy.get(p) ?? 1) - 1; if (n === 0) busy.delete(p); else busy.set(p, n); } };
    result.then(release, release);
    return result;
  }

  /** A live path that `p` cannot coexist with on a case-insensitive disk or in a tree (file vs folder). */
  function conflict(p: string, ignore?: string): ApiError | null {
    const f = foldKey(p);
    const dirs: string[] = [];
    for (let i = p.indexOf('/'); i !== -1; i = p.indexOf('/', i + 1)) dirs.push(p.slice(0, i));
    const dirFolds = dirs.map(foldKey);
    // O(live paths) per create; creates are rare next to updates and a library is thousands of files.
    for (const [q, fq] of folds) {
      // The source of a move is exempt only from the exact-name clash, so a case-only rename works.
      if (fq === f && q !== ignore) return new ApiError('case_clash', 409, `${p} differs only by case from ${q}`, { path: q });
      if (f.startsWith(`${fq}/`) || fq.startsWith(`${f}/`)) return new ApiError('path_conflict', 409, `${p} cannot be a file and a folder: ${q}`, { path: q });
      for (let d = 0; d < dirs.length; d += 1) {
        if (fq.startsWith(`${dirFolds[d]}/`) && !q.startsWith(`${dirs[d]}/`)) return new ApiError('case_clash', 409, `folder ${dirs[d]} differs only by case from the folder of ${q}`, { path: q });
      }
    }
    return null;
  }

  /**
   * Gives a lookup of how the disk spells a path: itself, the same path in another case, or
   * null when the disk holds neither. It lists each folder once. A stat is not enough, since
   * on NTFS and APFS it finds a file under any case, a renamed file's old name included.
   */
  function speller(): (p: string) => Promise<string | null> {
    const listings = new Map<string, Promise<Set<string>>>();
    const listed = (dir: string) => {
      let names = listings.get(dir);
      if (!names) {
        // A folder that is gone, or is a file, lists nothing; any other failure must not tombstone files that are there.
        names = disk.readdir(dir === '' ? libraryDir : onDisk(dir)).then((n) => new Set(n), (e: unknown) => {
          if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return new Set<string>();
          throw e;
        });
        listings.set(dir, names);
      }
      return names;
    };
    return async (p) => {
      let at = '';
      for (const part of p.split('/')) {
        const names = await listed(at);
        const name = names.has(part) ? part : [...names].find((n) => foldKey(n) === foldKey(part));
        if (name === undefined) return null;
        at = at === '' ? name : `${at}/${name}`;
      }
      return at;
    };
  }

  /**
   * Refuses to make `p` where it cannot stand beside what is there (conflict). With a list,
   * also where the clone's top holds its first name in another spelling, which the list does
   * not serve: on a disk that folds case the page would land in there. The start looks for
   * such a name (checkTop), and a pull can bring one after it.
   */
  async function refuseClash(p: string, ignore?: string): Promise<void> {
    const clash = conflict(p, ignore);
    if (clash) throw clash;
    if (!options.folders) return;
    const top = p.split('/', 1)[0]!;
    const real = await speller()(top);
    if (real !== null && !isListed(real + p.slice(top.length))) throw new ApiError('case_clash', 409, `${p} is not written: the clone's top holds a name the server does not serve that differs from ${top} only by case`);
  }

  /** Re-hashes library files changed from outside the tree. Runs only inside the queue. */
  async function rescanNow(paths: readonly string[]): Promise<number> {
    const start = performance.now();
    const wanted: string[] = [];
    for (const p of [...new Set(paths)].sort()) {
      try { wanted.push(checkPath(p)); } catch { log('warn', 'rescan.skip_bad_path', { path: p }); }
    }
    // a page that is new here, or that a link has taken the place of, brings or takes what is kept for it
    const kept = wanted.filter((p) => p.endsWith('.html') && (version(p) === null || !serves(p))).flatMap(keptFor);
    const asked = new Set(wanted);
    wanted.push(...kept.filter((p) => !asked.has(p)));
    // A name the disk now spells in another case is gone, or a case-only rename would leave both live.
    const spelt = speller();
    const present: string[] = [];
    for (const p of wanted) {
      if (serves(p) && await disk.stat(onDisk(p)).then((s) => s.isFile(), () => false) && await spelt(p) === p) present.push(p);
    }
    const versions = new Map(present.map((p, i) => [p, i]));
    const hashed = await git.hashPaths(present.map(onDisk));
    let changed = 0;
    // Vanished files first, as in reconcile, so a rename replays as delete then create.
    for (const p of wanted) {
      if (versions.has(p) || (index.get(p)?.version ?? null) === null) continue;
      seq += 1; changed += 1;
      setEntry(p, null, seq);
      log('info', 'rescan.vanished', { path: p, seq });
    }
    for (const p of present) {
      const version = hashed[versions.get(p)!];
      if (index.get(p)?.version === version) continue;
      seq += 1; changed += 1;
      setEntry(p, version, seq);
      log('info', 'rescan.changed', { path: p, version, seq });
    }
    if (changed > 0) await persist();
    log('info', 'rescan.done', { paths: wanted.length, changed, seq, ms: Math.round(performance.now() - start) });
    return changed;
  }

  /** The bytes at `p`, or null when no file is there. Asked first, since a read of a pipe never ends. */
  const bytesAt = async (p: string): Promise<Buffer | null> => {
    try {
      return (await disk.stat(onDisk(p))).isFile() ? await readBytes(onDisk(p)) : null;
    } catch (e) {
      if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return null;
      throw e;
    }
  };

  /**
   * Raises what changed on disk at `paths` behind the tree's back, so the write that follows
   * is judged against what it would really replace. Runs inside the queue, ahead of every
   * write's checks. The usual case, no change, starts no git: the ids are made in this process.
   * A change is stored in git, so its text can still be had by its version once a save replaces it.
   */
  async function catchUp(paths: readonly string[], attempts?: number): Promise<void> {
    checkHold();
    refuseUnserved(...paths);
    const spelt = speller();
    const changed: string[] = [];
    for (const p of paths) {
      const real = await spelt(p);
      // A file under another spelling is raised under its own name, so a write to `p` clashes with it; one the list does not serve is not (refuseClash).
      for (const q of new Set([p, real !== null && isListed(real) ? real : p])) {
        const bytes = q === real ? await whileLocked(() => bytesAt(q), attempts) : null;
        if ((bytes && await git.blobId(bytes)) !== (index.get(q)?.version ?? null)) changed.push(q);
      }
    }
    if (changed.length === 0) return;
    // Asked again: the difference may be conflict markers a git command has just left.
    checkHold();
    await rescanNow(changed);
  }

  /** What a write does right before it replaces a file, and before each new try at one another program holds: refuses if that program changed what the write was judged against. */
  const judgedAgain = (paths: readonly string[], refusal: Refusal): RenameOptions & { lookAgain: () => Promise<void> } => {
    const judged = paths.map((p) => index.get(p)?.version ?? null);
    return {
      // the last look before the file is in place
      rename: async (from, to) => { refuseUnserved(...paths); await (options.rename ?? rename)(from, to); },
      lookAgain: async () => {
        await catchUp(paths, 1);
        paths.forEach((p, i) => { const now = index.get(p)?.version ?? null; if (now !== judged[i]) throw refusal(p, now); });
      },
    };
  };

  async function differing(): Promise<string[]> {
    const start = performance.now();
    const found: string[] = [];
    // What it skips was logged at open; a warning every cycle would fill the log.
    const there = await files((_level, msg, data) => log('debug', msg, data), false);
    for (const p of there) {
      try {
        const bytes = await bytesAt(p);
        if (bytes === null || await git.blobId(bytes) !== index.get(p)?.version) found.push(p);
      } catch (e) {
        log('warn', 'differing.unread: the file is looked at again next time', { path: p, code: (e as NodeJS.ErrnoException).code });
      }
    }
    const present = new Set(there);
    for (const [p, e] of index) if (e.version !== null && !present.has(p)) found.push(p);
    log('info', 'differing.done', { files: there.length, differing: found.length, ms: Math.round(performance.now() - start) });
    return found;
  }

  /**
   * Writes `bytes` at `p` and records it; the caller holds the queue and has checked preconditions.
   * `refusal` is what it throws if a program that had the file open changed it first.
   */
  async function writeLocked(p: string, bytes: Buffer, version: string, what: string, device: string | undefined, refusal: Refusal): Promise<void> {
    const file = onDisk(p);
    await mkdirDurable(path.dirname(file));
    refuseUnserved(p);
    await writeBytes(file, bytes, judgedAgain([p], refusal));
    const before = seq;
    seq += 1;
    setEntry(p, version, seq);
    await persist();
    log('info', what, { path: p, version, seqBefore: before, seqAfter: seq });
    options.onChange?.(device || undefined);
  }

  /** The bytes at `p` if it is live, or null; the caller holds the queue. */
  const readLocked = async (p: string): Promise<Buffer | null> => ((index.get(p)?.version ?? null) === null ? null : whileLocked(() => bytesAt(p)));

  /** True when `p` is live, or could be made beside what is. */
  const hasRoom = async (p: string): Promise<boolean> => Boolean(index.get(p)?.version) || refuseClash(p).then(() => true, (e: unknown) => {
    if (e instanceof ApiError) return false; // the caller logs why the save is refused
    throw e;
  });

  /** Adds to the sync report; the caller holds the queue. */
  async function report(entry: ReportEntry): Promise<void> {
    const old = await readLocked(REPORT_PATH);
    const bytes = appendReport(old, entry, {
      restarted: () => log('warn', 'merge.report_restarted', { path: REPORT_PATH, note: 'the old report did not parse; git history keeps it' }),
      dropped: (count) => log('info', 'merge.report_trimmed', { path: REPORT_PATH, dropped: count, cap: REPORT_CAP, note: 'git history keeps the dropped entries' }),
    });
    if (bytes !== old) await writeLocked(REPORT_PATH, bytes, await git.hashBytes(bytes), 'merge.report', entry.device, changedMeanwhile);
  }

  /**
   * The bytes and version of an offline write merged into the server's copy, for a write whose
   * base is stale. Where the two clash the server's copy stands, and the offline side goes in
   * the page's marks as suggestions, or for book.json in the sync report. What cannot be kept
   * that way is refused as stale with nothing written, so the writer keeps its copy.
   *
   * The marks and the report are written here, before the file: a stop in between leaves the
   * save unanswered and its suggestions known by their ids, so sending it again adds nothing twice.
   */
  async function merge(p: string, baseVersion: string | null, current: string, offline: Buffer, offlineVersion: string, by: { device: string; id: string }): Promise<{ bytes: Buffer; version: string; marks: string[] }> {
    const started = performance.now();
    const refuse = (reason: string) => {
      log('warn', 'merge.refused', { path: p, reason, base: baseVersion, current });
      return stale(current);
    };
    const kind = mergeKind(p);
    if (kind === null) throw refuse('not a file type that merges');
    // The marks and the report are read and written here too, so what changed them outside the tree is raised as well.
    const { lookAgain } = judgedAgain([p], changedMeanwhile);
    await catchUp(besides(p));
    const base = baseVersion === null ? Buffer.from(NO_MARKS) : await git.readBlob(baseVersion);
    if (base === null) throw refuse('base not in the object store');
    const server = await readLocked(p);
    if (server === null) throw refuse('server copy missing on disk');
    let bytes: Buffer;
    let kept: Kept[] = [];
    let waiting: string[] = [];
    const at = new Date().toISOString();
    let marks: { path: string; bytes: Buffer } | null = null;
    if (kind === 'html') {
      // A device that types on after a clash sends its next save on the bytes it sent before,
      // whose words may be on its cards: what it changes in those goes on the same card.
      const marksPath = marksPathFor(p);
      const held = await saves.marksOf(p, by.device, baseVersion as string);
      const old = marksPath === null ? null : await readLocked(marksPath);
      const cards = heldMarks(old, held);
      const merged = mergeHtml(base, server, offline, cards.filter(waits));
      if (merged === null) throw refuse('a clashing change is not to the words of a paragraph');
      bytes = merged.bytes;
      // An answered one stays on the list: the writer may open it again.
      waiting = cards.map((m) => m.id).filter((id) => !merged.settled.includes(id));
      if (merged.suggestions.length > 0 || merged.settled.length > 0) {
        if (marksPath === null || !await hasRoom(marksPath)) throw refuse('no marks sidecar for this file');
        const added = addSuggestions(old, merged, { path: p, ...by, head: await git.head(), at });
        if (added === null) throw refuse('the marks sidecar would not read as the schema says');
        if (added.bytes !== old) marks = { path: marksPath, bytes: added.bytes };
        const replaced = new Set(merged.suggestions.flatMap((s) => s.replaces));
        waiting = [...waiting.filter((id) => !replaced.has(id)), ...added.ids];
        kept = merged.suggestions.flatMap((s, i) => (added.made.includes(added.ids[i]) ? [{ kind: 'suggestion' as const, marks: marksPath, id: added.ids[i], pIdx: s.pIdx }] : []));
      }
      kept.push(...merged.moved.map((x) => ({ kind: 'move' as const, ...x })), ...merged.restyled.map((x) => ({ kind: 'formatting' as const, ...x })));
    } else {
      const head = isMarksPath(p) ? await git.head() : null;
      const how: MergeOptions = isBookJson(p) ? { rules: BOOK_RULES, serverStands: true } : isMarksPath(p) ? { prepare: (sides) => settleAnswers(joinRepeats(sides), { head, at }) } : {};
      const merged = mergeJsonText(base.toString('utf8'), server.toString('utf8'), offline.toString('utf8'), how);
      if (merged === null) throw refuse('both sides changed one value');
      bytes = Buffer.from(merged.text, 'utf8');
      kept = merged.kept;
    }
    if (kept.length > 0 && !await hasRoom(REPORT_PATH)) throw refuse('there is no room for the sync report');
    // Working it out takes longer than a plain write does, so an edit made outside the tree meanwhile is looked for.
    await lookAgain();
    if (marks !== null) await writeLocked(marks.path, marks.bytes, await git.hashBytes(marks.bytes), 'merge.marks', by.device, changedMeanwhile);
    if (kept.length > 0) await report({ at, path: p, ...by, kept });
    const version = await git.hashBytes(bytes);
    log('info', 'merge', { path: p, kind, base: baseVersion, server: current, offline: offlineVersion, merged: version, kept: kept.length, ms: Math.round(performance.now() - started) });
    return { bytes, version, marks: waiting };
  }

  /** What a save is answered with; the caller holds the queue. */
  const answered = (version: string, sent: string, at = seq): PutResult => ({ version, seq: at, sent, ...(version === sent ? {} : { merged: true }) });

  /** A save without an id: refused when the file is not the one it was made on. The caller holds the queue. */
  async function putPlain(p: string, bytes: Buffer, version: string, { ifMatch, ifNoneMatch, device }: Preconditions): Promise<PutResult> {
    const recorded = { version: index.get(p)?.version, seq };
    await catchUp([p]);
    const current = index.get(p)?.version ?? null;
    const seen = current === null ? ifNoneMatch === '*' : ifMatch === current;
    // A retried save that an outside edit followed did land; the seq is from before the edit, so the
    // client still hears of that. One that names what the disk holds now is a new save, and is written.
    if (recorded.version === version && !seen) return answered(version, version, recorded.seq);
    if (current === version) return answered(version, version);
    if (current !== null) {
      if (ifNoneMatch === '*') throw stale(current);
      if (ifMatch === undefined) throw needsPrecondition();
      if (ifMatch !== current) throw stale(current);
    } else await refuseNew(p, { ifMatch, ifNoneMatch });
    await writeLocked(p, bytes, version, 'put', device, staleNow);
    return answered(version, version);
  }

  type Known = Preconditions & { saveId: string };
  interface Bytes { bytes: Buffer; version: string }

  /**
   * What the server takes of a marks file a device sent: a card it closed over a page the server does
   * not have stays open. Not for a marks file the device makes, whose page may be on its way still: a
   * library that comes to an empty server brings its answered cards with it.
   */
  async function takenOf(p: string, sent: Bytes, current: string | null, { ifMatch: base, saveId }: Known): Promise<Bytes> {
    if (!isMarksPath(p) || base === undefined || current === sent.version) return sent;
    // One that is not served, say behind a link, is one the server does not have.
    const page = async (at: string) => { if (!serves(at)) return null; await catchUp([at]); return readLocked(at); };
    const kept = await keepUnread(p, sent.bytes, await git.readBlob(base), page);
    if (kept === sent.bytes) return sent;
    const taken = { bytes: kept, version: await git.hashBytes(kept) };
    log('info', 'marks.kept_open', { path: p, id: saveId, sent: sent.version, taken: taken.version, note: 'a card was closed over a page the server does not have' });
    return taken;
  }

  /**
   * The cards that wait after a save of what the file already holds. Nothing is written, whatever the
   * base. But the device may have come to the server's page by taking out words that wait in its
   * suggestions, and those then ask for nothing.
   */
  async function stillWaiting(p: string, sent: Bytes, { ifMatch: base, device = '', saveId }: Known): Promise<string[] | undefined> {
    if (base === undefined || base === sent.version || mergeKind(p) !== 'html') return undefined;
    if ((await saves.marksOf(p, device, base)).length === 0) return undefined;
    try {
      return (await merge(p, base, sent.version, sent.bytes, sent.version, { device, id: saveId })).marks;
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'stale') throw e;
      return undefined; // logged there; the save is in all the same
    }
  }

  /** What a save with an id comes to, merged when the file is not the one it was made on; it throws where the save is refused. */
  async function judged(p: string, given: Bytes, current: string | null, pre: Known): Promise<Bytes & { marks?: string[] }> {
    const { ifMatch, ifNoneMatch, device = '', saveId } = pre;
    if (current === given.version) return { ...given, marks: await stillWaiting(p, given, pre) };
    if (current === null) {
      await refuseNew(p, pre);
      return given;
    }
    // Two devices, or a clash here, can each make a page's first marks: those merge from none.
    const bothMade = ifNoneMatch === '*' && isMarksPath(p);
    if (ifNoneMatch === '*' && !bothMade) throw stale(current);
    if (ifMatch === undefined && !bothMade) throw needsPrecondition();
    if (ifMatch === current) return given;
    return merge(p, ifMatch ?? null, current, given.bytes, given.version, { device, id: saveId });
  }

  /** Throws unless a save may make `p`, which is not there. */
  async function refuseNew(p: string, { ifMatch, ifNoneMatch }: Preconditions): Promise<void> {
    if (ifMatch !== undefined) throw stale(null);
    if (ifNoneMatch !== '*') throw needsPrecondition();
    await refuseClash(p);
  }

  /** A save with an id: known when it is sent again, and merged when the file is not the one it was made on. The caller holds the queue. */
  async function putKnown(p: string, bytes: Buffer, sent: string, pre: Known): Promise<PutResult> {
    const { ifMatch: base = null, device = '', saveId } = pre;
    await catchUp([p]);
    const current = index.get(p)?.version ?? null;
    const done = await saves.find(p, saveId);
    if (done !== null) {
      if (done.base !== base || done.sent !== sent) throw new ApiError('key_reused', 422, `save id ${saveId} was used for another save of ${p}`);
      log('info', 'put.repeat', { path: p, id: saveId, base, sent, current, seq });
      // Null when the file is gone: SaveResult, which put() promises for any save with an id.
      return answered(current as string, sent);
    }
    const given = await takenOf(p, { bytes, version: sent }, current, pre);
    const write = await judged(p, given, current, pre);
    const { version } = write;
    const record = { id: saveId, device, base, sent, saved: version, ...(write.marks?.length ? { marks: write.marks } : {}) };
    if (version === current) {
      await saves.add(p, record);
      return answered(version, sent);
    }
    // The id counts once the file holds the save, and not before: a save that did not land
    // is saved when it is sent again, rather than answered as in.
    await saves.begin(p, record);
    try {
      await writeLocked(p, write.bytes, version, version === sent ? 'put' : 'put.merged', device, changedMeanwhile);
    } catch (e) {
      if (index.get(p)?.version === version) saves.landed();
      throw e;
    }
    saves.landed();
    const result = answered(version, sent);
    await saves.settle();
    return result;
  }

  return {
    async state() {
      return { epoch, seq, head: await git.head(), ...said, serverTime: new Date().toISOString(), ...options.stateExtra?.() };
    },

    currentSeq: () => seq,
    lists: isListed,
    scope,

    changes(since, limit) {
      const later = [...index].filter(([, e]) => e.seq > since)
        // Within one seq the tombstone comes first, so a client whose disk folds case applies a
        // case-only move as delete then create, never create then delete of the same file.
        .sort(([pa, a], [pb, b]) => (a.seq - b.seq) || (Number(a.version !== null) - Number(b.version !== null)) || (pa < pb ? -1 : 1));
      let end = Math.min(limit, later.length);
      // A group sharing one seq (a move) is never split across pages.
      while (end > 0 && end < later.length && later[end][1].seq === later[end - 1][1].seq) end += 1;
      const page = later.slice(0, end);
      const more = end < later.length;
      return {
        epoch,
        seq: more ? page[page.length - 1][1].seq : seq,
        changes: page.map(([p, e]) => ({ path: p, version: e.version })),
        more,
      };
    },

    async read(p) {
      checkPath(p);
      // Reads do not queue, so a write can land while the bytes are being read. The read
      // counts only if no write touched the path meanwhile and the bytes are the version's own;
      // otherwise it starts again.
      let looked = false;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        while (mustWait(p) && !insideHold()) await tail;
        checkHold();
        refuseUnserved(p);
        const entry = index.get(p);
        if (entry?.version == null) {
          if (looked) throw notFound(p);
          // The file may have been made outside the server since the tree last looked.
          looked = true;
          await enqueue([p], () => catchUp([p]));
          continue;
        }
        const bytes = await bytesAt(p);
        // a link that took its place meanwhile may be what was read
        refuseUnserved(p);
        if ((mustWait(p) && !insideHold()) || index.get(p)?.seq !== entry.seq) continue;
        // No write of the tree's touched the path, so other bytes are an outside change: raise it, in the queue, and read again.
        if (bytes === null || await git.blobId(bytes) !== entry.version) {
          await enqueue([p], () => catchUp([p]));
          continue;
        }
        return { bytes, version: entry.version };
      }
      throw new Error(`reading ${p} kept overlapping changes`);
    },

    async put(p, bytes, pre) {
      checkPath(p);
      const sent = await git.hashBytes(bytes);
      const { saveId } = pre;
      if (saveId === undefined) return enqueue([p], () => putPlain(p, bytes, sent, pre));
      return enqueue([p, ...besides(p)], () => putKnown(p, bytes, sent, { ...pre, saveId }));
    },

    async remove(p, ifMatch, device) {
      checkPath(p);
      return enqueue([p], async () => {
        await catchUp([p]);
        const entry = index.get(p);
        if (entry === undefined) throw notFound(p);
        if (entry.version === null) return { seq };
        if (ifMatch === undefined) throw needsPrecondition();
        if (ifMatch !== entry.version) throw stale(entry.version);
        let unlinked = true;
        refuseUnserved(p);
        try {
          await unlink(onDisk(p));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
          unlinked = false;
          log('warn', 'remove.missing_on_disk', { path: p, version: entry.version });
        }
        if (unlinked) await sync(path.dirname(onDisk(p)));
        await pruneEmptyParents(p);
        const before = seq;
        seq += 1;
        setEntry(p, null, seq);
        await persist();
        log('info', 'remove', { path: p, version: entry.version, seqBefore: before, seqAfter: seq });
        options.onChange?.(device);
        return { seq };
      });
    },

    async move(from, to, ifMatch, device) {
      checkPath(from);
      checkPath(to);
      if (from === to) throw new ApiError('bad_move', 400, 'from and to are the same path');
      return enqueue([from, to], async () => {
        await catchUp([from, to]);
        const version = index.get(from)?.version ?? null;
        const target = index.get(to)?.version ?? null;
        if (version === null) {
          if (target !== null && target === ifMatch) return { version: target, seq };
          throw notFound(from);
        }
        if (ifMatch === undefined) throw needsPrecondition();
        if (ifMatch !== version) throw stale(version);
        if (target !== null) throw new ApiError('exists', 409, `${to} already exists`, { version: target });
        await refuseClash(to, from);
        const caseOnly = foldKey(from) === foldKey(to);
        if (!caseOnly && await access(onDisk(to)).then(() => true, () => false)) {
          log('warn', 'move.untracked_target', { from, to });
          throw new ApiError('exists', 409, `${to} exists on disk`);
        }
        await mkdirDurable(path.dirname(onDisk(to)));
        try {
          await renameRetrying(onDisk(from), onDisk(to), judgedAgain([from, to], (p, now) => (p === from ? stale(now) : new ApiError('exists', 409, `${to} already exists`, { version: now }))));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
          log('warn', 'move.missing_on_disk', { path: from, version });
          throw notFound(from);
        }
        for (const dir of new Set([path.dirname(onDisk(from)), path.dirname(onDisk(to))])) await sync(dir);
        await pruneEmptyParents(from);
        const before = seq;
        seq += 1;
        setEntry(from, null, seq);
        setEntry(to, version, seq);
        await persist();
        log('info', 'move', { from, to, version, seqBefore: before, seqAfter: seq });
        options.onChange?.(device);
        return { version, seq };
      });
    },

    exclusive(job) {
      // Counted from the call, so reads arriving while the job still waits for earlier writes wait too.
      exclusives += 1;
      const start = performance.now();
      const run = async () => {
        const hold = { active: true };
        try {
          log('debug', 'exclusive.begin', { waitedMs: Math.round(performance.now() - start) });
          return await holder.run(hold, () => job({ rescan: rescanNow }));
        } finally {
          hold.active = false;
        }
      };
      // A hold asked for from inside a hold is part of it: it runs now, as the holder's writes do.
      // Lowered out here, since the job never runs when the step ahead of it in the queue throws.
      return (insideHold() ? run() : enqueue([], run)).finally(() => { exclusives -= 1; });
    },

    version,

    hash: (bytes) => git.blobId(bytes),

    rescan: (paths) => enqueue([], () => rescanNow(paths)),

    standing(writes) {
      const listed = [...writes].filter(([p]) => isListed(p));
      return enqueue([], async () => {
        const all = listed.filter(([p]) => serves(p));
        await catchUp(all.map(([p]) => p));
        // a link in a file's place is not what its writer left, and is told as gone
        await rescanNow(listed.map(([p]) => p).filter((p) => !serves(p)));
        return all.filter(([p, version]) => (index.get(p)?.version ?? null) === version).map(([p]) => p);
      });
    },

    differing,

    async close() { await tail; },
  };
}
