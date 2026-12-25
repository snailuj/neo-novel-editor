// The library tree: the only module that writes library files. It owns the path-to-version
// index and the seq, and one queue serialises every write, so the HTTP handlers and any
// later server code that go through it cannot disagree about either.
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from './errors.ts';
import { makeSyncDir, renameRetrying, writeFileDurable, type SyncDir, type WriteDurable } from './durable.ts';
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
import { assertOutsideRepo, loadState, saveState, type Entry } from './state.ts';

export interface TreeOptions {
  repo: string; library: string; state: string; log: Log;
  /** Folder fsync; a test records the calls. */
  syncDir?: SyncDir;
  /** Reads a library file; a test interleaves a write with it. */
  readFile?: (file: string) => Promise<Buffer>;
  /** Every durable write the tree makes, library and state folder alike; a test fails or stops one. */
  writeFile?: WriteDurable;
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
  state(): Promise<{ epoch: string; seq: number; head: string | null; library: string; serverTime: string }>;
  currentSeq(): number;
  changes(since: number, limit: number): { epoch: string; seq: number; changes: Change[]; more: boolean };
  read(p: string): Promise<{ bytes: Buffer; version: string }>;
  put(p: string, bytes: Buffer, pre: Preconditions & { saveId?: undefined }): Promise<PutResult>;
  put(p: string, bytes: Buffer, pre: Preconditions): Promise<SaveResult>;
  remove(p: string, ifMatch: string | undefined): Promise<{ seq: number }>;
  move(from: string, to: string, ifMatch: string | undefined): Promise<{ version: string; seq: number }>;
  /** Waits for queued writes to finish. */
  close(): Promise<void>;
}

const stale = (version: string | null) => new ApiError('stale', 412, 'the base version is not the current version', { version });
const notFound = (p: string) => new ApiError('not_found', 404, `no such file: ${p}`);

/** Files a stale write is merged into rather than refused. */
const mergeKind = (p: string): 'html' | 'json' | null => (/\.html$/i.test(p) ? 'html' : /\.json$/i.test(p) ? 'json' : null);
const isBookJson = (p: string) => /^book-[^/]+\/book\.json$/.test(p);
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

/** How the tree writes to disk: durably, unless a test watches or fails it. */
function writing({ log, syncDir, writeFile }: TreeOptions): { sync: SyncDir; writeBytes: WriteDurable } {
  const sync = syncDir ?? makeSyncDir(log);
  return { sync, writeBytes: writeFile ?? ((file, bytes) => writeFileDurable(file, bytes, sync)) };
}

