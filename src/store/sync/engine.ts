import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileDurable } from '../durable.ts';
import type { Log } from '../types.ts';
import { blobId } from './blob.ts';
import { openJournal, type Journal, type OpenSave } from './journal.ts';
import { isList, listedIn, mergeList, withChapter } from './lists.ts';
import { holdsMore } from './words.ts';
import { isSynced, localPath, wirePath } from './paths.ts';
import { SyncOffline, type Change, type PutResult, type Refused, type Remote } from './remote.ts';

// Keeps the local copy and the server in step (brief: Cache-And-Journal).
//
// - A local write runs under the lock, then a scan of what it could have touched journals each
//   file whose bytes the index does not know. Network calls never hold the lock, so writing
//   never waits on the server.
// - push sends the current bytes of each journalled path with the indexed version as its base.
// - pull applies the server's changes to every path with nothing pending.
// - A clash (412) keeps the server copy and files the local bytes under .neo-sync/clashes/.
//
// The index is saved a moment after it changes rather than on every write: the journal is what
// must survive a crash, and a stale index heals itself, because the scan journals bytes it does
// not know and the server accepts a PUT whose bytes it already holds whatever its base.

export const SYNC_DIR = '.neo-sync';

/** The server's refusals that sending again can never change (contract: server/tree.ts, server/http.ts). */
const PERMANENT = new Set(['bad_path', 'case_clash', 'path_conflict', 'too_large', 'bad_header', 'precondition_required']);

/** What the device knows of one path: the server's version and the local bytes last accounted for. */
interface FileState {
  /** The server version the local file is based on; null when the server has never had it. */
  version: string | null;
  /** Blob id of the local bytes; null when the file is gone here, '' when it changed and could not be read. */
  hash: string | null;
  /** size:mtime:inode of the local file when `hash` was taken, so an unchanged file is not read. */
  stamp: string;
}

/** `journalAt`: the journal's next id when the index was saved; version lines from there on are newer. */
interface SyncState { format: 1; epoch: string | null; seq: number; files: Record<string, FileState>; journalAt?: number; retry?: string[];
  /** Chapters kept because an edit outlived a delete, and when: the deleting device's book.json leaves them out, so `relist` puts them back. */
  relist?: Record<string, number>;
}

export interface Clash {
  at: string;
  path: string;
  /** stale: both sides changed it; deleted-here: deleted here, changed there; refused: the server will not take it. */
  kind: 'stale' | 'deleted-here' | 'refused';
  /** The server version now in the local copy, for stale and deleted-here. */
  version?: string;
  /** The server's code and status, for refused. */
  code?: string;
  /** Where the local bytes were kept, relative to the local copy. */
  kept?: string;
}

/**
 * A path that changed while a local op ran, and the journal entry of that change. `moved`: the
 * server's version of it came in between the op's first send and its run here, so it may hold
 * the op's result already.
 */
export interface Touched { path: string; upTo: number; moved?: true }

export interface SyncStatus { pending: number; clashes: number; online: boolean | null; lastSync: string | null }

export interface Sync {
  readonly root: string;
  setRemote(remote: Remote | null): void;
  /** The server, or null while none is set. */
  remote(): Remote | null;
  /**
   * Runs a local write, then journals what it changed under `scopes` (library paths; '' is the whole copy).
   * `copies`: the write may delete files under `folder` because `heldBy` now has their words. The
   * server keeps those files until it has accepted `heldBy`, and for good if that ends in a clash.
   */
  write<T>(scopes: string[], fn: () => Promise<T> | T, copies?: { folder: string; heldBy: string }): Promise<T>;
  scan(scopes?: string[]): Promise<void>;
  push(): Promise<void>;
  pull(): Promise<void>;
  /** Scan everything, send, pull, send what the pull left. One at a time; a second call joins the running one. */
  tick(): Promise<void>;
  /** Asks for a send soon, after a write. */
  nudge(): void;
  start(intervalMs?: number): void;
  stop(): Promise<void>;
  /** Saves the index now, without waiting for the lock: for quitting. */
  saveIndex(): void;
  /** Pulls now, after any send or pull already running. */
  refresh(): Promise<void>;
  /**
   * Runs a local write made on behalf of a queued librarian op, and holds every path it
   * changed: a held path is not sent as a file, since the op will make it on the server.
   * When the op changed a file that already had an unsent edit, nothing is held and those
   * paths come back as `mixed`: the file carries both, so it goes up as a file. The copy is
   * scanned first, so an edit made outside the store counts as one of those. One made while
   * `fn` runs cannot be told from the op's own writes here; `release` looks for it.
   * `sentAt`: the server versions (`versions`) when the op was first sent.
   */
  writeHeld<T>(fn: () => Promise<T> | T, sentAt?: ReadonlyMap<string, string | null>): Promise<{ out: T; touched: Touched[]; mixed: string[] }>;
  /** The server version each file of the copy is based on. */
  versions(): Map<string, string | null>;
  /** Holds paths again, as the ops journal lists them after a restart. */
  hold(touched: Touched[]): void;
  /** Lets held paths go up as files after all: the server does not serve their op. */
  unhold(touched: Touched[]): void;
  /**
   * Ends a hold: the server's copy of each path (null: it has none) replaces the local one,
   * whose entries close. After an accepted op that copy is the op's own result; after a
   * refused one (`refused` names why) the local bytes are kept aside first, with a clash record. A path written again since
   * keeps that newer edit, which is sent as usual. So does a path the accepted op did not change
   * on the server, and a page with words the server's copy lacks: something else changed it
   * while the op ran here. A JSON file with such words is kept aside instead, as sending it
   * would add the op's own entry a second time under its local id.
   */
  release(touched: Touched[], server: Map<string, { bytes: Uint8Array; version: string } | null>, refused: string | null): Promise<void>;
  /** Work for each tick after the files are sent and before the pull: the ops queue's send. */
  setAfterPush(fn: ((r: Remote) => Promise<void>) | null): void;
  pending(): string[];
  clashes(): Clash[];
  status(): SyncStatus;
  /** A routine line for .neo-sync/sync.log. */
  trace(source: string, line: string): void;
  /** Keeps the local bytes of `p` aside with a clash record, before a write that replaces part of them. Call it inside `write`. */
  keepAside(p: string, why: string): void;
}

