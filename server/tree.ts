// The library tree: the only module that writes library files. It owns the path-to-version
// index and the seq, and one queue serialises every write, so the HTTP handlers and any
// later server code that go through it cannot disagree about either.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { existsSync, type Dirent } from 'node:fs';
import { access, mkdir, readFile, readdir, rename, rmdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from './errors.ts';
import { makeSyncDir, renameRetrying, whileLocked, writeFileDurable, type RenameOptions, type SyncDir } from './durable.ts';
import { keptFor, notServed, pageOf, servedIn, type Folders, type Served } from './folders.ts';
import { unreadable } from './history/links.ts';
import { createRepoGit } from './git.ts';
import type { Log } from './log.ts';
import { checkPath, foldKey, TEMP_PREFIX } from './paths.ts';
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
export interface Preconditions { ifMatch?: string; ifNoneMatch?: string; device?: string }

/** What a job run by `exclusive` may do while it holds the tree. */
export interface Held {
  /** Hashes `paths` (library-relative) again and raises the seq for each one whose bytes or presence changed. Returns how many did. */
  rescan(paths: readonly string[]): Promise<number>;
}
export interface Change { path: string; version: string | null }

export interface Tree {
  state(): Promise<{ epoch: string; seq: number; head: string | null; library: string; serverTime: string } & Record<string, unknown>>;
  currentSeq(): number;
  /** What this start serves; an answer kept from a start that served something else is not repeated. */
  readonly scope: Scope;
  changes(since: number, limit: number): { epoch: string; seq: number; changes: Change[]; more: boolean };
  read(p: string): Promise<{ bytes: Buffer; version: string }>;
  put(p: string, bytes: Buffer, pre: Preconditions): Promise<{ version: string; seq: number }>;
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
const notFound = (p: string) => new ApiError('not_found', 404, `no such file: ${p}`);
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
 * The library's folder in the clone ('' for the clone's top), how /v1/state says what is
 * served, that answer again as the scope the saved index is kept for, whether a path is on
 * the list, and whether it may be touched (servedIn).
 */
function servedBy({ repo, folders, library, serves }: TreeOptions) {
  const libraryName = folders ? '' : checkPath(library.replace(/\/+$/, ''));
  const said = folders ? { library: '', folders: folders.names() } : { library: `${libraryName}/` };
  const libraryDir = path.join(repo, ...libraryName.split('/'));
  return { libraryDir, said, scope: { said: JSON.stringify(said), listed: folders !== undefined }, isListed: (p: string) => folders?.serves(p) ?? true, serves: serves ?? servedIn(libraryDir, folders) };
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

export async function openTree(options: TreeOptions): Promise<Tree> {
  const { repo, state: stateDir, log } = options;
  const { libraryDir, said, scope, isListed, serves } = servedBy(options);
  const git = createRepoGit(repo);
  const sync = options.syncDir ?? makeSyncDir(log);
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
  const persist = () => saveState(stateDir, { format: options.folders ? 2 : 1, epoch, seq, entries: Object.fromEntries(index), scope: scope.said }, sync);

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
    const result = tail.then(async () => { await options.beforeStep?.(); return job(); });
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

  /** What a write does before it tries again to replace a file another program held: refuses if that program changed what the write was judged against. */
  const judgedAgain = (paths: readonly string[], refusal: (p: string, now: string | null) => ApiError): RenameOptions => {
    const judged = paths.map((p) => index.get(p)?.version ?? null);
    return {
      // the last look before the file is in place
      rename: async (from, to) => { refuseUnserved(...paths); await (options.rename ?? rename)(from, to); },
      again: async () => {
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

  return {
    async state() {
      return { epoch, seq, head: await git.head(), ...said, serverTime: new Date().toISOString(), ...options.stateExtra?.() };
    },

    currentSeq: () => seq,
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

    async put(p, bytes, { ifMatch, ifNoneMatch, device }) {
      checkPath(p);
      const version = await git.hashBytes(bytes);
      return enqueue([p], async () => {
        const recorded = { version: index.get(p)?.version, seq };
        await catchUp([p]);
        const current = index.get(p)?.version ?? null;
        const seen = current === null ? ifNoneMatch === '*' : ifMatch === current;
        // A retried save that an outside edit followed did land; the seq is from before the edit, so the
        // client still hears of that. One that names what the disk holds now is a new save, and is written.
        if (recorded.version === version && !seen) return { version, seq: recorded.seq };
        if (current === version) return { version, seq };
        if (current !== null) {
          if (ifNoneMatch === '*') throw stale(current);
          if (ifMatch === undefined) throw needsPrecondition();
          if (ifMatch !== current) throw stale(current);
        } else {
          if (ifMatch !== undefined) throw stale(null);
          if (ifNoneMatch !== '*') throw needsPrecondition();
          await refuseClash(p);
        }
        const file = onDisk(p);
        await mkdirDurable(path.dirname(file));
        refuseUnserved(p);
        await writeFileDurable(file, bytes, sync, judgedAgain([p], (_, now) => stale(now)));
        const before = seq;
        seq += 1;
        setEntry(p, version, seq);
        await persist();
        log('info', 'put', { path: p, version, seqBefore: before, seqAfter: seq });
        options.onChange?.(device);
        return { version, seq };
      });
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