export async function openTree(options: TreeOptions): Promise<Tree> {
  const { repo, state: stateDir, log } = options;
  const { sync, writeBytes } = writing(options);
  const libraryName = checkPath(options.library.replace(/\/+$/, ''));
  const libraryDir = path.join(repo, ...libraryName.split('/'));
  const git = createRepoGit(repo);
  const readBytes = options.readFile ?? ((file: string) => readFile(file));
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
  const saves = openSaves(stateDir, writeBytes, sync, log);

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
  }
  // A save the last run was writing when it stopped counts only if its file holds the result.
  await saves.recover((p) => index.get(p)?.version ?? null);

  // One write at a time. `busy` lets a read of a path being written wait for the write.
  let tail: Promise<unknown> = Promise.resolve();
  const busy = new Map<string, number>();
  function enqueue<T>(paths: string[], job: () => Promise<T>): Promise<T> {
    for (const p of paths) busy.set(p, (busy.get(p) ?? 0) + 1);
    // A save whose record was not yet filed is filed (or dropped) before anything else is written.
    const result = tail.then(async () => { await saves.settle(); return job(); });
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

  /** Writes `bytes` at `p` and records it; the caller holds the queue and has checked preconditions. */
  async function writeLocked(p: string, bytes: Buffer, version: string, what: string): Promise<void> {
    const file = onDisk(p);
    await mkdirDurable(path.dirname(file));
    await writeBytes(file, bytes);
    const before = seq;
    seq += 1;
    setEntry(p, version, seq);
    await persist();
    log('info', what, { path: p, version, seqBefore: before, seqAfter: seq });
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

  /** True when `p` is live, or could be made beside what is. */
  const hasRoom = (p: string): boolean => Boolean(index.get(p)?.version) || conflict(p) === null;

  /** Adds to the sync report; the caller holds the queue. */
  async function report(entry: ReportEntry): Promise<void> {
    const old = await readLocked(REPORT_PATH);
    const bytes = appendReport(old, entry, {
      restarted: () => log('warn', 'merge.report_restarted', { path: REPORT_PATH, note: 'the old report did not parse; git history keeps it' }),
      dropped: (count) => log('info', 'merge.report_trimmed', { path: REPORT_PATH, dropped: count, cap: REPORT_CAP, note: 'git history keeps the dropped entries' }),
    });
    if (bytes !== old) await writeLocked(REPORT_PATH, bytes, await git.hashBytes(bytes), 'merge.report');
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
        if (marksPath === null || !hasRoom(marksPath)) throw refuse('no marks sidecar for this file');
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
    if (kept.length > 0 && !hasRoom(REPORT_PATH)) throw refuse('there is no room for the sync report');
    if (marks !== null) await writeLocked(marks.path, marks.bytes, await git.hashBytes(marks.bytes), 'merge.marks');
    if (kept.length > 0) await report({ at, path: p, ...by, kept });
    const version = await git.hashBytes(bytes);
    log('info', 'merge', { path: p, kind, base: baseVersion, server: current, offline: offlineVersion, merged: version, kept: kept.length, ms: Math.round(performance.now() - started) });
    return { bytes, version, marks: waiting };
  }

  return {
    async state() {
      return { epoch, seq, head: await git.head(), library: `${libraryName}/`, serverTime: new Date().toISOString() };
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
        while (busy.has(p)) await tail;
        const entry = index.get(p);
        if (entry?.version == null) throw notFound(p);
        let bytes: Buffer | null = null;
        try {
          bytes = await readBytes(onDisk(p));
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
        if (busy.has(p) || index.get(p)?.seq !== entry.seq) continue;
        if (bytes === null) {
          log('warn', 'read.missing_on_disk', { path: p, version: entry.version });
          throw notFound(p);
        }
        return { bytes, version: entry.version };
      }
      throw new Error(`reading ${p} kept overlapping writes`);
    },

    async put(p, bytes, { ifMatch, ifNoneMatch, device = '', saveId }) {
      checkPath(p);
      const sent = await git.hashBytes(bytes);
      const base = ifMatch ?? null;
      const answer = (version: string): PutResult => ({ version, seq, sent, ...(version === sent ? {} : { merged: true }) });
      return enqueue(saveId === undefined ? [p] : [p, REPORT_PATH, marksPathFor(p) ?? p], async () => {
        const current = index.get(p)?.version ?? null;
        const done = saveId === undefined ? null : await saves.find(p, saveId);
        if (done !== null) {
          if (done.base !== base || done.sent !== sent) throw new ApiError('key_reused', 422, `save id ${saveId} was used for another save of ${p}`);
          log('info', 'put.repeat', { path: p, id: saveId, base, sent, current, seq });
          // Null when the file is gone: SaveResult, which put() promises for any save with an id.
          return answer(current as string);
        }
        const given = { bytes, version: sent };
        // Not for a marks file the device makes, whose page may be on its way still: a library that
        // comes to an empty server brings its answered cards with it.
        if (saveId !== undefined && isMarksPath(p) && base !== null && current !== sent) {
          const page = async (at: string) => (index.get(at)?.version == null ? null : readLocked(at));
          const kept = await keepUnread(p, bytes, await git.readBlob(base), page);
          if (kept !== bytes) {
            Object.assign(given, { bytes: kept, version: await git.hashBytes(kept) });
            log('info', 'marks.kept_open', { path: p, id: saveId, sent, taken: given.version, note: 'a card was closed over a page the server does not have' });
          }
        }
        let write: { bytes: Buffer; version: string; marks?: string[] } = given;
        if (current === given.version) {
          // Nothing to write, whatever the base. But the device may have come to the server's page
          // by taking out words that wait in its suggestions, and those then ask for nothing.
          if (saveId !== undefined && base !== null && base !== current && mergeKind(p) === 'html' && (await saves.marksOf(p, device, base)).length > 0) {
            const { marks } = await merge(p, base, current, bytes, sent, { device, id: saveId }).catch((e) => {
              if (!(e instanceof ApiError) || e.code !== 'stale') throw e;
              return { marks: undefined }; // logged there; the save is in all the same
            });
            write = { ...write, marks };
          }
        } else if (current !== null) {
          // Two devices, or a clash here, can each make a page's first marks: those merge from none.
          const bothMade = ifNoneMatch === '*' && isMarksPath(p);
          if (ifNoneMatch === '*' && !bothMade) throw stale(current);
          if (ifMatch === undefined && !bothMade) throw needsPrecondition();
          if (base !== current) {
            if (saveId === undefined) throw stale(current);
            write = await merge(p, base, current, given.bytes, given.version, { device, id: saveId });
          }
        } else {
          if (ifMatch !== undefined) throw stale(null);
          if (ifNoneMatch !== '*') throw needsPrecondition();
          const clash = conflict(p);
          if (clash) throw clash;
        }
        const { version } = write;
        const what = version === sent ? 'put' : 'put.merged';
        if (saveId === undefined) {
          if (version !== current) await writeLocked(p, write.bytes, version, what);
          return answer(version);
        }
        const record = { id: saveId, device, base, sent, saved: version, ...(write.marks?.length ? { marks: write.marks } : {}) };
        if (version === current) {
          await saves.add(p, record);
          return answer(version);
        }
        // The id counts once the file holds the save, and not before: a save that did not land
        // is saved when it is sent again, rather than answered as in.
        await saves.begin(p, record);
        try {
          await writeLocked(p, write.bytes, version, what);
        } catch (e) {
          if (index.get(p)?.version === version) saves.landed();
          throw e;
        }
        saves.landed();
        const result = answer(version);
        await saves.settle();
        return result;
      });
    },

    async remove(p, ifMatch) {
      checkPath(p);
      return enqueue([p], async () => {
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
        return { seq };
      });
    },

    async move(from, to, ifMatch) {
      checkPath(from);
      checkPath(to);
      if (from === to) throw new ApiError('bad_move', 400, 'from and to are the same path');
      return enqueue([from, to], async () => {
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
        return { version, seq };
      });
    },

    async close() { await tail; },
  };
}
