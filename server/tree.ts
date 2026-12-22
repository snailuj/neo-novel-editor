// The library tree: the only module that writes library files. It owns the path-to-version
// index and the seq, and one queue serialises every write, so the HTTP handlers and any
// later server code that go through it cannot disagree about either.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir, rmdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from './errors.ts';
import { makeSyncDir, renameRetrying, writeFileDurable, type SyncDir, type WriteDurable } from './durable.ts';
import { createRepoGit } from './git.ts';
import type { Log } from './log.ts';
import { mergeHtml } from './merge/html.ts';
import { mergeJsonText } from './merge/json.ts';
import { addSuggestions, appendReport, marksPathFor, REPORT_CAP, REPORT_PATH, type Kept } from './merge/marks.ts';
import { openMerges } from './merges.ts';
import { checkPath, foldKey, TEMP_PREFIX } from './paths.ts';
import { assertOutsideRepo, loadState, saveState, type Entry } from './state.ts';

export interface TreeOptions {
  repo: string; library: string; state: string; log: Log;
  /** Folder fsync; a test records the calls. */
  syncDir?: SyncDir;
  /** Reads a library file; a test interleaves a write with it. */
  readFile?: (file: string) => Promise<Buffer>;
  /** Looks at the disk for rescan; a test folds case as NTFS and APFS do. */
  disk?: Disk;
  /** Called after every accepted put, delete and move, and once for the changes reconcile found, with the writing device. */
  onChange?: (device: string | undefined) => void;
  /** An error every library read and write fails with while it returns one: the files may hold conflict markers, which a later abort would put back over any write. */
  hold?: () => ApiError | null;
  /** Fields added to the state reply; the history's last commit and sync result go here. */
  stateExtra?: () => Record<string, unknown>;
  /** Every durable write the tree makes, library and state folder alike; a test fails or stops one. */
  writeFile?: WriteDurable;
  /** How many merged writes are remembered per file; a test makes it small. */
  mergesPerFile?: number;
}
export interface Disk {
  stat(file: string): Promise<{ isFile(): boolean }>;
  /** The names in a folder, spelt as the disk stores them. */
  readdir(dir: string): Promise<string[]>;
}
export interface Preconditions {
  ifMatch?: string; ifNoneMatch?: string;
  /** The writer's X-Neo-Device, named in what a merge keeps. */
  device?: string;
  /** false: a stale base is refused, never merged. The librarian's stores re-run an op on a stale refusal. */
  merge?: false;
}
/** A write; `merged` when the base was stale and the server merged the bytes into its copy. */
export interface PutResult { version: string; seq: number; merged?: true; kept?: Kept[] }

/** What a job run by `exclusive` may do while it holds the tree. */
export interface Held {
  /** Hashes `paths` (library-relative) again and raises the seq for each one whose bytes or presence changed. Returns how many did. */
  rescan(paths: readonly string[]): Promise<number>;
}
export interface Change { path: string; version: string | null }

export interface Tree {
  state(): Promise<{ epoch: string; seq: number; head: string | null; library: string; serverTime: string } & Record<string, unknown>>;
  currentSeq(): number;
  changes(since: number, limit: number): { epoch: string; seq: number; changes: Change[]; more: boolean };
  read(p: string): Promise<{ bytes: Buffer; version: string }>;
  put(p: string, bytes: Buffer, pre: Preconditions): Promise<PutResult>;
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
  /** `Held.rescan` for a caller that holds nothing: it waits its turn like a write. */
  rescan(paths: readonly string[]): Promise<number>;
  /** Waits for queued writes to finish. */
  close(): Promise<void>;
}

const stale = (version: string | null) => new ApiError('stale', 412, 'the base version is not the current version', { version });
const notFound = (p: string) => new ApiError('not_found', 404, `no such file: ${p}`);

/** Files a stale write is merged into rather than refused. */
const mergeKind = (p: string): 'html' | 'json' | null => (/\.html$/i.test(p) ? 'html' : /\.json$/i.test(p) ? 'json' : null);
const needsPrecondition = () => new ApiError('precondition_required', 428, 'send If-Match with the version you saw, or If-None-Match: * to create');