export interface SyncOptions {
  root: string;
  log: Log;
  remote?: Remote | null;
  /** How long after a change the index is saved; tests pass 0. */
  saveDelayMs?: number;
  nudgeDelayMs?: number;
  platform?: string;
}

// ctime as well as mtime: an edit can keep the size and set the modified time back, but
// changing the bytes or the times always moves the change time
const stampOf = (st: fs.BigIntStats) => `${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.ino}`;

export function createSync({ root, log, remote: initialRemote = null, saveDelayMs = 2000, nudgeDelayMs = 1000, platform = process.platform }: SyncOptions): Sync {
  const dir = path.join(root, SYNC_DIR);
  const stateFile = path.join(dir, 'state.json');
  const clashFile = path.join(dir, 'clashes.jsonl');
  const traceFile = path.join(dir, 'sync.log');
  let remote = initialRemote;
  let online: boolean | null = null;
  let lastSync: string | null = null;

  // Opened on first use, not when made, so making the store for a library that is not there
  // yet (the error log asks for one) never creates a folder. Every public method opens first.
  let journal!: Journal;
  let state!: SyncState;
  let files!: Record<string, FileState>;
  let clashCount = 0;
  const held = new Map<string, number>();
  let afterPush: ((r: Remote) => Promise<void>) | null = null;
  function open(): void {
    if (journal) return;
    fs.mkdirSync(dir, { recursive: true });
    state = { format: 1, epoch: null, seq: 0, files: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as SyncState;
      if (raw.format === 1 && raw.files && typeof raw.files === 'object') state = raw;
      else log('sync state', 'not a state this version reads: rebuilding from the local copy');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log('sync state', `unreadable, rebuilding from the local copy: ${(err as Error).message}`);
    }
    files = state.files;
    clashCount = readClashes().length;
    journal = openJournal(path.join(dir, 'journal.jsonl'), log, { beforeCompact: () => saveNow() });
    // versions learned after the index was last saved (a crash lost them from it)
    for (const [p, { version, id, by }] of journal.versions()) {
      if (id < (state.journalAt ?? 0)) continue;
      // a pull's line goes down before its file: it counts once the file has the bytes, or a later
      // write was journalled (writes are journalled after the pull, under the same lock)
      if (by === 'pull' && !((journal.latest(p)?.id ?? 0) > id) && !(version && holds(p, version))) continue;
      if (version === null) { if (files[p]) files[p].version = null; continue; }
      if (files[p]) { files[p].version = version; files[p].hash = version; files[p].stamp = ''; } else files[p] = { version, hash: version, stamp: '' };
    }
    sweepSends();
  }

  function holds(p: string, version: string): boolean {
    try { return blobId(fs.readFileSync(localPath(root, p))) === version; } catch { return false; }
  }

  /** Routine lines (what was journalled, sent, pulled) go to .neo-sync/sync.log; problems go to `log`. */
  function trace(source: string, line: string): void {
    try {
      try { if (fs.statSync(traceFile).size > 1_000_000) fs.renameSync(traceFile, traceFile + '.1'); } catch { /* none yet */ }
      fs.appendFileSync(traceFile, `${new Date().toISOString()} ${source}: ${line}\n`);
    } catch (err) { log('sync trace', err); }
  }

  // --- the lock: local writes, scans and applying server changes run one at a time
  let chain: Promise<unknown> = Promise.resolve();
  function lock<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.then(() => undefined, () => undefined);
    return run;
  }

  // --- saving the index
  let saveTimer: NodeJS.Timeout | null = null;
  function saveNow(): void {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!state) return;
    if (journal) state.journalAt = journal.nextId();
    writeFileDurable(stateFile, JSON.stringify(state), platform);
  }
  function dirty(): void {
    if (saveDelayMs === 0) { saveNow(); return; }
    if (!saveTimer) { saveTimer = setTimeout(() => { saveTimer = null; try { saveNow(); } catch (err) { log('sync state save', err); } }, saveDelayMs); saveTimer.unref?.(); }
  }

  // --- scanning: journal every file whose bytes the index does not know
  /** Journals `p` if its bytes changed; false when the file is there but could not be read. `after` goes on a delete's entry. */
  function checkOne(p: string, after?: string): boolean {
    const file = localPath(root, p);
    let st: fs.BigIntStats | undefined;
    try { st = fs.statSync(file, { bigint: true }); } catch { /* gone */ }
    const known = files[p];
    if (!st || !st.isFile()) {
      if (known && known.hash !== null) {
        journal.append('delete', p, known.version, after);
        known.hash = null;
        known.stamp = '';
        trace('sync journal', `delete ${p}`);
        dirty();
      }
      return true;
    }
    const stamp = stampOf(st);
    if (known && known.hash !== null && known.stamp === stamp) return true;
    let bytes: Buffer;
    try { bytes = fs.readFileSync(file); } catch (err) {
      // not readable now (locked, busy, or gone since the stat): left as the index knows it, so the next scan looks again
      trace('sync scan', `could not read ${p}, looking again on the next scan: ${(err as Error).message}`);
      return false;
    }
    const hash = blobId(bytes);
    if (known && known.hash === hash) { known.stamp = stamp; dirty(); return true; }
    journal.append('put', p);
    files[p] = { version: known?.version ?? null, hash, stamp };
    trace('sync journal', `put ${p}`);
    dirty();
    return true;
  }

  /**
   * Before the server's bytes go in: a file changed here outside the store becomes a local edit.
   * One that changed and cannot be read is taken for an edit too, so it is never written over
   * unseen: once readable it is sent, and a clash keeps it aside.
   */
  function localFirst(p: string): void {
    if (checkOne(p)) return;
    files[p] ??= { version: null, hash: '', stamp: '' };
    journal.append('put', p);
    trace('sync journal', `put ${p} (changed here, not readable now)`);
    dirty();
  }

  function walk(abs: string, out: string[]): void {
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const child = path.join(abs, e.name);
      const p = wirePath(root, child);
      if (!isSynced(p)) continue;
      if (e.isDirectory()) walk(child, out);
      else if (e.isFile()) out.push(p);
    }
  }

  function scanNow(scopes: string[], after?: string): void {
    for (const scope of scopes) {
      const found: string[] = [];
      if (scope === '') walk(root, found);
      else {
        const abs = localPath(root, scope);
        let st: fs.Stats | undefined;
        try { st = fs.statSync(abs); } catch { /* gone */ }
        if (st?.isDirectory()) walk(abs, found); else if (st?.isFile()) found.push(scope);
      }
      const inScope = (p: string) => scope === '' || p === scope || p.startsWith(scope + '/');
      const seen = new Set(found);
      for (const p of found) checkOne(p);
      for (const p of Object.keys(files)) if (inScope(p) && !seen.has(p) && files[p].hash !== null) checkOne(p, after);
    }
  }

  // --- applying the server's side to the local copy
  function pruneEmptyFolders(file: string): void {
    for (let d = path.dirname(file); d.startsWith(root + path.sep); d = path.dirname(d)) {
      try { fs.rmdirSync(d); } catch { return; }
    }
  }

  // --- the server's bytes a list file here is based on, kept so a refused save of it can be
  // merged (lists.ts). Named by version, so one that does not match is never used.
  const baseDir = (p: string) => path.join(dir, 'bases', ...p.split('/'));
  function keepBase(p: string, version: string, bytes: Uint8Array): void {
    if (!isList(p)) return;
    try {
      fs.mkdirSync(baseDir(p), { recursive: true });
      // the one before stays until the version of this one is on record
      for (const old of fs.readdirSync(baseDir(p))) if (old !== version && old !== files[p]?.version) fs.rmSync(path.join(baseDir(p), old), { force: true });
      fs.writeFileSync(path.join(baseDir(p), version), bytes);
    } catch (err) { log('sync base', `${p}: not kept, so a clash on it merges without it: ${(err as Error).message}`); }
  }
  function baseOf(p: string): Buffer | null {
    const version = files[p]?.version;
    if (!version) return null;
    try { const bytes = fs.readFileSync(path.join(baseDir(p), version)); return blobId(bytes) === version ? bytes : null; } catch { return null; }
  }

  // --- the exact bytes of each open save, by its id: a save whose answer never came goes out
  // again as it was (save-id.md), whatever the file holds by then
  const sendFile = (key: string) => path.join(dir, 'sends', key);
  function openSave(p: string, bytes: Buffer, upTo: number, base: string | null): OpenSave {
    const save = { key: randomUUID(), version: blobId(bytes), base, upTo };
    fs.mkdirSync(path.join(dir, 'sends'), { recursive: true });
    writeFileDurable(sendFile(save.key), bytes, platform);
    journal.sending(p, save);
    return save;
  }
  function savedBytes(p: string, save: OpenSave): Buffer | null {
    try { const bytes = fs.readFileSync(sendFile(save.key)); if (blobId(bytes) === save.version) return bytes; } catch { /* gone */ }
    log('sync push', `${p}: the bytes of a save with no answer are gone from here, so the file goes up as it is now`);
    return null;
  }
  /** Removes the bytes of saves that ended. */
  function sweepSends(): void {
    const open = new Set(journal.openSaves().map((s) => s.key));
    let names: string[] = [];
    try { names = fs.readdirSync(path.join(dir, 'sends')); } catch { return; }
    for (const name of names) if (!open.has(name)) { try { fs.rmSync(path.join(dir, 'sends', name), { force: true }); } catch (err) { log('sync sends', err); } }
  }

  /** Puts the server's bytes (or its delete) into the local copy, unless the path has local edits. */
  function applyRemote(p: string, got: { bytes: Uint8Array; version: string } | null): void {
    if (journal.latest(p)) return;
    localFirst(p);
    if (journal.latest(p)) return;
    const file = localPath(root, p);
    if (got === null) {
      if (files[p]?.hash != null) { fs.rmSync(file, { force: true }); pruneEmptyFolders(file); trace('sync pull', `deleted ${p}`); }
      delete files[p];
      dirty();
      return;
    }
    const known = files[p];
    if (known?.hash === got.version) { keepBase(p, got.version, got.bytes); known.version = got.version; journal.seen(p, got.version, 'pull'); dirty(); return; }
    writeServerCopy(p, got);
  }

  function writeServerCopy(p: string, got: { bytes: Uint8Array; version: string }): void {
    const file = localPath(root, p);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    keepBase(p, got.version, got.bytes);
    // the line first: a crash between the file and the index still leaves the version behind
    journal.seen(p, got.version, 'pull');
    writeFileDurable(file, Buffer.from(got.bytes), platform);
    files[p] = { version: got.version, hash: got.version, stamp: stampOf(fs.statSync(file, { bigint: true })) };
    trace('sync pull', `wrote ${p}`);
    dirty();
  }

  function readClashes(): Clash[] {
    let text = '';
    try { text = fs.readFileSync(clashFile, 'utf8'); } catch { return []; }
    return text.split('\n').filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l) as Clash]; } catch { return []; } });
  }

  function record(clash: Clash): void {
    const fd = fs.openSync(clashFile, 'a');
    try { fs.writeSync(fd, JSON.stringify(clash) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    clashCount += 1;
    log('sync clash', `${clash.kind} ${clash.path}${clash.code ? ` (${clash.code})` : ''}${clash.kept ? `, local bytes kept at ${clash.kept}` : ''}`);
  }

  /** Copies the local bytes aside, under .neo-sync/clashes/<time>/<path>; the kept path, if there were bytes. */
  function keepLocal(p: string, at: string): string | undefined {
    const file = localPath(root, p);
    if (!fs.existsSync(file)) return undefined;
    const dest = path.join(dir, 'clashes', at.replace(/[:.]/g, '-'), ...p.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    writeFileDurable(dest, fs.readFileSync(file), platform);
    return wirePath(root, dest);
  }

  /**
   * `p` ends in a clash, so the server never takes its words from here: a copy of them whose
   * delete was waiting on `p` stays on the server, and the next pull brings it back here.
   */
  function keepCopies(p: string): void {
    for (const e of [...journal.pending().values()]) {
      if (e.op !== 'delete' || e.after !== p) continue;
      delete files[e.path];
      if (!state.retry?.includes(e.path)) state.retry = [...(state.retry ?? []), e.path];
      // the index first: once the entry is closed, an older index would have the next scan delete the copy again
      saveNow();
      journal.ack(e.path, e.id);
      trace('sync push', `${p} clashed, so the server keeps ${e.path}`);
    }
  }

  /**
   * A stale list file (lists.ts): the server's copy with this device's changes in it becomes the
   * local file, and goes up as a new save on the server's version. False when it cannot be merged.
   */
  function mergeStaleList(p: string, got: { bytes: Uint8Array; version: string }): boolean {
    const file = localPath(root, p);
    let local: Buffer;
    try { local = fs.readFileSync(file); } catch { return false; }
    const merged = mergeList(baseOf(p), got.bytes, local);
    if (!merged) return false;
    if (merged.conflicts.length) {
      const at = new Date().toISOString();
      const kept = keepLocal(p, at);
      record({ at, path: p, kind: 'stale', code: `both changed ${merged.conflicts.slice(0, 5).join(', ')}`, version: got.version, ...(kept ? { kept } : {}) });
    }
    const upTo = journal.latest(p)?.id;
    if (blobId(merged.bytes) === got.version) {
      writeServerCopy(p, got);
      if (upTo !== undefined) journal.ack(p, upTo);
      return true;
    }
    // the file before its version: a crash in between merges the same two copies again, to the same bytes
    writeFileDurable(file, merged.bytes, platform);
    keepBase(p, got.version, got.bytes);
    journal.append('put', p);
    journal.seen(p, got.version, 'send');
    files[p] = { version: got.version, hash: blobId(merged.bytes), stamp: stampOf(fs.statSync(file, { bigint: true })) };
    dirty();
    trace('sync push', `${p}: merged with the server's copy, and sending the result`);
    return true;
  }

  /** An edit of chapter `p` outlived its delete: the list the deleting device sends, or sent, must name it again. */
  function keepListed(p: string): void {
    if (!listedIn(p)) return;
    state.relist = { ...state.relist, [p]: Date.now() };
    dirty();
  }
  /** Puts the chapters of `keepListed` back at the end of a book.json that arrived without them. Each is watched for a day, as that list can come later than the delete. */
  function relist(): void {
    for (const [p, since] of Object.entries(state.relist ?? {})) {
      const { list, id } = listedIn(p)!;
      const file = localPath(root, list);
      const forget = () => { delete state.relist![p]; dirty(); };
      if (!fs.existsSync(localPath(root, p)) || !fs.existsSync(file) || Date.now() - since > 24 * 60 * 60_000) { forget(); continue; }
      try {
        const bytes = withChapter(fs.readFileSync(file), id);
        if (!bytes) continue;
        writeFileDurable(file, bytes, platform);
      } catch (err) { log('sync pull', `${list} could not take ${id} back yet, trying again on the next pull: ${(err as Error).message}`); continue; }
      checkOne(list);
      forget();
      trace('sync pull', `${id} was edited on one device and deleted on another: kept, and back in ${list}`);
    }
  }

  /** The server copy wins: the local bytes are kept aside, the server's go in, and every entry of the path is closed. */
  function serverWins(p: string, got: { bytes: Uint8Array; version: string }, kind: 'stale' | 'deleted-here'): void {
    // in this order, so a crash at any step leaves either the edit pending or the server copy in place
    const at = new Date().toISOString();
    const kept = keepLocal(p, at);
    keepCopies(p);
    writeServerCopy(p, got);
    const latest = journal.latest(p);
    if (latest) journal.ack(p, latest.id);
    record({ at, path: p, kind, version: got.version, ...(kept ? { kept } : {}) });
  }

  function refusedNow(p: string, upTo: number, status: number, code: string): void {
    const at = new Date().toISOString();
    const kept = keepLocal(p, at);
    keepCopies(p);
    journal.ack(p, upTo);
    record({ at, path: p, kind: 'refused', code: `${status} ${code}`, ...(kept ? { kept } : {}) });
  }

  /** A refusal the server will give every time; any other 4xx (a proxy's 401, a 429) is retried later. */
  function permanent(out: Refused): boolean {
    if (PERMANENT.has(out.code)) return true;
    throw new SyncOffline(`${out.status} ${out.code}: sending again later`);
  }

  function settle(): void {
    if (journal.pending().size === 0 || journal.due()) journal.compact();
  }

  // --- sending
  type Job = { op: 'put'; path: string; upTo: number; base: string | null; bytes: Buffer; key: string; again: boolean } | { op: 'delete'; path: string; upTo: number; base: string };

  function nextJob(tried: Set<string>): Job | null {
    for (let again = true; again;) {
      again = false;
      const job = nextJobOnce(tried);
      if (job === 'again') again = true; else return job;
    }
    return null;
  }

  function nextJobOnce(tried: Set<string>): Job | null | 'again' {
    for (const [p, entry] of journal.pending()) {
      if (tried.has(p) || held.has(p)) continue;
      const known = files[p];
      // a save with no final answer goes first, as it was: newer typing, or a delete, waits for it
      const open = journal.openSave(p);
      if (open) {
        const bytes = savedBytes(p, open);
        if (bytes) return { op: 'put', path: p, upTo: open.upTo, base: open.base, bytes, key: open.key, again: true };
        journal.unsent(p);
      }
      if (entry.op === 'delete' || !known || known.hash === null) {
        // the delete's own base outlives a crash that lost the index, which may be older
        const base = (entry.op === 'delete' ? entry.base : null) ?? known?.version ?? null;
        if (base === null) {
          // never reached the server: nothing to send
          journal.ack(p, entry.id);
          if (known?.hash == null) delete files[p];
          dirty();
          continue;
        }
        if (entry.after !== undefined && journal.latest(entry.after)) continue;
        return { op: 'delete', path: p, upTo: entry.id, base };
      }
      let bytes: Buffer;
      try { bytes = fs.readFileSync(localPath(root, p)); } catch (err) {
        if (!fs.existsSync(localPath(root, p))) { checkOne(p); return 'again'; } // gone since its scan: journal the delete and look again
        // there but not readable now (locked, a sharing violation): the next push tries again
        log('sync push', `could not read ${p}, trying it again later: ${(err as Error).message}`);
        tried.add(p);
        continue;
      }
      const { key } = openSave(p, bytes, entry.id, known.version);
      return { op: 'put', path: p, upTo: entry.id, base: known.version, bytes, key, again: false };
    }
    return null;
  }

  // A path whose step failed here (its clash copy could not be written, say) waits for the next
  // push; the other paths and the pull go on. Logged once per path and reason, traced after that.
  const stuck = new Map<string, string>();
  function waits(p: string, err: unknown): void {
    const why = (err as Error)?.message ?? String(err);
    if (stuck.get(p) === why) { trace('sync push', `${p} still waits: ${why}`); return; }
    stuck.set(p, why);
    log('sync push', `${p} could not be synced, so its edit waits for the next try: ${why}`);
  }

  async function pushNow(r: Remote): Promise<void> {
    const tried = new Set<string>();
    const retried = new Set<string>();
    for (;;) {
      const job = await lock(() => nextJob(tried));
      if (!job) break;
      tried.add(job.path);
      try {
        await sendJob(r, job, tried, retried);
        stuck.delete(job.path);
      } catch (err) {
        if (err instanceof SyncOffline) throw err;
        waits(job.path, err);
      }
    }
    await lock(settle);
    await lock(sweepSends);
  }

  /** The save landed. What this device writes next is based on the bytes it sent, whatever the server's file is by now. */
  async function saved(r: Remote, job: Job & { op: 'put' }, out: PutResult & { ok: true }): Promise<void> {
    const p = job.path;
    const sent = blobId(job.bytes);
    // The save stays open until the merged file is here: closed first, a stop in between would
    // leave nothing to fetch it until it next changed.
    const got = out.merged && out.version !== null ? await r.get(p) : null;
    await lock(() => {
      if (out.merged) localFirst(p); // an edit made outside the store during the send becomes a local edit first
      const later = journal.latest(p);
      // an entry alone does not show anything newer: after a crash that lost the index, a scan journals the sent bytes again
      const newer = later !== undefined && later.id > job.upTo && !(later.op === 'put' && holds(p, sent));
      const upTo = newer ? job.upTo : Math.max(job.upTo, later?.id ?? 0);
      if (out.merged && got && !newer) {
        writeServerCopy(p, got);
        journal.ack(p, upTo);
      } else if (out.merged && !got) {
        // it went in, and the file is gone since: here too, unless something newer is here
        if (!newer) { const file = localPath(root, p); fs.rmSync(file, { force: true }); pruneEmptyFolders(file); }
        journal.landed(p, null, upTo);
        if (!newer) delete files[p];
        else if (later.op === 'delete') { journal.ack(p, later.id); delete files[p]; }
        else { if (files[p]) files[p].version = null; keepListed(p); }
      } else {
        // Newer text lacks the other side's words, if the server merged any in, but was written on
        // the bytes sent. Based on those it brings in only what is newer; on the version it would
        // take the other side's words out, and on the old base its own would come in twice.
        keepBase(p, sent, job.bytes);
        if (files[p]) files[p].version = sent;
        journal.landed(p, sent, upTo);
        // a delete made since takes away the bytes sent and nothing the other side added
        if (newer && later.op === 'delete') journal.append('delete', p, sent, later.after);
      }
      dirty();
    });
    trace('sync push', `sent ${p}${out.merged ? (out.version === null ? '; it is gone from the server since' : '; the server has more than was sent') : ''}`);
  }

  async function sendJob(r: Remote, job: Job, tried: Set<string>, retried: Set<string>): Promise<void> {
    const p = job.path;
    if (job.op === 'put') {
      const out = await r.put(p, job.bytes, job.base, job.key);
      if (out.ok) await saved(r, job, out);
      else {
        // `permanent` throws for an answer that is not final, and the save stays open
        const stale = out.code === 'stale' || out.code === 'key_reused' || !permanent(out);
        const got = out.code === 'stale' && out.version ? await r.get(p) : null;
        const again = await lock(() => {
          journal.unsent(p);
          if (!stale) { refusedNow(p, job.upTo, out.status, out.code); return false; }
          if (out.code === 'key_reused') { log('sync push', `${p}: the server says key_reused for this save's id; sending it under a new one`); return true; }
          if (!got) {
            // the server deleted it meanwhile: an edit outlives a delete, so it goes up again as new
            if (files[p]) { files[p].version = null; dirty(); }
            keepListed(p);
            trace('sync push', `${p} was deleted on the server; sending it again as a new file`);
            return true;
          }
          if (isList(p) && mergeStaleList(p, got)) return true;
          serverWins(p, got, 'stale');
          return false;
        });
        if (again && !retried.has(p)) { retried.add(p); tried.delete(p); }
      }
      // what was typed after an old save went out has waited for its answer
      if (job.again && out.ok) tried.delete(p);
    } else {
      const out = await r.remove(p, job.base);
      if (out.ok || out.code === 'not_found' || (out.code === 'stale' && !out.version)) {
        await lock(() => { if (files[p]?.hash === null) delete files[p]; journal.ack(p, job.upTo); dirty(); });
        trace('sync push', `deleted ${p}`);
      } else if (out.code === 'stale') {
        const got = await r.get(p);
        await lock(() => {
          if (got) { serverWins(p, got, 'deleted-here'); keepListed(p); }
          else { if (files[p]?.hash === null) delete files[p]; journal.ack(p, job.upTo); dirty(); }
        });
      } else if (permanent(out)) {
        await lock(() => refusedNow(p, job.upTo, out.status, out.code));
      }
    }
  }

  // --- pulling
  async function applyChange(r: Remote, c: Change): Promise<void> {
    if (c.version === null) { await lock(() => applyRemote(c.path, null)); return; }
    const known = files[c.path];
    if (known && known.version === c.version && known.hash === c.version) return;
    if (journal.latest(c.path)) return;
    const got = await r.get(c.path);
    await lock(() => applyRemote(c.path, got));
  }

  // A path whose server copy could not be put here (a folder that cannot be made, say) waits:
  // it is kept in the index's `retry` and fetched again at the start of each pull, and the rest
  // of the pull goes on. Logged once per path and reason, traced after that.
  const pullStuck = new Map<string, string>();
  async function pullOne(p: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
      if (state.retry?.includes(p)) { state.retry = state.retry.filter((x) => x !== p); await lock(dirty); }
      pullStuck.delete(p);
    } catch (err) {
      if (err instanceof SyncOffline) throw err;
      const why = (err as Error)?.message ?? String(err);
      if (pullStuck.get(p) === why) trace('sync pull', `${p} still waits: ${why}`);
      else log('sync pull', `${p} could not be taken in here, so it waits for the next pull: ${why}`);
      pullStuck.set(p, why);
      if (!state.retry?.includes(p)) { state.retry = [...(state.retry ?? []), p]; await lock(dirty); }
    }
  }

  async function pullNow(r: Remote): Promise<void> {
    for (const p of [...(state.retry ?? [])]) {
      await pullOne(p, async () => { if (journal.latest(p)) return; const got = await r.get(p); await lock(() => applyRemote(p, got)); });
    }
    let full = state.epoch === null;
    let since = full ? 0 : state.seq;
    let epoch = state.epoch;
    const live = new Set<string>();
    for (;;) {
      const page = await r.changes(since);
      const why = !full && page.epoch !== state.epoch ? `the server's index changed (epoch ${state.epoch} to ${page.epoch})`
        : !full && page.seq < since ? `the server is at seq ${page.seq}, behind this device's ${since}`
          : full && epoch !== null && since > 0 && page.epoch !== epoch ? `the server's index changed again (epoch ${epoch} to ${page.epoch})`
            : null;
      if (why) {
        log('sync pull', `${why}: reading the whole library again`);
        full = true; since = 0; epoch = null; live.clear();
        continue;
      }
      for (const c of page.changes) {
        if (!isSynced(c.path)) { trace('sync pull', `skipped ${JSON.stringify(c.path)}: not a path this device syncs`); continue; }
        if (c.version === null) live.delete(c.path); else live.add(c.path);
        await pullOne(c.path, () => applyChange(r, c));
      }
      await lock(() => { if (journal.due()) journal.compact(); });
      epoch = page.epoch;
      since = page.seq;
      if (!full) { state.seq = page.seq; state.epoch = page.epoch; await lock(dirty); }
      if (!page.more) break;
    }
    if (full) {
      // A path the full listing leaves out may be one the server deleted while its index was
      // lost, or one a different or restored server never had: the two cannot be told apart, so
      // it is sent again as new rather than deleted here.
      await lock(() => {
        for (const p of Object.keys(files)) {
          if (files[p].version === null || live.has(p)) continue;
          files[p].version = null;
          if (files[p].hash === null) delete files[p];
          else if (!journal.latest(p)) journal.append('put', p);
        }
        trace('sync pull', 'full read done');
        state.epoch = epoch; state.seq = since; dirty();
      });
    }
    await lock(relist);
  }

  // --- running
  let running: Promise<void> | null = null;
  // what was asked for while running: a tick covers a push, so a tick wins
  let wanted: (() => Promise<void>) | null = null;
  let timer: NodeJS.Timeout | null = null;
  let nudgeTimer: NodeJS.Timeout | null = null;

  async function guarded(fn: (r: Remote) => Promise<void>): Promise<void> {
    const r = remote;
    if (!r) return;
    open();
    try {
      await fn(r);
      if (online !== true) trace('sync', `connected to ${r.url}`);
      online = true;
      lastSync = new Date().toISOString();
    } catch (err) {
      if (!(err instanceof SyncOffline)) throw err;
      // being offline is a state, not an error: status() reports it, and sync.log says when
      if (online !== false) trace('sync', `server not reachable, keeping edits in the journal: ${err.message}`);
      online = false;
    }
  }

  function run(fn: () => Promise<void>): Promise<void> {
    if (running) {
      if (wanted !== tickNow) wanted = fn;
      return running;
    }
    running = (async () => {
      try {
        for (let next: (() => Promise<void>) | null = fn; next; next = wanted, wanted = null) await next();
      } finally { running = null; }
    })();
    return running;
  }

  async function tickNow(): Promise<void> {
    await sync.scan();
    await guarded(async (r) => { await pushNow(r); if (afterPush) await afterPush(r); await pullNow(r); await pushNow(r); });
  }
  const pushRun = () => sync.push();
  const pullRun = () => sync.pull();

  const sync: Sync = {
    root,
    setRemote(r) { remote = r; online = null; },
    remote: () => remote,
    async write(scopes, fn, copies) {
      const out = await lock(async () => {
        open();
        try { return await fn(); } finally {
          // the write itself happened: a scan that fails is logged, and the next full scan catches up
          try { scanNow(scopes); if (copies) scanNow([copies.folder], copies.heldBy); } catch (err) { log('sync scan', err); }
        }
      });
      sync.nudge();
      return out;
    },
    scan: (scopes = ['']) => lock(() => { open(); scanNow(scopes); }),
    push: () => guarded(pushNow),
    pull: () => guarded(pullNow),
    tick: () => run(tickNow),
    nudge() {
      if (!remote || nudgeTimer) return;
      nudgeTimer = setTimeout(() => { nudgeTimer = null; run(pushRun).catch((err) => log('sync push', err)); }, nudgeDelayMs);
      nudgeTimer.unref?.();
    },
    start(intervalMs = 30_000) {
      if (timer) return;
      const go = () => { sync.tick().catch((err) => log('sync', err)); };
      go();
      timer = setInterval(go, intervalMs);
      timer.unref?.();
    },
    async stop() {
      if (timer) clearInterval(timer);
      if (nudgeTimer) clearTimeout(nudgeTimer);
      timer = null; nudgeTimer = null;
      await running?.catch(() => undefined);
      await lock(() => saveNow());
    },
    saveIndex: () => saveNow(),
    refresh: () => run(pullRun),
    versions: () => { open(); return new Map(Object.entries(files).map(([p, f]) => [p, f.version])); },
    async writeHeld(fn, sentAt) {
      const out = await lock(async () => {
        open();
        // an edit made outside the store since the last scan is journalled before the op, or it
        // would count as the op's own and be replaced by the server's copy; if this fails, the op does not run
        scanNow(['']);
        const before = new Map([...journal.pending()].map(([p, e]) => [p, e.id]));
        let value: Awaited<ReturnType<typeof fn>>;
        try { value = await fn(); } finally {
          try { scanNow(['']); } catch (err) { log('sync scan', err); }
        }
        const touched: Touched[] = [];
        const mixed: string[] = [];
        for (const [p, e] of journal.pending()) {
          if (before.get(p) === e.id) continue;
          // a file with an unsent edit from before the op now holds both: it goes up as a file.
          // An entry an earlier queued op made is no such edit; one newer than that op's is.
          const moved = sentAt !== undefined && (sentAt.get(p) ?? null) !== (files[p]?.version ?? null);
          if ((before.get(p) ?? 0) > (held.get(p) ?? 0)) mixed.push(p); else touched.push({ path: p, upTo: e.id, ...(moved ? { moved } : {}) });
        }
        if (!mixed.length) for (const t of touched) held.set(t.path, t.upTo);
        return { out: value, touched: mixed.length ? [] : touched, mixed };
      });
      return out;
    },
    hold(touched) { for (const t of touched) held.set(t.path, Math.max(held.get(t.path) ?? 0, t.upTo)); },
    unhold(touched) { for (const t of touched) if ((held.get(t.path) ?? 0) <= t.upTo) held.delete(t.path); },
    release: (touched, server, refused) => lock(() => {
      open();
      const at = new Date().toISOString();
      for (const { path: p, upTo, moved } of touched) {
        if ((held.get(p) ?? 0) <= upTo) held.delete(p);
        localFirst(p); // an edit made outside the store during the op's round trip becomes a local edit first
        const latest = journal.latest(p);
        const newer = latest !== undefined && latest.id > upTo;
        const got = server.get(p) ?? null;
        if (refused === null && !newer && latest) {
          // the server's version is still the one this copy was based on: the op did not change it there
          const base = files[p]?.version ?? latest.base ?? null;
          if (!moved && (got?.version ?? null) === base) { trace('sync ops', `${p} changed while an op ran here, but not by it: it goes up as a file`); continue; }
          if (latest.op === 'put' && holdsMore(p, fs.readFileSync(localPath(root, p)), got?.bytes ?? null, { prose: true })) {
            if (!p.endsWith('.json')) { trace('sync ops', `${p} has words the server's copy lacks: it goes up as a file`); continue; }
            const kept = keepLocal(p, at);
            record({ at, path: p, kind: 'stale', ...(got ? { version: got.version } : {}), ...(kept ? { kept } : {}) });
          }
        }
        if (refused !== null) {
          // kept even when a later write of the file stands: what replaces that one would take these words too
          const kept = keepLocal(p, at);
          if (!newer) keepCopies(p);
          record({ at, path: p, kind: 'refused', code: refused, ...(kept ? { kept } : {}) });
        }
        if (newer) continue;
        if (got) writeServerCopy(p, got);
        else { const file = localPath(root, p); fs.rmSync(file, { force: true }); pruneEmptyFolders(file); delete files[p]; }
        if (latest) journal.ack(p, upTo);
      }
      dirty();
    }),
    setAfterPush(fn) { afterPush = fn; },
    pending: () => { open(); return [...journal.pending().keys()]; },
    clashes: readClashes,
    status: () => { open(); return { pending: journal.pending().size, clashes: clashCount, online, lastSync }; },
    trace: (source, line) => { open(); trace(source, line); },
    keepAside(p, why) {
      open();
      const at = new Date().toISOString();
      const kept = keepLocal(p, at);
      record({ at, path: p, kind: 'stale', code: why, ...(kept ? { kept } : {}) });
    },
  };
  return sync;
}