/** Every file under `root` whose relative path is acceptable; the rest are logged and skipped. */
async function walk(root: string, log: Log): Promise<string[]> {
  const found: string[] = [];
  async function visit(abs: string, rel: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw e;
    }
    for (const entry of entries) {
      const relative = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.name.startsWith(TEMP_PREFIX)) {
        // Only this process writes here, and it has not started yet, so a temp file is the debris of a crash.
        if (!entry.isFile()) { log('warn', 'reconcile.skip_bad_path', { path: relative }); continue; }
        try {
          await unlink(path.join(abs, entry.name));
          log('warn', 'reconcile.temp_removed', { path: relative });
        } catch (e) {
          log('warn', 'reconcile.temp_remove_failed', { path: relative, code: (e as NodeJS.ErrnoException).code });
        }
        continue;
      }
      try { checkPath(relative); } catch { log('warn', 'reconcile.skip_bad_path', { path: relative }); continue; }
      if (entry.isDirectory()) await visit(path.join(abs, entry.name), relative);
      else if (entry.isFile()) found.push(relative);
      else log('warn', 'reconcile.skip_special', { path: relative });
    }
  }
  await visit(root, '');
  return found.sort();
}

/** How the tree reaches the disk: the real calls, or what a test put in their place. */
function fileAccess({ syncDir, readFile: read, writeFile: write, disk, log }: TreeOptions) {
  const sync = syncDir ?? makeSyncDir(log);
  const readBytes = read ?? ((file: string) => readFile(file));
  const writeBytes: WriteDurable = write ?? ((file, bytes) => writeFileDurable(file, bytes, sync));
  const look: Disk = disk ?? { stat: (file) => stat(file), readdir: (dir) => readdir(dir) };
  return { sync, readBytes, writeBytes, disk: look };
}

export async function openTree(options: TreeOptions): Promise<Tree> {
  const { repo, state: stateDir, log } = options;
  const libraryName = checkPath(options.library.replace(/\/+$/, ''));
  const libraryDir = path.join(repo, ...libraryName.split('/'));
  const git = createRepoGit(repo);
  const { sync, readBytes, writeBytes, disk } = fileAccess(options);
  const onDisk = (p: string) => path.join(libraryDir, ...p.split('/'));

  await assertOutsideRepo(stateDir, repo);
  try {
    await readdir(libraryDir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    await mkdir(libraryDir, { recursive: true });
    log('info', 'library.created', { dir: libraryDir });
  }

  const loaded = await loadState(stateDir, log);
  if (loaded === null) log('warn', 'state.fresh', { stateDir, note: 'seq restarts from 0: clients must resync when state.seq is below their own' });
  // A fresh or rebuilt index starts a new epoch: its seqs mean nothing to a client of the old one.
  const epoch = loaded?.epoch ?? randomUUID();
  let seq = loaded?.seq ?? 0;
  const index = new Map<string, Entry>(Object.entries(loaded?.entries ?? {}));
  /** Fold key of every live path, for the case-clash scan. */
  const folds = new Map<string, string>();
  for (const [p, e] of index) if (e.version !== null) folds.set(p, foldKey(p));

  function setEntry(p: string, version: string | null, at: number): void {
    index.set(p, { version, seq: at });
    if (version === null) folds.delete(p); else folds.set(p, foldKey(p));
  }
  /** Creates the folders above `dir`, and fsyncs the parent of each one it made. */
  async function mkdirDurable(dir: string): Promise<void> {
    const first = await mkdir(dir, { recursive: true });
    if (first === undefined) return;
    let made = first;
    for (const part of path.relative(first, dir).split(path.sep).filter(Boolean).concat('')) {
      await sync(path.dirname(made));
      if (part === '') break;
      made = path.join(made, part);
    }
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
  const persist = () => saveState(stateDir, { format: 1, epoch, seq, entries: Object.fromEntries(index) }, writeBytes);
  const merges = openMerges(stateDir, writeBytes, sync, log, options.mergesPerFile);

  // Reconcile the index with the disk: whatever differs was changed while the server was
  // down (or the state folder was lost), and gets a seq like any other change.
  {
    const files = await walk(libraryDir, log);
    const versions = await git.hashPaths(files.map(onDisk));
    const present = new Set(files);
    let changed = 0;
    // Vanished files first: a rename the server did not finish recording then replays as delete, then create.
    for (const [p, e] of [...index].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (e.version === null || present.has(p)) continue;
      seq += 1; changed += 1;
      setEntry(p, null, seq);
      log('info', 'reconcile.vanished', { path: p, seq });
    }
    files.forEach((p, i) => {
      if (index.get(p)?.version === versions[i]) return;
      seq += 1; changed += 1;
      setEntry(p, versions[i], seq);
      log('info', 'reconcile.changed', { path: p, version: versions[i], seq });
    });
    if (changed > 0 || loaded === null) await persist();
    log('info', 'reconcile.done', { files: files.length, changed, seq });
    if (changed > 0) options.onChange?.('server');
  }
  // A merge the last run was writing when it stopped counts only if its file holds the result.
  await merges.recover((p) => index.get(p)?.version ?? null);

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
    // A merge whose record was not yet filed is filed (or dropped) before anything else is written.
    const result = tail.then(async () => { await merges.settle(); return job(); });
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

  /** Re-hashes library files changed from outside the tree. Runs only inside the queue. */
  async function rescanNow(paths: readonly string[]): Promise<number> {
    const start = performance.now();
    const wanted: string[] = [];
    for (const p of [...new Set(paths)].sort()) {
      try { wanted.push(checkPath(p)); } catch { log('warn', 'rescan.skip_bad_path', { path: p }); }
    }
    // stat folds case on NTFS and APFS, so after a pulled case-only rename it would find the
    // old name too and leave both live. Each part of the path must also be listed, spelt
    // exactly so, by its folder. One listing per folder per rescan.
    const listings = new Map<string, Promise<Set<string>>>();
    const listed = (dir: string) => {
      let names = listings.get(dir);
      if (!names) {
        // A folder that is gone lists nothing; any other failure must not tombstone files that are there.
        names = disk.readdir(dir === '' ? libraryDir : onDisk(dir)).then((n) => new Set(n), (e: unknown) => {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return new Set<string>();
          throw e;
        });
        listings.set(dir, names);
      }
      return names;
    };
    const exactly = async (p: string) => {
      const parts = p.split('/');
      for (let i = 0; i < parts.length; i += 1) {
        if (!(await listed(parts.slice(0, i).join('/'))).has(parts[i])) return false;
      }
      return true;
    };
    const present: string[] = [];
    for (const p of wanted) {
      if (await disk.stat(onDisk(p)).then((s) => s.isFile(), () => false) && await exactly(p)) present.push(p);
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

  /**
   * Writes `bytes` at `p` and records it; the caller holds the queue and has checked preconditions.
   * Every library write passes here, merged ones and their side files included, so the history
   * hears of each one and commits it.
   */
  async function writeLocked(p: string, bytes: Buffer, version: string, what: string, device: string | null | undefined): Promise<void> {
    const file = onDisk(p);
    await mkdirDurable(path.dirname(file));
    await writeBytes(file, bytes);
    const before = seq;
    seq += 1;
    setEntry(p, version, seq);
    await persist();
    log('info', what, { path: p, version, seqBefore: before, seqAfter: seq });
    options.onChange?.(device ?? undefined);
  }

  /** The bytes at `p` if it is live, or null; the caller holds the queue. */
  async function readLocked(p: string): Promise<Buffer | null> {
    if ((index.get(p)?.version ?? null) === null) return null;
    try {
      return await readBytes(onDisk(p));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      return null;
    }
  }

  /** Writes a side file a merge keeps things in, unless it already holds these bytes or cannot exist beside the tree. */
  async function writeSide(p: string, bytes: Buffer, what: string, device: string | null | undefined): Promise<void> {
    const version = await git.hashBytes(bytes);
    const current = index.get(p)?.version ?? null;
    if (current === version) return;
    if (current === null) {
      const clash = conflict(p);
      if (clash) throw clash;
    }
    await writeLocked(p, bytes, version, what, device);
  }

  /**
   * Merges an offline write whose base is stale into the server's copy. The server copy wins
   * a clash and the offline side is kept as suggestions (HTML) or in the sync report (JSON).
   * Anything that cannot be kept that way leaves the write refused as stale, so the writer's
   * journal still holds it. The sidecar and report are written before the file: a crash between
   * them leaves a retry to redo the same merge, and their ids and entries are the same again.
   */
  async function merge(p: string, kind: 'html' | 'json', marksPath: string | null, baseVersion: string, current: string, offline: Buffer, offlineVersion: string, device: string | null): Promise<PutResult> {
    const started = performance.now();
    const refuse = (reason: string, extra: Record<string, unknown> = {}) => {
      log('warn', 'merge.refused', { path: p, reason, base: baseVersion, current, ...extra });
      return stale(current);
    };
    const base = await git.readBlob(baseVersion);
    if (base === null) throw refuse('base not in the object store');
    const server = await readLocked(p);
    if (server === null) throw refuse('server copy missing on disk');

    let bytes: Buffer;
    const kept: Kept[] = [];
    let sidecar: Buffer | null = null;
    if (kind === 'html') {
      const r = mergeHtml(base, server, offline);
      if (r.unanchored > 0) throw refuse('offline paragraphs with nowhere to hang a suggestion', { unanchored: r.unanchored });
      if (r.suggestions.length > 0) {
        if (marksPath === null) throw refuse('no marks sidecar for this file', { suggestions: r.suggestions.length });
        const added = addSuggestions(await readLocked(marksPath), r.suggestions, { offlineVersion, head: await git.head(), at: new Date(), device });
        if (added === null) throw refuse('marks sidecar does not read as the schema says', { marks: marksPath });
        sidecar = added.bytes;
        r.suggestions.forEach((s, i) => kept.push({ kind: 'suggestion', marks: marksPath, id: added.ids[i], pIdx: s.pIdx }));
      }
      bytes = r.bytes;
    } else {
      const r = mergeJsonText(base.toString('utf8'), server.toString('utf8'), offline.toString('utf8'));
      if (r === null) throw refuse('a copy does not parse as JSON');
      for (const c of r.clashes) kept.push({ kind: 'value', ...c });
      bytes = Buffer.from(r.text, 'utf8');
    }

    if (sidecar !== null && marksPath !== null) await writeSide(marksPath, sidecar, 'merge.marks', device);
    if (kept.length > 0) {
      const report = appendReport(await readLocked(REPORT_PATH), { at: new Date().toISOString(), path: p, device, kept }, {
        restarted: () => log('warn', 'merge.report_restarted', { path: REPORT_PATH, note: 'the old report did not parse; git history keeps it' }),
        dropped: (count) => log('info', 'merge.report_trimmed', { path: REPORT_PATH, dropped: count, cap: REPORT_CAP, note: 'git history keeps the dropped entries' }),
      });
      await writeSide(REPORT_PATH, report, 'merge.report', device);
    }
    const version = await git.hashBytes(bytes);
    const record = { base: baseVersion, offline: offlineVersion, merged: version, kept };
    if (version === current) {
      await merges.add(p, record);
    } else {
      // The record counts once the file holds the merge, and not before: a retry of a write
      // that did not land is merged again rather than answered as saved.
      await merges.begin(p, record);
      try {
        await writeLocked(p, bytes, version, 'merge.put', device);
      } catch (e) {
        if (index.get(p)?.version === version) merges.landed();
        throw e;
      }
      merges.landed();
      await merges.settle();
    }
    log('info', 'merge', { path: p, kind, base: baseVersion, server: current, offline: offlineVersion, merged: version, kept: kept.length, seq, ms: Math.round(performance.now() - started) });
    return { version, seq, merged: true, kept };
  }

  return {
    async state() {
      return { epoch, seq, head: await git.head(), library: `${libraryName}/`, serverTime: new Date().toISOString(), ...options.stateExtra?.() };
    },

    currentSeq: () => seq,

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
      // counts only if no write touched the path meanwhile; otherwise it starts again.
      for (let attempt = 0; attempt < 10; attempt += 1) {
        while (mustWait(p) && !insideHold()) await tail;
        checkHold();
        const entry = index.get(p);
        if (entry?.version == null) throw notFound(p);
        let bytes: Buffer | null = null;
        try {
          bytes = await readBytes(onDisk(p));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
        if ((mustWait(p) && !insideHold()) || index.get(p)?.seq !== entry.seq) continue;
        if (bytes === null) {
          log('warn', 'read.missing_on_disk', { path: p, version: entry.version });
          throw notFound(p);
        }
        return { bytes, version: entry.version };
      }
      throw new Error(`reading ${p} kept overlapping writes`);
    },

    async put(p, bytes, { ifMatch, ifNoneMatch, device, merge: mayMerge }) {
      checkPath(p);
      const version = await git.hashBytes(bytes);
      const kind = mergeKind(p);
      const marksPath = kind === 'html' ? marksPathFor(p) : null;
      const touched = kind === null ? [p] : [p, REPORT_PATH, ...(marksPath === null ? [] : [marksPath])];
      return enqueue(touched, async () => {
        checkHold();
        const current = index.get(p)?.version ?? null;
        if (current === version) return { version, seq };
        if (current !== null) {
          if (ifNoneMatch === '*') throw stale(current);
          if (ifMatch === undefined) throw needsPrecondition();
          if (ifMatch !== current) {
            if (kind === null || mayMerge === false) throw stale(current);
            // A retry of a write already merged: its changes are in the file, or were changed
            // since by later writes, so merging it again would apply them twice.
            const done = await merges.find(p, ifMatch, version);
            if (done !== null) {
              log('info', 'merge.repeat', { path: p, base: ifMatch, offline: version, current, seq });
              return { version: current, seq, merged: true, kept: done.kept as Kept[] };
            }
            return merge(p, kind, marksPath, ifMatch, current, bytes, version, device ?? null);
          }
        } else {
          if (ifMatch !== undefined) throw stale(null);
          if (ifNoneMatch !== '*') throw needsPrecondition();
          const clash = conflict(p);
          if (clash) throw clash;
        }
        await writeLocked(p, bytes, version, 'put', device);
        return { version, seq };
      });
    },

    async remove(p, ifMatch, device) {
      checkPath(p);
      return enqueue([p], async () => {
        checkHold();
        const entry = index.get(p);
        if (entry === undefined) throw notFound(p);
        if (entry.version === null) return { seq };
        if (ifMatch === undefined) throw needsPrecondition();
        if (ifMatch !== entry.version) throw stale(entry.version);
        let unlinked = true;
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
        checkHold();
        const version = index.get(from)?.version ?? null;
        const target = index.get(to)?.version ?? null;
        if (version === null) {
          if (target !== null && target === ifMatch) return { version: target, seq };
          throw notFound(from);
        }
        if (ifMatch === undefined) throw needsPrecondition();
        if (ifMatch !== version) throw stale(version);
        if (target !== null) throw new ApiError('exists', 409, `${to} already exists`, { version: target });
        const clash = conflict(to, from);
        if (clash) throw clash;
        const caseOnly = foldKey(from) === foldKey(to);
        if (!caseOnly && await access(onDisk(to)).then(() => true, () => false)) {
          log('warn', 'move.untracked_target', { from, to });
          throw new ApiError('exists', 409, `${to} exists on disk`);
        }
        await mkdirDurable(path.dirname(onDisk(to)));
        try {
          await renameRetrying(onDisk(from), onDisk(to));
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
          exclusives -= 1;
        }
      };
      // A hold asked for from inside a hold is part of it: it runs now, as the holder's writes do.
      return insideHold() ? run() : enqueue([], run);
    },

    version: (p) => index.get(p)?.version ?? null,

    hash: (bytes) => git.blobId(bytes),

    rescan: (paths) => enqueue([], () => rescanNow(paths)),

    async close() { await tail; },
  };
}
