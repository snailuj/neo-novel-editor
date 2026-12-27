import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appendLineDurable, writeFileDurable } from '../durable.ts';
import type { Log } from '../types.ts';
import { blobId } from './blob.ts';
import { entryOf, holders, isEmpty, staysOf } from './first-connect.ts';
import { openJournal, type Journal, type OpenSave } from './journal.ts';
import { chaptersOf, isList, isMerged, listedIn, mergeList, mergeStale, withChapters } from './lists.ts';
import { besideNote, isNote, noteBeside, secondName, titleKey } from './notes.ts';
import { holdsMore } from './words.ts';
import { foldKey, inListsCase, isLeftover, isSynced, localPath, readFolders, wirePath } from './paths.ts';
import { SyncOffline, type Change, type ChangesPage, type PutResult, type Refused, type Remote, type ServerSync } from './remote.ts';

// Keeps the local copy and the server in step (brief: Cache-And-Journal).
//
// - A local write runs under the lock, then a scan of what it could have touched journals each
//   file whose bytes the index does not know. Network calls never hold the lock, so writing
//   never waits on the server.
// - push sends the current bytes of each journalled path with the indexed version as its base.
// - pull applies the server's changes to every path with nothing pending.
// - A clash (412) keeps the server copy and files the local bytes under .neo-sync/clashes/.
//   Book lists, Darlings and comments are merged instead (lists.ts), and a new note whose name
//   another device took meanwhile is kept beside that one under a name of its own (`besideIt`).
// - A server may serve only the folders it lists. The list is asked for before anything is sent
//   (`learn`), and gives a name at the top its spelling on a disk that ignores case (`asListed`). A path outside it waits as if this device were offline for it: its file, its index
//   entry and its journal entries stay as they are until its name is on the list again.
// - The first connect of a device sends its files only to an empty server (`firstConnect`). Those another
//   server lacks do not travel until it has a file of that name or the writer has them uploaded.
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
  /** size:mtime:ctime:inode of the local file when `hash` was taken, so an unchanged file is not read. */
  stamp: string;
  /** A server seq at which it had `version`, when newer than the last pull's; -1 when a crash lost it. */
  seq?: number;
  /** A new note given this name because the server had its own in another case; it is given no third one for that. */
  renamed?: true;
  /** It was here when this device first connected, so it is an older copy of the server's file of that name, not a new note beside it. */
  old?: true;
}

/** `journalAt`: the journal's next id when the index was saved; version lines from there on are newer. */
interface SyncState { format: 1; epoch: string | null; seq: number; files: Record<string, FileState>; journalAt?: number; retry?: string[];
  /** Chapter files in no list, and since when (`listChapters`); OUTLIVED or REWRITTEN for one that need not wait. */
  unlisted?: Record<string, number>;
  /** Chapters a list here names that have no file here, and since which pull; NO_FILE for one with none to wait for. */
  missing?: Record<string, number>;
  /** What the server last said it serves (paths.ts); none: everything. */
  folders?: string[];
  /** Whether the first connect has settled which files go up. */
  joined?: true;
  /** The names of what stays on this device since then (first-connect.ts). */
  stays?: string[];
}

/** In place of the epoch the index was read at, once the server's list is another. */
const OTHER_LIST = 'of another list';

/** A push or a pull stops asking after this many failed requests in a row: they are not about one file. */
export const STOP_AFTER = 3;
/** A save that failed this often in a row gives way to newer text of its file. */
const GIVE_UP_AFTER = 3;
/** The most bytes of unsent edits held in memory while an op runs here. */
const AHEAD_BYTES = 64 * 1024 * 1024;
/** A book's list goes without a new chapter whose file has failed to go this often in a row. */
const LIST_WAITS = 3;

/** How long a chapter file may be in no list before it is put in one: its list, or its delete, may still be on the way from the device that made or deleted it. */
const UNLISTED_MS = 10 * 60_000;
/** Words from two devices met over a chapter's delete: only a list that names it with nothing left to send or fetch ends this. */
const OUTLIVED = 0;
/** This device put the chapter in the list itself, or pulls have found no file for it for UNLISTED_MS: it is blank. */
const NO_FILE = 0;
/** Its file was written here again after it went: the next list written here says whether it is wanted. */
const REWRITTEN = 1;

export interface Clash {
  at: string;
  path: string;
  /** stale: both sides changed it; deleted-here: deleted here, changed there; refused: the server will not take it; merged: the server took it in but left words out. */
  kind: 'stale' | 'deleted-here' | 'refused' | 'merged';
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
 * the op's result already. `aside`: its bytes were kept under clashes/ by a release not finished yet.
 * `made`: the version of the bytes the op left here. `lent`: the server has been given those bytes.
 */
export interface Touched { path: string; upTo: number; made?: string; moved?: true; aside?: true; lent?: true }

/** A note's files under their new name: what the old path's latest entry was, and what it is now. */
export type Moved = Map<string, { path: string; was: number; now: number }>;

/** Words written in a page before an op changed it here, to be sent before the op: the page's bytes then, kept by version under ahead/, and the entry they had. */
export interface Ahead { path: string; upTo: number; version: string }

/** A file as fetched, and a server seq at which it was that. */
export interface Fetched { bytes: Uint8Array; version: string; seq: number }

/**
 * Why the last cycle stopped: nobody answered, something answered with an error, the server holds its
 * library for a repair, a folder here cannot be looked into (`SyncStatus.waitsFor`), or this computer
 * could not read or write its own copy (a full disk, say).
 */
export interface SyncError { kind: 'network' | 'http' | 'paused' | 'unreadable' | 'local'; status: number | null; message: string }

export interface SyncStatus {
  pending: number; clashes: number; online: boolean | null; lastSync: string | null;
  /** How many books, notes and other files are on this device only (`Sync.staying`). */
  staying: number;
  /** A folder of the library that cannot be looked into, '' for the library itself. Sync stands still until it can be. */
  waitsFor: string | null;
  /** A cycle or a send is talking to the server now. */
  trying: boolean;
  pendingPaths: string[];
  /** When the longest-waiting of the pending entries was written; null when nothing is pending. */
  oldestPendingAt: string | null;
  lastAttemptAt: string | null;
  /** The next tick, counted from the last try; null unless started. */
  nextAttemptAt: string | null;
  lastError: SyncError | null;
  /** Files the server has that could not be fetched or written here yet; each pull tries them again. */
  retryPaths: string[];
  /** Files in folders the server does not serve, with words it does not have: they stay on this computer. As of the last full scan, sorted. */
  notServedPaths: string[];
  /** The whole library being read again: files listed so far. The server does not say how many there are. */
  resync: { running: true; checked: number; total: number | null } | null;
  /** The server's backup, as last heard. `since`: when it stopped being well. */
  history: (ServerSync & { since: string | null }) | null;
}

/** Something that stays on this device: a book's folder, a note, or another file by its path (`.neo`: the app's own records), and how many files of it do. `part`: the server has the note or book, and only these files of it, such as its comments, are here alone. */
export interface Staying { path: string; files: number; part?: true }

/** What became of a file sent: `whole` is on the server with every word, `part` was merged with words left out, `none` was refused. */
export type Sent = 'whole' | 'part' | 'none';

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
   * `about`: a page the server has or will have by then. The unsent edits are then kept as they were before the op and
   * come back as `ahead`, for `sendAhead` before the op goes up, and the op holds what it changed after all.
   */
  writeHeld<T>(fn: () => Promise<T> | T, sentAt?: ReadonlyMap<string, string | null>, about?: string): Promise<{ out: T; touched: Touched[]; mixed: string[]; ahead: Ahead[] }>;
  /** Sends words kept by `writeHeld`. Once it returns they are on the server, or kept aside with a clash record; it throws SyncOffline while they cannot go. */
  sendAhead(r: Remote, ahead: Ahead): Promise<void>;
  /**
   * Before `release`, for a page written on since the op: when the server's result is not the one the op had here
   * (another device's words are in it), gives the server the bytes the op left here, so it can merge what was written on them.
   */
  lend(r: Remote, touched: Touched, version: string): Promise<void>;
  /** Whether `p` waits because the server does not list it. */
  offList(p: string): boolean;
  /** Asks the server for its list now. */
  askList(r: Remote): Promise<void>;
  /** Told, inside the lock, when a note's files are taken over to another name here, before the old ones go. None are listed when only the name the file goes by changes. */
  setOnMoved(fn: ((moved: Moved, from: string, to: string) => void) | null): void;
  /** The server's spelling of `p`, where the disk here takes another one for the same file; `p` itself when it has none. */
  serversName(p: string): string;
  /** `p` with its folder spelled as the server has it, where the disk here ignores case. */
  inServersFolder(p: string): string;
  /** Drops the kept bytes of every version not named here, but for those of an op this has not been told of yet. */
  keepAhead(versions: Iterable<string>): void;
  /** The server version each file of the copy is based on. */
  versions(): Map<string, string | null>;
  /** Holds paths again, as the ops journal lists them after a restart. */
  hold(touched: Touched[]): void;
  /** Lets held paths go up as files after all: the server does not serve their op. */
  unhold(touched: Touched[]): void;
  /** Whether any of these was written again after the op, by something that is not one. */
  writtenSince(touched: Touched[]): boolean;
  /**
   * Ends a hold: the server's copy of each path (null: it has none) replaces the local one,
   * whose entries close. After an accepted op that copy is the op's own result; after a
   * refused one (`refused` names why) the local bytes are kept aside first, with a clash record. A path written again since
   * keeps that newer edit, which is sent as usual, on top of the op's result as it was here. That is
   * the server's copy, or a copy the server was lent (`lend`); a page that needs lending and has not been waits. So does a path the accepted op did not change
   * on the server, and a page with words the server's copy lacks: something else changed it
   * while the op ran here. A JSON file with such words is kept aside instead, as sending it
   * would add the op's own entry a second time under its local id.
   * Answers the paths still held, to call again with: those with no entry in `server` (it could
   * not be fetched; a refused op's bytes are kept aside all the same) and those that could not be
   * read or written here. `ahead`: what was sent before the op; its words have been dealt with.
   * `goesUp`: told of a path whose newer edit stands over a refused op, while its file cannot be sent yet: the op's words are in it.
   */
  release(touched: Touched[], server: Map<string, Fetched | null>, refused: string | null, ahead?: Ahead[], goesUp?: (path: string) => void): Promise<Touched[]>;
  /** Work for each tick after the files are sent and before the pull: the ops queue's send. */
  setAfterPush(fn: ((r: Remote) => Promise<void>) | null): void;
  /**
   * Runs before each send of a file's bytes, with its path; a SyncOffline from it leaves the file for a later send.
   * What it answers is told once what became of the file. It hears nothing while that is open.
   */
  setBeforePut(fn: ((r: Remote, path: string) => Promise<((sent: Sent) => void) | void>) | null): void;
  /** The paths with something to send; not one the server does not list, which waits for its name. */
  pending(): string[];
  clashes(): Clash[];
  /** What was here when this device first connected to a server that had files, and which that server lacks. */
  staying(): Staying[];
  /** Has these of `staying`, by their path, go up as new files; all of them when none are named. */
  upload(paths?: string[]): Promise<void>;
  status(): SyncStatus;
  /** Calls `fn` after anything `status()` or `clashes()` answers has changed. Returns the unsubscribe. */
  onChange(fn: () => void): () => void;
  /** Runs a tick, or joins the one running, and answers whether the server answered. */
  tryNow(): Promise<{ ok: boolean; reason: string | null }>;
  /** A routine line for .neo-sync/sync.log. */
  trace(source: string, line: string): void;
  /** Whether chapter `p` has no file here because it is still to come: another device's list named it first. */
  onItsWay(p: string): Promise<boolean>;
  /** Keeps the local bytes of `p`, or `text`, aside with a clash record, before a write that replaces part of them. Without `text`, call it inside `write`. */
  keepAside(p: string, why: string, text?: string): void;
}

/** The stamp of a file just written; an empty one, which has the next scan read it, when the disk will not show it now. */
function stampAt(file: string): string {
  try { return stampOf(fs.statSync(file, { bigint: true })); } catch { return ''; }
}
/** Whether the disk says there is no such file, or can have none of that name. Any other failure is of the moment: Windows refuses to show a file while another program has it. */
const isGone = (err: unknown): boolean => ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'EINVAL'].includes((err as NodeJS.ErrnoException).code ?? '');

export interface SyncOptions {
  /** The clock; tests move it. */
  now?: () => number;
  root: string;
  log: Log;
  remote?: Remote | null;
  /** How long after a change the index is saved; tests pass 0. */
  saveDelayMs?: number;
  nudgeDelayMs?: number;
  platform?: string;
}

const CLOCK_STEP_MS = 2000;
const FRESH = '~';
// ctime as well as mtime: an edit can keep the size and set the modified time back, but
// changing the bytes or the times always moves the change time
const stampOf = (st: fs.BigIntStats) => {
  // A disk's clock moves in steps (up to 16 ms on Windows, 2 s on FAT). A file changed this lately can change
  // again, at the same length, with the same times, so its stamp is marked and the next scan reads it.
  const age = Date.now() - Number(st.ctimeNs / 1_000_000n);
  return `${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.ino}${Math.abs(age) < CLOCK_STEP_MS ? FRESH : ''}`;
};
const sameTimes = (a: string, b: string) => a.replace(FRESH, '') === b.replace(FRESH, '');

export function createSync({ root, log, remote: initialRemote = null, saveDelayMs = 2000, nudgeDelayMs = 1000, platform = process.platform, now = Date.now }: SyncOptions): Sync {
  const dir = path.join(root, SYNC_DIR);
  const stateFile = path.join(dir, 'state.json');
  const clashFile = path.join(dir, 'clashes.jsonl');
  const traceFile = path.join(dir, 'sync.log');
  let remote = initialRemote;
  let online: boolean | null = null;
  let lastSync: string | null = null;
  let lastAttemptAt: string | null = null;
  let lastError: SyncError | null = null;
  let inFlight = 0;
  let resync: SyncStatus['resync'] = null;
  let history: SyncStatus['history'] = null;
  async function readHistory(r: Remote): Promise<void> {
    let said: ServerSync | undefined;
    try { said = (await r.state()).history?.sync; } catch (err) { log('sync history', err); return; }
    const well = said && (said.state === 'ok' || said.state === 'off');
    const next = said ? { ...said, since: well ? null : history?.since ?? new Date(now()).toISOString() } : null;
    if (JSON.stringify(next) === JSON.stringify(history)) return;
    history = next;
    changed();
  }
  /** A full read starting, or starting over. */
  const resyncing = (): void => { resync = { running: true, checked: 0, total: null }; changed(); };
  let interval = 0;
  const listeners = new Set<() => void>();
  function changed(): void {
    for (const fn of listeners) { try { fn(); } catch (err) { log('sync change', err); } }
  }

  // Opened on first use, not when made, so making the store for a library that is not there
  // yet (the error log asks for one) never creates a folder. Every public method opens first.
  let journal!: Journal;
  let state!: SyncState;
  let files!: Record<string, FileState>;
  let clashCount = 0;
  /** Whether this disk takes two spellings that differ by case only for one file, as Windows and a Mac do. */
  let ignoresCase = false;
  const held = new Map<string, number>();
  let afterPush: ((r: Remote) => Promise<void>) | null = null;
  let beforePut: Parameters<Sync['setBeforePut']>[0] = null;
  let onMoved: ((moved: Moved, from: string, to: string) => void) | null = null;
  function readIndex(): SyncState {
    const none = (): SyncState => ({ format: 1, epoch: null, seq: 0, files: {}, stays: readStays() });
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as SyncState;
      if (raw.format !== 1 || !raw.files || typeof raw.files !== 'object') throw new Error('not a state this version reads');
      return raw;
    } catch (err) {
      if (isGone(err)) return none();
      log('sync state', `unreadable, rebuilding from the local copy: ${(err as Error).message}`);
      return { ...none(), joined: true }; // it was in use, so this is no first connect
    }
  }
  function open(): void {
    if (journal) return;
    fs.mkdirSync(dir, { recursive: true });
    ignoresCase = sameFile(dir, path.join(root, SYNC_DIR.toUpperCase()));
    // a library that keeps its history commits every file git is not told to leave out
    const ignore = path.join(dir, '.gitignore');
    // one that can only be read has nothing to commit, and still opens
    try { if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n'); } catch (err) { log('sync folder', `could not write ${ignore}: ${(err as Error).message}`); }
    state = readIndex();
    files = state.files;
    stays = new Map(state.stays?.map((name) => [keyOf(name), name]));
    clashCount = readClashes().length;
    journal = heard(openJournal(path.join(dir, 'journal.jsonl'), log, { beforeCompact: () => saveNow() }));
    // What each file is based on, as learned after the index was last saved (a crash lost it from
    // the index). A pull's line goes down before its file, so it counts only if the file has those
    // bytes; an edit's entry says itself what it was made on.
    const lost = (id: number) => id >= (state.journalAt ?? 0);
    for (const [p, lines] of journal.versions()) {
      for (const { version, id, by, seq = -1 } of lines) {
        if (!lost(id) || (by === 'pull' && !(version && holds(p, version)))) continue;
        if (version === null) { if (files[p]) files[p].version = null; continue; }
        files[p] = { version, hash: version, stamp: '', seq };
      }
    }
    for (const [p, { id, op, base }] of journal.pending()) {
      const lines = journal.versions().get(p) ?? [];
      if (!lost(id) || base === undefined || lines.some((l) => l.id > id && l.by === 'send')) continue;
      files[p] = { hash: files[p]?.hash ?? (op === 'delete' ? null : ''), stamp: files[p]?.stamp ?? '', version: base, seq: lines.find((l) => l.version === base)?.seq ?? -1 };
    }
    sweepSends();
    letStay();
  }

  /** The journal, telling listeners whenever what is pending changes. */
  function heard(j: Journal): Journal {
    const closing = (p: string, fn: () => void): void => {
      const had = j.latest(p);
      fn();
      if (had && !j.latest(p)) changed();
    };
    return {
      ...j,
      append: (...args) => { const entry = j.append(...args); changed(); return entry; },
      ack: (p, upTo) => closing(p, () => j.ack(p, upTo)),
      landed: (p, version, upTo, seq) => closing(p, () => j.landed(p, version, upTo, seq)),
    };
  }

  // --- one file, two spellings
  // On a disk that ignores case, `wiki/Page.html` and the server's `Wiki/Page.html` are one file. It goes
  // by the name the server has for it, however the folder here is spelled: taken for a second
  // file it would be sent as new, and removing either one would remove both.
  function sameFile(a: string, b: string): boolean {
    try {
      const [x, y] = [fs.statSync(a, { bigint: true }), fs.statSync(b, { bigint: true })];
      return x.ino === y.ino && x.dev === y.dev;
    } catch { return false; }
  }
  /** The known paths by how a disk that ignores case tells them apart; empty on any other. */
  function spellings(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    if (ignoresCase) for (const q of Object.keys(files)) if (files[q].hash !== null) out.set(foldKey(q), [...(out.get(foldKey(q)) ?? []), q]);
    return out;
  }
  /** The other path the index has for the file at `p`, the server's own first. */
  function otherName(p: string, known = spellings()): string | undefined {
    const others = (known.get(foldKey(p)) ?? []).filter((q) => q !== p && files[q] && sameFile(localPath(root, p), localPath(root, q)));
    return others.find((q) => files[q].version !== null) ?? others[0];
  }
  /** The folders the server has files in, by how a disk that ignores case tells them apart. */
  function serverFolders(): Map<string, string> {
    return ignoresCase ? foldersOf(Object.keys(files).filter((q) => files[q].version !== null && travels(q))) : new Map();
  }
  function foldersOf(paths: string[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const q of paths) for (let i = q.indexOf('/'); i > 0; i = q.indexOf('/', i + 1)) out.set(foldKey(q.slice(0, i)), q.slice(0, i));
    return out;
  }
  /** The path in the server's spelling of its folder, or of as much of it as the server has or lists. */
  function inServersFolder(here: string, folders = serverFolders()): string {
    const p = asListed(here);
    for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) {
      const dir = folders.get(foldKey(p.slice(0, i)));
      if (dir !== undefined) return dir + p.slice(i);
    }
    return p;
  }
  /** `p` in the folder the server refused it for (`case_clash`), where the disk here takes the two folders for one; `p` itself when the server does not list that one. */
  function inRefusersFolder(p: string, out: Refused): string {
    if (!ignoresCase || out.code !== 'case_clash' || out.path === undefined) return p;
    const there = inServersFolder(p, foldersOf([out.path]));
    return travels(there) ? there : p;
  }
  /** Takes the file of `p` away here, unless it is known by another name too: then only this name goes. */
  function removeHere(p: string): void {
    if (otherName(p) !== undefined) return;
    const file = localPath(root, p);
    fs.rmSync(file, { force: true });
    pruneEmptyFolders(file);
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

  // --- what travels: all of the library, or the part of it the server lists, but for what stays here since the first connect
  const travels = (p: string) => isSynced(p, state.folders) && !staysHere(p);
  /** `p` with its name at the top spelled as in the server's list, where the disk here takes the two for one. */
  const asListed = (p: string) => (ignoresCase && state.folders ? inListsCase(p, state.folders) : p);
  /** The journal's latest entries that can go out now. The delete of a file moved to a name off the list waits with that name. */
  const sendable = () => [...journal.pending()].filter(([p, e]) => travels(p) && (e.after === undefined || !journal.latest(e.after) || travels(e.after)));
  /** The epoch the list is from. */
  let listedAt: string | null = null;
  /** How many times the list has changed. */
  let lists = 0;
  let unreadable = '';
  /** The names at the top logged as outside the list, with words here that the server does not have. */
  const told = new Set<string>();
  /** Each file found by the last full scan outside the list with words the server does not have. */
  let notServed: string[] = [];
  /** Why each folder the last full scan could not list was skipped; `saidUnread` is what has been logged. */
  let unread: string[] = [];
  const saidUnread = new Set<string>();

  /** Asks the server what it serves. A list that cannot be read is no reason to send everything: the sync waits, and it is logged once. */
  async function learn(r: Remote): Promise<void> {
    const said = await r.state();
    let folders: string[] | undefined;
    try { folders = readFolders(said.folders); } catch (err) {
      const why = (err as Error).message;
      if (why !== unreadable) log('sync folders', `${why}: nothing is sent or fetched until the server says it another way`);
      unreadable = why;
      throw new SyncOffline(why, { whole: true, cause: err });
    }
    unreadable = '';
    await lock(() => {
      listedAt = said.epoch;
      if (JSON.stringify(folders) !== JSON.stringify(state.folders)) relist(folders);
    });
  }

  /**
   * Takes another list. What comes off it is left as it is. What was deleted here while its name
   * was off the list was deleted on this device only, so it is forgotten and comes from the server again.
   */
  function relist(folders: string[] | undefined): void {
    const before = state.folders;
    state.folders = folders;
    lists += 1;
    const cameBack = (p: string) => travels(p) && !isSynced(p, before);
    // The next pull reads everything, and so fetches these too, also from a server that is back at the
    // epoch of its old list. Not null: that is a device that never read the library (`besideIt`).
    if (state.epoch !== null) state.epoch = OTHER_LIST;
    // a retry could take a file the server's new index has lost for one deleted there
    state.retry = state.retry?.filter((p) => travels(p) && !cameBack(p));
    for (const p of Object.keys(files)) if (cameBack(p) && files[p].hash !== null && !fs.existsSync(localPath(root, p))) delete files[p];
    saveNow();
    told.clear();
    // what was found under a spelling the list has another of goes by that one from here on, before anything is sent
    // and what the list no longer has is told from now on, not from the next scan
    if (ignoresCase) scanNow(['']); else filesIn('');
    trace('sync folders', `the server serves ${folders ? folders.join(', ') : 'everything'}; ${Object.keys(files).filter((p) => !travels(p)).length} files known here do not travel, ${journal.pending().size - sendable().length} with edits that wait for their name`);
  }

  /** A page of changes, made under the list this device goes by: a server that started again since may have another. */
  async function changesPage(r: Remote, since: number): Promise<ChangesPage> {
    let page = await r.changes(since);
    if (page.epoch !== listedAt) { await learn(r); page = await r.changes(since); }
    if (page.epoch !== listedAt) throw new SyncOffline('the server keeps starting again');
    return page;
  }

  // --- the first connect: what this device had before it (first-connect.ts)
  /** `state.stays` by how the disk here tells names apart. */
  let stays = new Map<string, string>();
  let counted: Staying[] | null = null;
  let waitsFor: string | null = null;
  const keyOf = (p: string) => (ignoresCase ? foldKey(p) : p);
  const staysHere = (p: string) => stays.size > 0 && holders(p).some((h) => stays.has(keyOf(h)));
  type Missed = (at: string, err: unknown) => void;
  /** Sync stands still rather than take what is in there for gone. */
  function standStill(at: string, err: unknown): never {
    const why = `${at || 'the library'} could not be looked into: ${(err as Error).message}`;
    if (waitsFor !== at) log('sync', `${why}. Nothing is sent or fetched until it can be`);
    waitsFor = at;
    throw new SyncOffline(why, { whole: true, code: 'unreadable', cause: err });
  }
  /** Every library file under `folder` by its path here, listed by the server or not. `missed` hears of a folder that could not be looked into. */
  function filesUnder(folder: string, missed: Missed = () => undefined): string[] {
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(path.join(root, folder), { withFileTypes: true }); } catch (err) { if (!isGone(err)) missed(folder, err); }
    return ents.flatMap((e) => {
      const p = wirePath(root, path.join(root, folder, e.name));
      if (!isSynced(p)) return [];
      return e.isDirectory() ? filesUnder(p, missed) : e.isFile() ? [p] : [];
    });
  }
  /** The files here that `name` holds. */
  const heldFiles = (name: string, missed?: Missed): string[] => (name.endsWith('/')
    ? [name, `.neo/${name}`].flatMap((folder) => filesUnder(folder.slice(0, -1), missed))
    : [name, ...(isNote(name) ? besideNote(name) : [])].filter((p) => fs.existsSync(localPath(root, p))));
  /** A second copy of the names, for when the index cannot be read: without them all of it would go up. */
  const staysFile = path.join(dir, 'stays.json');
  function readStays(): string[] {
    try { return (JSON.parse(fs.readFileSync(staysFile, 'utf8')) as string[]).filter((name) => typeof name === 'string'); } catch (err) {
      if (!isGone(err)) log('sync state', `the names of what stays on this device could not be read: ${(err as Error).message}`);
      return [];
    }
  }
  function holdStays(names: Iterable<string>): void {
    stays = new Map([...names].map((name) => [keyOf(name), name]));
    counted = null;
    state.stays = stays.size ? [...stays.values()] : undefined;
    try { writeFileDurable(staysFile, JSON.stringify([...stays.values()]), platform); } catch (err) { log('sync state', `the second copy of what stays was not saved: ${(err as Error).message}`); }
  }
  function setStays(names: Iterable<string>): void {
    holdStays(names);
    saveNow();
    changed();
  }
  /** Drops the names whose file is gone here, so that what takes such a name later travels as any other. What else such a name held stays under its own. */
  function dropGone(): void {
    const gone = [...stays.values()].filter((name) => {
      try { fs.statSync(path.join(root, name)); return false; } catch (err) { return isGone(err); }
    });
    // a library whose drive is away has lost nothing
    if (!gone.length || !fs.existsSync(dir)) return;
    try { setStays([...stays.values()].filter((name) => !gone.includes(name)).concat(gone.flatMap((name) => heldFiles(name)))); } catch (err) {
      log('sync state', `what stays here was not saved, and will be with the next change: ${(err as Error).message}`); // no reason to refuse the writer's save
    }
  }
  /** Whether the server lists the place of a name. */
  const isListed = (name: string) => isSynced(asListed(name.endsWith('/') ? `${name}_` : name), state.folders);
  /** Has the journal and the index forget what stays, so nothing waits for it. The names are saved first: a stop in between does this again. */
  function letStay(): void {
    if (!stays.size) return;
    for (const p of new Set([...journal.pending().keys(), ...Object.keys(files)])) {
      if (!staysHere(p)) continue;
      const latest = journal.latest(p);
      if (latest) journal.ack(p, latest.id);
      held.delete(p);
      delete files[p];
    }
    dirty();
  }

  /** Every file the server has that travels, as one reading of its whole list; the next pull starts from its beginning again. */
  async function serverFiles(r: Remote): Promise<Set<string>> {
    const live = new Set<string>();
    let epoch: string | null = null;
    for (let since = 0, more = true, reads = 0; more;) {
      const page = await changesPage(r, since);
      if (epoch !== null && page.epoch !== epoch) {
        if ((reads += 1) > STOP_AFTER) throw new SyncOffline('the server keeps starting again');
        epoch = null; since = 0; live.clear();
        continue;
      }
      for (const c of page.changes) if (c.version === null) live.delete(c.path); else if (travels(c.path)) live.add(c.path);
      ({ epoch, seq: since, more } = page);
    }
    return live;
  }

  /** Before anything is sent for the first time: settles, once, which of the files here go up. */
  async function firstConnect(r: Remote): Promise<void> {
    if (state.joined || state.epoch !== null || Object.values(files).some((f) => f.version !== null)) return;
    const there = await serverFiles(r);
    const empty = await isEmpty(there, async () => (await r.get('library.json'))?.bytes);
    await lock(() => {
      scanNow(['']);
      // by name, so one that cannot be read now counts too, and so does one in a folder the server may list later
      const goes = (p: string) => empty && travels(asListed(p));
      const here = filesUnder('', (at, err) => { if (!goes(`${at}/_`)) standStill(at, err); }).filter((p) => !goes(p));
      state.joined = true;
      for (const p of here.map(asListed)) if (travels(p)) (files[p] ??= { version: null, hash: '', stamp: '' }).old = true;
      setStays(staysOf(here, there, keyOf));
      letStay();
      if (!empty && stays.size) log('sync', `the server has files already, so ${sync.staying().length} books, notes and other files it lacks stay on this device until they are uploaded from here`);
    });
  }

  /** The server has a file at `p` now, so the one here, if any, stays no longer: it is an older copy of that. */
  function meets(p: string): void {
    const names = holders(p).map((h) => stays.get(keyOf(h))).filter((name) => name !== undefined);
    if (!names.length) return;
    const others = names.flatMap((name) => heldFiles(name, standStill)).filter((q) => keyOf(q) !== keyOf(p));
    setStays([...stays.values()].filter((name) => !names.includes(name)).concat(others));
    localFirst(p);
    if (files[p]) files[p].old = true;
  }
  /** Whether a pull takes in the change of `p`. */
  async function takesIn({ path: p, version }: Change): Promise<boolean> {
    if (version !== null && isSynced(p, state.folders) && staysHere(p)) await lock(() => meets(p));
    if (travels(p)) return true;
    trace('sync pull', `skipped ${JSON.stringify(p)}: not a path this device syncs`);
    return false;
  }
  /** Whether chapters that stay here are in the book's list here and not in the server's: its list then stands, or other devices would wait for them. */
  function namesStaying(list: string, server: Uint8Array): boolean {
    const theirs = chaptersOf(server).ids;
    return [...listed(list)?.ids ?? []].some((id) => staysHere(chapterPath(list, id)) && !theirs.includes(id));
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
  /** Journals the delete of a file that a read did not find; false when it is there, or may be. */
  const wentAway = (p: string, err: unknown): boolean => isGone(err) && checkOne(p);

  function noteDelete(p: string, known: FileState | undefined, after?: string): void {
    if (!known || known.hash === null) return;
    // after a crash that lost the index, the delete may be in the journal already, with what it waits for
    if (journal.latest(p)?.op !== 'delete') journal.append('delete', p, known.version, after);
    known.hash = null;
    known.stamp = '';
    trace('sync journal', `delete ${p}`);
    dirty();
  }

  /** Journals `p`, which travels, if its bytes changed; false when the file is there but could not be read. `after` goes on a delete's entry. */
  function checkOne(p: string, after?: string): boolean {
    const file = localPath(root, p);
    let st: fs.BigIntStats | undefined;
    try { st = fs.statSync(file, { bigint: true }); } catch (err) {
      if (!isGone(err)) { trace('sync scan', `could not look at ${p}, looking again on the next scan: ${(err as Error).message}`); return false; }
    }
    const known = files[p];
    if (!st || !st.isFile()) { noteDelete(p, known, after); return true; }
    const stamp = stampOf(st);
    if (known && known.hash !== null && known.stamp === stamp && !stamp.endsWith(FRESH)) return true;
    let bytes: Buffer;
    try { bytes = fs.readFileSync(file); } catch (err) {
      if (known && known.hash !== null && sameTimes(known.stamp, stamp)) return true;
      // not readable now (locked, busy, or gone since the stat): left as the index knows it, so the next scan looks again
      trace('sync scan', `could not read ${p}, looking again on the next scan: ${(err as Error).message}`);
      return false;
    }
    const hash = blobId(bytes);
    if (known && known.hash === hash) { if (known.stamp !== stamp) { known.stamp = stamp; dirty(); } return true; }
    // a chapter written again after its file went (its page was still open): someone wants it
    if ((known?.hash ?? null) === null && !journal.latest(p) && takenOff(p)) outlived(p, REWRITTEN);
    journal.append('put', p, known?.version ?? null);
    files[p] = { ...known, version: known?.version ?? null, hash, stamp };
    trace('sync journal', `put ${p}`);
    if (isList(p) && state.unlisted) for (const id of listed(p)?.ids ?? []) if (state.unlisted[chapterPath(p, id)] !== OUTLIVED) delete state.unlisted[chapterPath(p, id)];
    if (isList(p)) noteOwn(p);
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
    journal.append('put', p, files[p].version);
    trace('sync journal', `put ${p} (changed here, not readable now)`);
    dirty();
  }

  /** Every file under `abs` that travels goes in `out`, as the disk spells it, and in `left` each that does not; a folder that cannot be listed, in `trouble`. */
  function walk(abs: string, out: string[], left: string[], trouble?: string[]): void {
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch (err) {
      if (isGone(err)) return;
      // what is in it is neither sent nor known to have changed: say so, once
      const why = `${wirePath(root, abs) || 'the library folder'} could not be read here: ${(err as Error).message}`;
      if (!saidUnread.has(why)) { saidUnread.add(why); log('sync scan', why); }
      trouble?.push(why);
      return;
    }
    for (const e of ents) {
      const child = path.join(abs, e.name);
      const p = wirePath(root, child);
      if (!isSynced(p) || !(e.isDirectory() || e.isFile())) continue;
      // a folder travels when what is in it does
      const goes = travels(asListed(e.isDirectory() ? `${p}/_` : p));
      if (e.isDirectory()) walk(child, out, left, trouble);
      else (goes ? out : left).push(p);
    }
  }
  const topOf = (p: string) => (noteBeside(p) ?? p).split('/')[0];
  /** Whether a file outside the list holds something the server does not. */
  function onlyHere(p: string): boolean {
    const known = files[p];
    if (!known?.version || journal.latest(p) !== undefined) return true;
    // unchanged since it was the server's version: no need to read it again at every scan
    if (known.hash === known.version && known.stamp && !known.stamp.endsWith(FRESH) && stampAt(localPath(root, p)) === known.stamp) return false;
    return !holds(p, known.version);
  }
  /** Says once of each name at the top outside the list that there are words in it which stay on this device. */
  function sayWhatStays(left: string[]): void {
    const known = left.length ? spellings() : undefined;
    // the rest stays since the first connect (`staying`)
    notServed = left.filter((p) => !isListed(p) && !isLeftover(p) && onlyHere(files[p] ? p : otherName(p, known) ?? p)).sort();
    const count = new Map<string, number>();
    for (const p of notServed) if (!told.has(topOf(p))) count.set(topOf(p), (count.get(topOf(p)) ?? 0) + 1);
    for (const [top, n] of count) {
      told.add(top);
      const like = state.folders!.find((f) => foldKey(f.replace(/\/$/, '')) === foldKey(top));
      log('sync folders', `${top} is not in the server's list${like ? `, which has ${like} in other capitals` : ''}: ${n} file${n === 1 ? '' : 's'} there with words the server does not have stay${n === 1 ? 's' : ''} on this device`);
    }
  }

  /** Each file found, by the name it goes by here. */
  function named(found: string[]): string[] {
    if (!ignoresCase) return found;
    const known = spellings();
    let folders: Map<string, string> | undefined;
    return found.map((p) => {
      if (files[p]?.version != null && travels(p)) return p;
      const other = otherName(p, known);
      if (other !== undefined && (!files[p] || files[other].version !== null)) {
        if (files[p] && !held.has(p)) dropName(p, other); // known by both, and this one the server never had
        return other;
      }
      // new here, in a folder the server has: refused in this spelling, it would never reach another device
      const there = held.has(p) ? p : inServersFolder(p, folders ??= serverFolders());
      if (there !== p && files[p]) dropName(p, there);
      return there;
    });
  }
  /** Forgets a name the server never had, of a file that goes by `to`. */
  function dropName(p: string, to: string): void {
    follow(p, to);
    onMoved?.(new Map(), p, to); // first, so a stop here finds the old name and does this again
    const latest = journal.latest(p);
    if (latest) journal.ack(p, latest.id);
    delete files[p];
    dirty();
  }

  // --- a file moved here is a delete and a new file to the server, and the new one can be refused
  // (its name, its size). So the delete waits (`Entry.after`) until the server has the file under
  // its new name. When it is refused, the server keeps the old one (`keepCopies`).
  /** The new file, not sent yet, that `p`, gone from here, has become: the same file on the disk, or the same bytes. */
  function movedTo(p: string): string | undefined {
    const { hash, stamp } = files[p];
    const inode = (s: string) => /^\d+:\d+:\d+:(\d+)/.exec(s)?.[1];
    const fresh = [...journal.pending()].filter(([q, e]) => q !== p && e.op === 'put' && files[q]?.version === null).map(([q]) => q);
    return fresh.find((q) => inode(stamp) !== undefined && inode(files[q].stamp) === inode(stamp)) ?? fresh.find((q) => hash && files[q].hash === hash);
  }
  /** What waits for `from` waits for `to`, which has its words now. */
  function follow(from: string, to: string): void {
    for (const e of [...journal.pending().values()]) if (e.op === 'delete' && e.after === from) journal.waitFor(e.path, to);
  }

  function scanNow(scopes: string[], after?: string): void {
    counted = null;
    dropGone();
    for (const scope of scopes) {
      const inScope = (p: string) => scope === '' || p === scope || p.startsWith(scope + '/');
      const seen = new Set(named(filesIn(scope)));
      for (const p of seen) if (travels(p)) checkOne(p);
      for (const p of Object.keys(files)) if (travels(p) && inScope(p) && !seen.has(p) && files[p].hash !== null) notSeen(p, after);
    }
  }
  /** The files under `scope`, as the disk spells them. */
  function filesIn(scope: string): string[] {
    const found: string[] = [];
    const left: string[] = [];
    if (scope === '') {
      const trouble: string[] = [];
      walk(root, found, left, trouble);
      unread = trouble;
      sayWhatStays(left);
      return found;
    }
    const abs = localPath(root, scope);
    let st: fs.Stats | undefined;
    try { st = fs.statSync(abs); } catch { /* gone */ }
    if (st?.isDirectory()) walk(abs, found, left); else if (st?.isFile()) found.push(scope);
    return found;
  }
  /** A known file a scan did not come across: deleted or moved, or still there under another spelling. */
  function notSeen(p: string, after?: string): void {
    const to = after ?? (fs.existsSync(localPath(root, p)) ? undefined : movedTo(p));
    const isNew = files[p].version === null;
    checkOne(p, to);
    if (isNew && to !== undefined) follow(p, to);
  }

  // --- applying the server's side to the local copy
  function pruneEmptyFolders(file: string): void {
    for (let d = path.dirname(file); d.startsWith(root + path.sep); d = path.dirname(d)) {
      try { fs.rmdirSync(d); } catch { return; }
    }
  }

  // --- the server's bytes a merged file here is based on, kept so a refused save
  // of it can be merged (lists.ts). Named by version, so one that does not match is never used.
  const baseDir = (p: string) => path.join(dir, 'bases', ...p.split('/'));
  function keepBase(p: string, version: string, bytes: Uint8Array): void {
    if (!isMerged(p)) return;
    try {
      fs.mkdirSync(baseDir(p), { recursive: true });
      // the one before stays until the version of this one is on record
      for (const old of fs.readdirSync(baseDir(p))) if (old !== version && old !== files[p]?.version) fs.rmSync(path.join(baseDir(p), old), { force: true });
      fs.writeFileSync(path.join(baseDir(p), version), bytes);
    } catch (err) { log('sync base', `${p}: not kept, so a clash on it merges without it: ${(err as Error).message}`); }
  }
  function baseOf(p: string, version = files[p]?.version): Buffer | null {
    if (!version) return null;
    try { const bytes = fs.readFileSync(path.join(baseDir(p), version)); return blobId(bytes) === version ? bytes : null; } catch { return null; }
  }

  // --- the exact bytes of each open save, by its id: a save whose answer never came goes out
  // again as it was (save-id.md), whatever the file holds by then
  /** A server seq at which `p` was at the version it has here; null when not known. */
  const seqOf = (p: string) => (files[p]?.seq === -1 ? null : Math.max(files[p]?.seq ?? 0, state.seq));
  const sendFile = (key: string) => path.join(dir, 'sends', key);
  function openSave(p: string, bytes: Buffer, upTo: number, base: string | null, gaveUp?: OpenSave): OpenSave {
    const seq = gaveUp ? gaveUp.seq : seqOf(p);
    const save = { key: randomUUID(), version: blobId(bytes), base, upTo, seq, ...(gaveUp ? { over: gaveUp.version } : {}) };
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
  // --- words that go up before an op: the bytes a page had before the op changed it here
  const aheadFile = (version: string) => path.join(dir, 'ahead', version);
  /** Kept since the queue last said which it needs, so by an op it may not have written down yet. */
  const justKept = new Set<string>();
  function aheadBytes({ path: p, version }: Ahead): Buffer | null {
    try { const bytes = fs.readFileSync(aheadFile(version)); if (blobId(bytes) === version) return bytes; } catch { /* gone */ }
    log('sync ops', `${p}: the words kept to go before an op are gone from here, so the op goes without them`);
    return null;
  }
  /** Keeps the bytes an op left of a page. Not forced to the disk: without them the page's next words are a clash, and nothing else. */
  function keepMade(p: string, version: string): void {
    try {
      const bytes = fs.readFileSync(localPath(root, p));
      if (blobId(bytes) !== version) return;
      justKept.add(version);
      fs.mkdirSync(path.dirname(aheadFile(version)), { recursive: true });
      fs.writeFileSync(aheadFile(version), bytes);
    } catch (err) { log('sync ops', `${p}: a copy could not be kept, so words typed on it may clash: ${(err as Error).message}`); }
  }
  /** The unsent edits of now, read before an op runs over them; none when they are too much to hold at once. */
  function unsentBytes(): Map<string, Ahead & { bytes: Buffer }> {
    const out = new Map<string, Ahead & { bytes: Buffer }>();
    let size = 0;
    for (const [p, e] of sendable()) {
      if (e.op !== 'put' || e.id <= (held.get(p) ?? 0)) continue;
      let bytes: Buffer;
      try { bytes = fs.readFileSync(localPath(root, p)); } catch { continue; }
      size += bytes.length;
      if (size > AHEAD_BYTES) { trace('sync ops', 'too much is unsent to keep a copy of, so an op that changes any of it goes up as files'); return new Map(); }
      out.set(p, { path: p, upTo: e.id, version: blobId(bytes), bytes });
    }
    return out;
  }
  /** What goes next for `ahead`: a save of the page still open, then the kept words; null when both are done. */
  function nextAhead(ahead: Ahead): Job & { op: 'put' } | null {
    const { path: p, upTo, version } = ahead;
    const open = journal.openSave(p);
    // one that never reached the server gives way to the kept words, which are newer
    const sent = open && !(open.refused && open.version !== version) ? savedBytes(p, open) : null;
    if (open && sent) return { op: 'put', path: p, upTo: open.upTo, base: open.base, bytes: sent, key: open.key, again: true, seq: open.seq, over: open.over };
    if (open) journal.unsent(p);
    if (files[p]?.version === version) return null;
    const bytes = aheadBytes(ahead);
    if (!bytes) return null;
    const base = files[p]?.version ?? null;
    const { key, seq, over } = openSave(p, bytes, upTo, base, open);
    return { op: 'put', path: p, upTo, base, bytes, key, again: false, seq, over };
  }

  /** Removes the bytes of saves that ended. */
  function sweepSends(): void {
    const open = new Set(journal.openSaves().map((s) => s.key));
    let names: string[] = [];
    try { names = fs.readdirSync(path.join(dir, 'sends')); } catch { return; }
    for (const name of names) if (!open.has(name)) { try { fs.rmSync(path.join(dir, 'sends', name), { force: true }); } catch (err) { log('sync sends', err); } }
  }

  /** `listed`: the version and seq of the change that says to fetch it. */
  async function fetchFile(r: Remote, p: string, listed?: { version: string | null; seq: number }): Promise<Fetched | null> {
    const got = await r.get(p);
    if (!got) return null;
    return { ...got, seq: got.version === listed?.version ? listed.seq : (await r.state()).seq };
  }

  /** Puts the server's bytes (or its delete) into the local copy, unless the path has local edits. */
  function applyRemote(p: string, got: Fetched | null): void {
    if (journal.latest(p)) return;
    localFirst(p);
    if (journal.latest(p)) return;
    if (got === null) {
      if (files[p]?.hash != null) { removeHere(p); trace('sync pull', `deleted ${p}`); }
      delete files[p];
      dirty();
      return;
    }
    const known = files[p];
    if (known?.hash === got.version) { keepBase(p, got.version, got.bytes); known.version = got.version; known.seq = got.seq; journal.seen(p, got.version, 'pull', got.seq); dirty(); return; }
    writeServerCopy(p, got);
  }

  function writeServerCopy(p: string, got: Fetched): void {
    // someone wrote in a chapter this device's list had let go already
    if (files[p] && files[p].hash !== null && files[p].hash !== got.version && takenOff(p)) outlived(p);
    const file = localPath(root, p);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    keepBase(p, got.version, got.bytes);
    // the line first: a crash between the file and the index still leaves the version behind
    journal.seen(p, got.version, 'pull', got.seq);
    writeFileDurable(file, Buffer.from(got.bytes), platform);
    files[p] = { version: got.version, hash: got.version, stamp: stampAt(file), seq: got.seq };
    trace('sync pull', `wrote ${p}`);
    dirty();
  }

  function readClashes(): Clash[] {
    let text = '';
    try { text = fs.readFileSync(clashFile, 'utf8'); } catch { return []; }
    return text.split('\n').filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l) as Clash]; } catch { return []; } });
  }

  function record(clash: Clash): void {
    appendLineDurable(clashFile, JSON.stringify(clash));
    clashCount += 1;
    log('sync clash', `${clash.kind} ${clash.path}${clash.code ? ` (${clash.code})` : ''}${clash.kept ? `, local bytes kept at ${clash.kept}` : ''}`);
    changed();
  }

  /** Copies the local bytes aside, under .neo-sync/clashes/<time>/<path>; the kept path, if there were bytes. */
  function keepLocal(p: string, at: string): string | undefined {
    let bytes: Buffer;
    try { bytes = fs.readFileSync(localPath(root, p)); } catch (err) { if (isGone(err)) return undefined; throw err; } // one that may be there is not written over
    return keepBytes(p, at, bytes);
  }
  function keepBytes(p: string, at: string, bytes: Uint8Array): string {
    const place = (n: number) => path.join(dir, 'clashes', at.replace(/[:.]/g, '-') + (n ? `-${n}` : ''), ...p.split('/'));
    let n = 0;
    while (fs.existsSync(place(n))) n += 1; // kept in the same millisecond
    const dest = place(n);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    writeFileDurable(dest, Buffer.from(bytes), platform);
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
      retryLater(e.path);
      // the index first: once the entry is closed, an older index would have the next scan delete the copy again
      saveNow();
      journal.ack(e.path, e.id);
      trace('sync push', `${p} clashed, so the server keeps ${e.path}`);
    }
  }

  /**
   * A stale file that is merged (lists.ts): the server's copy with this device's changes in it becomes the
   * local file, and goes up as a new save on the server's version. False when it cannot be merged.
   */
  function mergeStaleList(p: string, got: Fetched, sent: Uint8Array | null): boolean {
    const file = localPath(root, p);
    let local: Buffer;
    try { local = fs.readFileSync(file); } catch { return false; }
    const merged = isList(p) && namesStaying(p, got.bytes) ? null : mergeStale(p, baseOf(p), got.bytes, local, sent);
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
    journal.append('put', p, got.version);
    journal.seen(p, got.version, 'send', got.seq);
    files[p] = { version: got.version, hash: blobId(merged.bytes), stamp: stampAt(file), seq: got.seq };
    dirty();
    trace('sync push', `${p}: merged with the server's copy, and sending the result`);
    return true;
  }

  // --- every chapter file is in its book's list
  // The list and the files travel apart, and a delete, a restore, a lost answer or a crash can
  // leave them apart. So which chapters a book has is worked out from its files, not from what
  // led there: this never removes a file and never takes a chapter off a list. A chapter listed
  // here is not deleted by a pull either (`pullNow`): the delete's own list came before it
  // (`nextJobOnce`), so one that is listed since was put back.
  const chapterPath = (list: string, id: string) => `${path.posix.dirname(list)}/chapters/${id}.html`;
  /** What each book.json here says of its chapters, by the bytes it was read at. */
  interface Listed { hash: string; ids: Set<string>; removed: Set<string> }
  const read = new Map<string, Listed>();
  function listed(list: string): Listed | null {
    const hash = files[list]?.hash;
    if (!hash) return null;
    let known = read.get(list);
    if (known?.hash !== hash) {
      let bytes: Buffer;
      try { bytes = fs.readFileSync(localPath(root, list)); } catch { return null; }
      if (blobId(bytes) !== hash) return null; // changed since its scan
      const { ids, removed } = chaptersOf(bytes);
      read.set(list, known = { hash, ids: new Set(ids), removed: new Set(removed) });
    }
    return known;
  }
  /** `p` is a chapter its list here names as taken out: a delete, or an undo that left the file. */
  function takenOff(p: string): boolean {
    const at = listedIn(p);
    const list = at && listed(at.list);
    return !!list && list.removed.has(at.id) && !list.ids.has(at.id);
  }
  const waiting = (p: string) => !travels(p) || journal.latest(p) !== undefined || state.retry?.includes(p) === true;
  /** Words written in chapter `p` outlived its delete, so the list goes without it wrongly. Saved at once: the entry that shows it closes. */
  function outlived(p: string, how: typeof OUTLIVED | typeof REWRITTEN = OUTLIVED): void {
    if (!listedIn(p) || state.unlisted?.[p] === OUTLIVED || state.unlisted?.[p] === how) return;
    state.unlisted = { ...state.unlisted, [p]: how };
    saveNow();
  }
  /**
   * Puts every chapter file that has long been in no list at the end of its book's, once neither
   * has anything waiting. One the list names as taken out stays out, unless it outlived that.
   */
  function listChapters(): void {
    const before = state.unlisted ?? {};
    // a list another program changed since the scan counts as it is now, or it would end a mark too early
    for (const list of new Set(Object.keys(before).filter(travels).map((p) => listedIn(p)!.list))) checkOne(list);
    const unlisted: Record<string, number> = {};
    const add = new Map<string, string[]>();
    for (const p of Object.keys(files)) {
      const at = listedIn(p);
      if (!at || files[p].hash === null) continue;
      if (waiting(p) || waiting(at.list)) { if (p in before) unlisted[p] = before[p]; continue; }
      const list = listed(at.list);
      if (!list || list.ids.has(at.id) || (list.removed.has(at.id) && before[p] !== OUTLIVED && before[p] !== REWRITTEN)) continue;
      unlisted[p] = before[p] ?? now();
      if (now() - unlisted[p] >= UNLISTED_MS) add.set(at.list, [...(add.get(at.list) ?? []), at.id]);
    }
    for (const [list, ids] of add) {
      const file = localPath(root, list);
      try {
        const bytes = withChapters(fs.readFileSync(file), ids);
        if (!bytes) continue;
        writeFileDurable(file, bytes, platform);
      } catch (err) { log('sync pull', `${list} could not take ${ids.join(', ')} in yet, trying again on the next pull: ${(err as Error).message}`); continue; }
      checkOne(list);
      for (const id of ids) delete unlisted[chapterPath(list, id)];
      trace('sync pull', `${ids.join(', ')}: in no list, so put back in ${list}`);
    }
    if (JSON.stringify(unlisted) !== JSON.stringify(before)) { state.unlisted = unlisted; dirty(); }
  }

  // --- a chapter in a list with no file here is either blank or still to come
  /** The chapters `list` got from this device, on top of the server's copy it is based on, have no file to come from another. */
  function noteOwn(list: string): void {
    const without = [...listed(list)?.ids ?? []].filter((id) => files[chapterPath(list, id)]?.hash == null && !fs.existsSync(localPath(root, chapterPath(list, id))));
    if (!without.length) return;
    const base = baseOf(list);
    if (!base && files[list].version !== null) return; // cannot be told apart
    const theirs = base ? chaptersOf(base).ids : [];
    const own = without.filter((id) => !theirs.includes(id));
    if (own.length) state.missing = { ...state.missing, ...Object.fromEntries(own.map((id) => [chapterPath(list, id), NO_FILE])) };
  }
  /** At the end of a pull: a file neither here nor waiting to be fetched is one the server does not have either. */
  function noteMissing(): void {
    const before = state.missing ?? {};
    const missing: Record<string, number> = {};
    for (const list of Object.keys(files).filter(isList)) {
      const here = listed(list);
      for (const p of here ? [...here.ids].map((id) => chapterPath(list, id)) : Object.keys(before).filter((q) => listedIn(q)!.list === list)) {
        if (files[p]?.hash != null) continue;
        if (!here || waiting(list) || waiting(p)) { if (p in before) missing[p] = before[p]; continue; }
        const since = before[p] ?? now();
        missing[p] = since !== NO_FILE && now() - since >= UNLISTED_MS ? NO_FILE : since;
      }
    }
    if (JSON.stringify(missing) !== JSON.stringify(before)) { state.missing = missing; dirty(); }
  }

  /** The server copy wins: the local bytes are kept aside, the server's go in, and every entry of the path is closed. */
  function serverWins(p: string, got: Fetched, kind: 'stale' | 'deleted-here'): void {
    // in this order, so a crash at any step leaves either the edit pending or the server copy in place
    const at = new Date().toISOString();
    const kept = keepLocal(p, at);
    keepCopies(p);
    writeServerCopy(p, got);
    const latest = journal.latest(p);
    if (latest) journal.ack(p, latest.id);
    record({ at, path: p, kind, version: got.version, ...(kept ? { kept } : {}) });
  }

  /** Whether the bytes the op left of this page are still kept. */
  const lendable = (t: Touched): boolean => t.made !== undefined && t.path.endsWith('.html') && fs.existsSync(aheadFile(t.made));

  /** Whether `p` is an older copy of what the server has at that path, not a new note: so it is until the first full read, and after it for what was here before. */
  const olderCopy = (p: string): boolean => state.epoch === null || files[p]?.old === true;

  /**
   * `p`, a note made here, has the name of one another device made meanwhile (`got`; null when the
   * two names differ in case only). Theirs keeps the name. This one, with what belongs to it, goes on
   * under a second name as the new note it is, and the queued ops on it follow. False when it is not
   * such a note, has no words of its own, or got its name this way and the server still refuses it.
   */
  function besideIt(p: string, got: Fetched | null): boolean {
    if (olderCopy(p) || files[p]?.version != null || !isNote(p) || (!got && files[p]?.renamed)) return false;
    localFirst(p);
    let bytes: Buffer;
    try { bytes = fs.readFileSync(localPath(root, p)); } catch { return false; }
    if (journal.latest(p)?.op !== 'put' || !holdsMore(p, bytes, got?.bytes ?? null)) return false;
    // a stop part way leaves the copy already made: the same name again, so it is not made twice
    const copied = (q: string) => files[q]?.version == null && holds(q, blobId(bytes));
    const titles = new Set(Object.keys(files).filter((q) => (files[q].hash !== null || files[q].version !== null) && isNote(q) && !copied(q)).map(titleKey));
    const to = secondName(p, (q) => titles.has(titleKey(q)) || (fs.existsSync(localPath(root, q)) && !copied(q)));
    const names = [p, ...besideNote(p)];
    const moved: Moved = new Map();
    for (const [i, dest] of [to, ...besideNote(to)].entries()) {
      const from = names[i];
      const latest = journal.latest(from);
      if (latest?.op !== 'put') continue; // not made here
      const file = localPath(root, dest);
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        writeFileDurable(file, fs.readFileSync(localPath(root, from)), platform);
      } catch (err) {
        log('sync push', `${from} could not be kept beside the other device's note as ${dest}: ${(err as Error).message}`);
        if (from === p) return false;
        continue;
      }
      const entry = journal.append('put', dest, null);
      files[dest] = { version: null, hash: blobId(fs.readFileSync(file)), stamp: stampAt(file), ...(got ? {} : { renamed: true }) };
      moved.set(from, { path: dest, was: latest.id, now: entry.id });
      const h = held.get(from);
      if (h !== undefined) { held.delete(from); held.set(dest, h === latest.id ? entry.id : h); }
    }
    onMoved?.(moved, p, to);
    for (const [from, { was }] of moved) {
      if (from === p && got) writeServerCopy(p, got);
      else {
        removeHere(from);
        delete files[from];
        retryLater(from); // the other note may have one of its own
      }
      follow(from, moved.get(from)!.path);
      journal.ack(from, was);
    }
    saveNow();
    record({ at: new Date().toISOString(), path: p, kind: 'stale', code: 'two notes of one name: this one is kept beside the other', ...(got ? { version: got.version } : {}), kept: to });
    return true;
  }

  const unreleased = waitList('sync ops', 'could not be taken from the server after its op, so it waits for the next tick');
  /** One path of `release`; false when the server's copy of it is not known yet. */
  function releaseOne(t: Touched, server: Map<string, Fetched | null>, refused: string | null, ahead: Buffer[], goesUp?: (path: string) => void): boolean {
    const { path: p, upTo, moved } = t;
    localFirst(p); // an edit made outside the store during the op's round trip becomes a local edit first
    const latest = journal.latest(p);
    const newer = latest !== undefined && latest.id > upTo;
    /** Keeps the op's bytes and records why, once however often the release is tried. */
    const setAside = (why: Pick<Clash, 'kind'> & Partial<Clash>): void => {
      if (t.aside) return;
      const at = new Date().toISOString();
      const kept = keepLocal(p, at);
      record({ at, path: p, ...why, ...(kept ? { kept } : {}) });
      t.aside = true;
    };
    // kept even when a later write of the file stands: what replaces that one would take these words too
    if (refused !== null) setAside({ kind: 'refused', code: refused });
    if (!server.has(p)) return false;
    const got = server.get(p) ?? null;
    if (refused === null && !newer && latest) {
      // the server's version is still the one this copy was based on: the op did not change it there
      const base = files[p]?.version ?? latest.base ?? null;
      if (!moved && (got?.version ?? null) === base) { trace('sync ops', `${p} changed while an op ran here, but not by it: it goes up as a file`); return true; }
      if (latest.op === 'put' && holdsMore(p, fs.readFileSync(localPath(root, p)), p.endsWith('.json') ? got?.bytes ?? null : Buffer.concat([got?.bytes ?? Buffer.alloc(0), ...ahead]), { prose: true })) {
        // a page the op itself put there has no copy both sides started from: sent as a new note, it would be a second one
        if (!p.endsWith('.json') && !(got && base === null && isNote(p))) { trace('sync ops', `${p} has words the server's copy lacks: it goes up as a file`); return true; }
        setAside({ kind: 'stale', ...(got ? { version: got.version } : {}) });
      }
    }
    if (newer) {
      if (refused !== null) goesUp?.(p);
      if (refused === null && got && t.made && files[p]) {
        if (got.version === t.made) keepBase(p, got.version, got.bytes);
        else if (!t.lent) return !lendable(t); // written on since `lend` looked
        journal.seen(p, t.made, 'send', got.seq);
        files[p].version = t.made; files[p].seq = got.seq; dirty();
      }
      return true;
    }
    if (refused !== null) keepCopies(p);
    if (got) writeServerCopy(p, got);
    else { removeHere(p); delete files[p]; }
    if (latest) journal.ack(p, upTo);
    unreleased.done(p);
    return true;
  }

  /** Words sent before an op met a refusal: they are kept aside, and the file here stays as the op left it. */
  function asideAhead(p: string, bytes: Buffer, why: Pick<Clash, 'kind'> & Partial<Clash>): void {
    const at = new Date().toISOString();
    record({ at, path: p, ...why, kept: keepBytes(p, at, bytes) });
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
    throw new SyncOffline(`${out.status} ${out.code}: sending again later`, { refused: true, status: out.status, code: out.code, notServed: out.code === 'not_served' });
  }

  function settle(): void {
    if (journal.pending().size === 0 || journal.due()) journal.compact();
  }

  // --- sending
  type Job = { op: 'put'; path: string; upTo: number; base: string | null; bytes: Buffer; key: string; again: boolean; seq: number | null; over?: string }
    | { op: 'delete'; path: string; upTo: number; base: string; again: boolean; seq: number | null };

  function nextJob(tried: Set<string>): Job | null {
    for (let again = true; again;) {
      again = false;
      const job = nextJobOnce(tried);
      if (job === 'again') again = true; else return job;
    }
    return null;
  }

  /** A chapter new in `list` has yet to go. It goes first, or another device could have the list and wait for a file this one is slow to send. A new book's list goes at once: chapters without one are rebuilt into a book with no title there (fs-store.ts rebuildBookMeta). */
  function waitsForChapter(list: string): boolean {
    if (files[list]?.version == null) return false;
    return [...listed(list)?.ids ?? []].some((id) => {
      const p = chapterPath(list, id);
      return journal.latest(p)?.op === 'put' && files[p]?.version === null && !held.has(p) && unsent.misses(p) < LIST_WAITS;
    });
  }

  /**
   * A list waits for its chapters. What is kept beside a note waits while the note is new and not on
   * the server: another may have its name there, and then both go on under a second one (`besideIt`).
   */
  function waitsForOther(p: string): boolean {
    if (isList(p)) return !journal.openSave(p) && waitsForChapter(p);
    const note = noteBeside(p);
    return note !== null && files[note]?.version == null && journal.latest(note)?.op === 'put';
  }

  function nextJobOnce(tried: Set<string>): Job | null | 'again' {
    // what failed last time goes last, so a few bad files at the front never keep the rest waiting
    const pending = sendable();
    const late = pending.filter(([p]) => unsent.fails(p) > 0).sort(([p], [q]) => unsent.fails(p) - unsent.fails(q));
    for (const [p, entry] of late.length ? [...pending.filter(([p]) => unsent.fails(p) === 0), ...late] : pending) {
      if (tried.has(p) || held.has(p)) continue;
      const known = files[p];
      let gaveUp: OpenSave | undefined;
      if (waitsForOther(p)) continue;
      // a save with no final answer goes first, as it was: newer typing, or a delete, waits for it
      const open = journal.openSave(p);
      if (open) {
        // one that keeps being refused (too big for a proxy, say) gives way to newer text on the same base
        const newer = entry.id > open.upTo && (entry.op === 'delete' || !holds(p, open.version));
        // a new file that never reached the server and is gone again here has no reason to go
        const over = newer && open.refused && (unsent.fails(p) >= GIVE_UP_AFTER || (entry.op === 'delete' && open.base === null));
        const bytes = over ? null : savedBytes(p, open);
        if (bytes) return { op: 'put', path: p, upTo: open.upTo, base: open.base, bytes, key: open.key, again: true, seq: open.seq, over: open.over };
        journal.unsent(p);
        gaveUp = open;
      }
      if (entry.op === 'delete' || !known || known.hash === null) {
        // the delete's own base outlives a crash that lost the index, which may be older
        const base = (entry.op === 'delete' ? entry.base : null) ?? known?.version ?? null;
        if (base === null) {
          // never reached the server: nothing to send. Another device may have made the same file
          // while this entry kept a pull from taking it in, so the next pull looks;
          // saved before the entry closes, or a crash would forget it
          if (retryLater(p)) saveNow();
          journal.ack(p, entry.id);
          if (known?.hash == null) delete files[p];
          dirty();
          continue;
        }
        if (entry.after !== undefined && journal.latest(entry.after)) continue;
        // the list that lets a chapter go is there before its file goes, so a device that still lists the chapter then wants it
        const list = listedIn(p)?.list;
        if (list !== undefined && journal.latest(list)) continue;
        const again = entry.asked !== undefined;
        if (!again) journal.asking(p, gaveUp ? gaveUp.seq : seqOf(p));
        return { op: 'delete', path: p, upTo: entry.id, base, again: again || gaveUp !== undefined, seq: journal.latest(p)?.asked ?? null };
      }
      let bytes: Buffer;
      try { bytes = fs.readFileSync(localPath(root, p)); } catch (err) {
        if (wentAway(p, err)) return 'again'; // since its scan
        // there but not readable now (locked, a sharing violation): the next push tries again
        log('sync push', `could not read ${p}, trying it again later: ${(err as Error).message}`);
        unsent.miss(p);
        tried.add(p);
        continue;
      }
      const { key, seq, over } = openSave(p, bytes, entry.id, known.version, gaveUp);
      return { op: 'put', path: p, upTo: entry.id, base: known.version, bytes, key, again: false, seq, over };
    }
    return null;
  }

  // A path whose step failed (its clash copy could not be written here, a proxy refuses it for its
  // size) waits for the next push; the other paths and the pull go on. Logged once per path and
  // reason, traced after that. A request that failed is logged only when it fails again and again.
  function waitList(source: string, what: string) {
    const stuck = new Map<string, string>();
    const failed = new Map<string, number>();
    const missed = new Map<string, number>();
    const miss = (p: string): void => { missed.set(p, (missed.get(p) ?? 0) + 1); };
    return {
      add(p: string, err: unknown): void {
        miss(p);
        const why = (err as Error)?.message ?? String(err);
        if (err instanceof SyncOffline) {
          failed.set(p, (failed.get(p) ?? 0) + 1);
          if (failed.get(p)! < 3) { trace(source, `${p} waits: ${why}`); return; }
        }
        if (stuck.get(p) === why) { trace(source, `${p} still waits: ${why}`); return; }
        stuck.set(p, why);
        log(source, `${p} ${what}: ${why}`);
      },
      done(p: string): void { stuck.delete(p); failed.delete(p); missed.delete(p); },
      /** How often in a row the request for `p` has failed. */
      fails: (p: string) => failed.get(p) ?? 0,
      miss,
      /** The same for any reason, one on this device too, such as a locked file. */
      misses: (p: string) => missed.get(p) ?? 0,
    };
  }
  const unsent = waitList('sync push', 'could not be synced, so its edit waits for the next try');

  /** Whether a failed request says something about its own file only: the server still answers. */
  async function onlyThisFile(r: Remote, err: unknown): Promise<boolean> {
    if (!(err instanceof SyncOffline)) return true;
    if (err.whole) return false;
    try { await r.state(); return true; } catch { return false; }
  }

  async function pushNow(r: Remote): Promise<void> {
    const tried = new Set<string>();
    const retried = new Set<string>();
    let listAsked = false;
    /** The server does not serve this file. Its list may have changed since the push began; if not, the file goes through a link there, and is no reason to ask for each one like it. */
    const firstTurnedAway = async (p: string): Promise<boolean> => {
      if (unsent.fails(p) > 0) return false;
      const before = lists;
      if (!listAsked) await learn(r);
      listAsked = lists === before;
      return true;
    };
    for (let inARow = 0; inARow < STOP_AFTER;) {
      const job = await lock(() => nextJob(tried));
      if (!job) break;
      tried.add(job.path);
      try {
        await sendJob(r, job, tried, retried);
        unsent.done(job.path);
        inARow = 0;
      } catch (err) {
        const turnedAway = err instanceof SyncOffline && err.notServed;
        if (!turnedAway && !(await onlyThisFile(r, err))) throw err;
        const first = turnedAway && await firstTurnedAway(job.path);
        unsent.add(job.path, err);
        if (err instanceof SyncOffline && !first) inARow += 1;
        if (inARow === STOP_AFTER) trace('sync push', `${inARow} files in a row refused: the rest wait for the next push`);
      }
    }
    await lock(settle);
    await lock(sweepSends);
  }

  /** The save landed. What this device writes next is based on the bytes it sent, whatever the server's file is by now. */
  async function saved(r: Remote, job: Job & { op: 'put' }, out: PutResult & { ok: true }, outcome?: ((sent: Sent) => void) | void): Promise<void> {
    const p = job.path;
    const sent = blobId(job.bytes);
    // The save stays open until the merged file is here: closed first, a stop in between would
    // leave nothing to fetch it until it next changed.
    const got = out.merged && out.version !== null ? await fetchFile(r, p) : null;
    await lock(() => {
      const part = out.merged === true && holdsMore(p, job.bytes, got?.bytes ?? null);
      outcome?.(part ? 'part' : 'whole');
      // a file gone since was not merged with words left out; it was deleted. Nor is one whose
      // missing words were all in the copy the save was made on: the other side took those out
      if (part && got && holdsMore(p, job.bytes, got.bytes, { since: baseOf(p, job.base ?? undefined) })) record({ at: new Date().toISOString(), path: p, kind: 'merged', code: 'the server kept its own words where both changed them', version: got.version });
      if (out.merged) localFirst(p); // an edit made outside the store during the send becomes a local edit first
      const later = journal.latest(p);
      // an entry alone does not show anything newer: after a crash that lost the index, a scan journals the sent bytes again
      const newer = later !== undefined && later.id > job.upTo && (held.has(p) || !(later.op === 'put' && holds(p, sent)));
      const upTo = newer ? job.upTo : Math.max(job.upTo, later?.id ?? 0);
      if (out.merged && got && !newer) {
        writeServerCopy(p, got);
        journal.ack(p, upTo);
      } else if (out.merged && !got) {
        // it went in, and the file is gone since: here too, unless something newer is here.
        // A chapter waits for its list, as a pulled delete does: one named there was put back
        const chapter = !newer && listedIn(p) !== null && files[p] !== undefined;
        if (chapter && retryLater(p)) saveNow();
        if (!newer && !chapter) removeHere(p);
        journal.landed(p, null, upTo);
        if (chapter) files[p].version = null;
        else if (!newer) delete files[p];
        else if (later.op === 'delete') { journal.ack(p, later.id); delete files[p]; }
        else { if (files[p]) files[p].version = null; outlived(p); }
      } else {
        // Newer text lacks the other side's words, if the server merged any in, but was written on
        // the bytes sent. Based on those it brings in only what is newer; on the version it would
        // take the other side's words out, and on the old base its own would come in twice.
        keepBase(p, sent, job.bytes);
        if (files[p]) { files[p].version = sent; files[p].seq = out.seq; }
        journal.landed(p, sent, upTo, out.seq);
        // a delete made since takes away the bytes sent and nothing the other side added; one a queued op made is that op's
        if (newer && later.op === 'delete' && !held.has(p)) journal.append('delete', p, sent, later.after);
      }
      dirty();
    });
    trace('sync push', `sent ${p}${out.merged ? (out.version === null ? '; it is gone from the server since' : '; the server has more than was sent') : ''}`);
  }

  /**
   * Before a save or a delete with no answer goes out again: did the file change since this device
   * last knew it at the job's base? If it did and is back at that base, the job landed and another
   * device put the old bytes back, and a server that cannot tell a repeat would take it over them;
   * that is a clash. Asked of every server: this one may have replaced one that could tell since
   * its last answer. Null: send it. A new file has no base to be back at, and is refused if one is there.
   * A new chapter gone from the server may have landed and been taken out since: its words outlive that.
   */
  async function changedSince(r: Remote, job: Job): Promise<Refused | null> {
    const p = job.path;
    if (job.base === null && !listedIn(p)) return null;
    let version: string | null | undefined;
    let known = job.seq !== null;
    for (let since = job.seq ?? 0, more = known; more;) {
      const page = await r.changes(since);
      if (page.epoch !== state.epoch || page.seq < since) { known = false; break; }
      for (const c of page.changes) if (c.path === p) version = c.version;
      since = page.seq; more = page.more;
    }
    if (job.base === null) {
      // before the save: once it is in, nothing shows that the file had gone
      if (known ? version === null : !(await r.get(p))) await lock(() => outlived(p));
      return null;
    }
    if (known) {
      return version === job.base ? { ok: false, status: 412, code: 'stale', version: job.base } : null;
    }
    // not known since when: the save goes, and if it goes over the base again those bytes are kept
    const got = await r.get(p);
    if (got && got.version === job.base && (job.op === 'delete' || blobId(job.bytes) !== job.base)) await lock(() => keepServers(p, got, 'sent again over it'));
    return null;
  }
  function keepServers(p: string, got: { bytes: Uint8Array; version: string }, why: string): void {
    const at = new Date().toISOString();
    record({ at, path: p, kind: 'stale', code: why, version: got.version, kept: keepBytes(p, at, got.bytes) });
  }

  /**
   * A chapter this device took off the list in a save with no answer, still on the server's list:
   * the save may never have landed, or another device put the chapter back. The two look the same,
   * so the deletion made here stands, and the chapter's words are kept aside first.
   */
  async function keepDoubted(r: Remote, p: string, got: Fetched, sent: Uint8Array): Promise<void> {
    let local: Buffer;
    try { local = fs.readFileSync(localPath(root, p)); } catch { return; }
    for (const id of mergeList(baseOf(p), got.bytes, local, sent)?.doubted ?? []) {
      const chapter = chapterPath(p, id);
      const theirs = travels(chapter) ? await r.get(chapter) : null;
      if (theirs) await lock(() => keepServers(chapter, theirs, 'taken off the list here'));
    }
  }

  /** Sends a save. One that stays open notes whether every try so far was refused: only then is it surely not on the server. */
  async function put(r: Remote, job: Job & { op: 'put' }): Promise<PutResult> {
    try {
      const out = await r.put(job.path, job.bytes, job.base, job.key);
      if (!out.ok && out.code !== 'stale' && out.code !== 'key_reused') permanent(out);
      return out;
    } catch (err) {
      await lock(() => {
        const open = journal.openSave(job.path);
        if (open?.key !== job.key) return;
        const refused = err instanceof SyncOffline && err.refused && (!job.again || open.refused === true);
        if (refused !== (open.refused === true)) journal.sending(job.path, { ...open, refused: refused || undefined });
      });
      throw err;
    }
  }

  async function sendJob(r: Remote, job: Job, tried: Set<string>, retried: Set<string>): Promise<void> {
    const p = job.path;
    if (job.op === 'put') {
      const outcome = await beforePut?.(r, p);
      const out = (job.over !== undefined || job.again ? await changedSince(r, job) : null) ?? await put(r, job);
      if (out.ok) await saved(r, job, out, outcome);
      else {
        // `permanent` throws for an answer that is not final, and the save stays open
        const stale = out.code === 'stale' || out.code === 'key_reused' || !permanent(out);
        const got = out.code === 'stale' && out.version ? await fetchFile(r, p) : null;
        if (got && job.again && isList(p)) await keepDoubted(r, p, got, job.bytes);
        const again = await lock(() => {
          journal.unsent(p);
          if (got && got.version === job.over && files[p]) {
            // the save given up for this one had landed after all: this text was written on it
            keepBase(p, got.version, got.bytes);
            journal.seen(p, got.version, 'send', got.seq);
            files[p].version = got.version; files[p].seq = got.seq; dirty();
            return true;
          }
          if (got || !stale) outcome?.('none');
          // its folder has another spelling there: on this disk the file is in that one as well
          const there = inRefusersFolder(p, out);
          if (there !== p && files[p]?.version == null && !held.has(p)) { dropName(p, there); checkOne(there); return false; }
          // refused for its folder's name, another name of its own would be refused too
          const sameName = out.code === 'case_clash' && out.path !== undefined && path.posix.dirname(out.path) === path.posix.dirname(p);
          if (sameName && files[p]?.version == null && otherName(p) === out.path) { dropName(p, out.path!); return false; }
          if ((got || sameName) && job.base === null && besideIt(p, got)) return false;
          if (!stale && held.has(p)) { asideAhead(p, job.bytes, { kind: 'refused', code: `${out.status} ${out.code}` }); return false; }
          if (!stale) { refusedNow(p, job.upTo, out.status, out.code); return false; }
          if (out.code === 'key_reused') { log('sync push', `${p}: the server says key_reused for this save's id; sending it under a new one`); return true; }
          if (!got) {
            // the server deleted it meanwhile: an edit outlives a delete, so it goes up again as new
            if (files[p]) { files[p].version = null; dirty(); }
            outlived(p);
            trace('sync push', `${p} was deleted on the server; sending it again as a new file`);
            return true;
          }
          if (held.has(p)) { asideAhead(p, job.bytes, { kind: 'stale', version: got.version }); return false; }
          if (isMerged(p) && mergeStaleList(p, got, job.again ? job.bytes : null)) return true;
          // deleted here since, while the other device wrote in it: it stays, and its list must name it
          localFirst(p); // or taken out by another program
          if (journal.latest(p)?.op === 'delete') outlived(p);
          serverWins(p, got, 'stale');
          return false;
        });
        if (again && !retried.has(p)) { retried.add(p); tried.delete(p); }
      }
      // what was typed after an old save went out has waited for its answer
      if (job.again && out.ok) tried.delete(p);
    } else {
      const out = (job.again ? await changedSince(r, job) : null) ?? await r.remove(p, job.base);
      if (out.ok || out.code === 'not_found' || (out.code === 'stale' && !out.version)) {
        await lock(() => { if (files[p]?.hash === null) delete files[p]; journal.ack(p, job.upTo); dirty(); });
        trace('sync push', `deleted ${p}`);
      } else if (out.code === 'stale') {
        const got = await fetchFile(r, p);
        await lock(() => {
          if (got) { outlived(p); serverWins(p, got, 'deleted-here'); }
          else { if (files[p]?.hash === null) delete files[p]; journal.ack(p, job.upTo); dirty(); }
        });
      } else if (permanent(out)) {
        await lock(() => refusedNow(p, job.upTo, out.status, out.code));
      }
    }
  }

  // --- pulling
  async function applyChange(r: Remote, c: Change, seq: number): Promise<void> {
    if (c.version === null) { await lock(() => applyRemote(c.path, null)); return; }
    const known = files[c.path];
    if (known && known.version === c.version && known.hash === c.version) return;
    if (journal.latest(c.path)) return;
    const got = await fetchFile(r, c.path, { version: c.version, seq });
    await lock(() => applyRemote(c.path, got));
  }

  /** Takes in the server's delete of a chapter, once its list is in: a chapter listed here was put back since, so its file goes up again. */
  function deleteChapter(p: string): void {
    if (journal.latest(p)) return;
    const { list, id } = listedIn(p)!;
    localFirst(p);
    if (journal.latest(p)) return;
    if (files[p]?.hash == null || !listed(list)?.ids.has(id)) { applyRemote(p, null); return; }
    files[p].version = null;
    journal.append('put', p, null);
    dirty();
    trace('sync pull', `${p} was deleted on the server, but ${list} names it: sending it again`);
  }

  // A path whose server copy could not be put here (a folder that cannot be made, say) waits:
  // it is kept in the index's `retry` and fetched again at the start of each pull, and the rest
  // of the pull goes on. Logged as an unsent path is.
  const unfetched = waitList('sync pull', 'could not be taken in here, so it waits for the next pull');
  let refusedInARow = 0;
  async function pullOne(r: Remote, p: string, fn: () => Promise<void | 'later'>): Promise<void> {
    if (refusedInARow >= STOP_AFTER) { if (retryLater(p)) await lock(dirty); return; }
    try {
      if (await fn() === 'later') return;
      refusedInARow = 0;
      if (state.retry?.includes(p)) { state.retry = state.retry.filter((x) => x !== p); await lock(dirty); }
      unfetched.done(p);
    } catch (err) {
      if (!(await onlyThisFile(r, err))) throw err;
      unfetched.add(p, err);
      if (err instanceof SyncOffline) refusedInARow += 1;
      // at the end, so the next pull begins with others
      state.retry = [...(state.retry ?? []).filter((x) => x !== p), p];
      await lock(dirty);
    }
  }
  /** Puts `p` in the index's `retry`; false when it is there already. */
  function retryLater(p: string): boolean {
    if (state.retry?.includes(p)) return false;
    state.retry = [...(state.retry ?? []), p];
    return true;
  }

  /** Why `page` cannot go on from what this pull has read, so that everything is read again; null when it can. `epoch`: the one of the pages before it. */
  function readAgain(page: ChangesPage, full: boolean, since: number, epoch: string | null): string | null {
    if (!full && page.epoch !== state.epoch) return `the server's index changed (epoch ${state.epoch} to ${page.epoch})`;
    if (!full && page.seq < since) return `the server is at seq ${page.seq}, behind this device's ${since}`;
    if (full && epoch !== null && since > 0 && page.epoch !== epoch) return `the server's index changed again (epoch ${epoch} to ${page.epoch})`;
    return null;
  }

  async function pullNow(r: Remote): Promise<void> {
    // a chapter's delete waits here until its book's list is in, below
    const again = (state.retry ?? []).filter(travels);
    refusedInARow = 0;
    const gone = new Set<string>();
    for (const p of again) {
      await pullOne(r, p, async () => {
        if (journal.latest(p)) return undefined;
        const got = await fetchFile(r, p);
        if (got === null && listedIn(p)) { gone.add(p); return 'later'; }
        return lock(() => applyRemote(p, got));
      });
    }
    let full = state.epoch === null;
    let since = full ? 0 : state.seq;
    let epoch = state.epoch;
    const live = new Set<string>();
    if (full) resyncing();
    // the list the pages were read under: another can be learned meanwhile, by an op the server turned away
    let under = lists;
    for (let reads = 0; ;) {
      const page = await changesPage(r, since);
      const why = under === lists ? readAgain(page, full, since, epoch) : 'the server has another list';
      if (why) {
        log('sync pull', `${why}: reading the whole library again`);
        reads += 1;
        if (reads > STOP_AFTER) throw new SyncOffline('the server keeps starting again');
        full = true; since = 0; epoch = null; live.clear(); under = lists;
        resyncing();
        continue;
      }
      for (const c of page.changes) {
        if (!(await takesIn(c))) continue;
        if (c.version === null) live.delete(c.path); else live.add(c.path);
        if (c.version !== null) gone.delete(c.path);
        else if (listedIn(c.path)) {
          gone.add(c.path);
          if (files[c.path]) retryLater(c.path);
          continue;
        }
        await pullOne(r, c.path, () => applyChange(r, c, page.seq));
      }
      await lock(() => { if (journal.due()) journal.compact(); });
      if (resync) { resync = { ...resync, checked: resync.checked + page.changes.length }; changed(); }
      if (under !== lists) continue;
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
        if (under !== lists) return; // since the last page: the next pull reads it all again
        for (const p of Object.keys(files).filter(travels)) {
          if (files[p].version === null || live.has(p)) continue;
          files[p].version = null;
          if (files[p].hash === null) delete files[p];
          else if (!journal.latest(p)) journal.append('put', p);
        }
        trace('sync pull', 'full read done');
        state.epoch = epoch; state.seq = since; dirty();
      });
      resync = null;
      changed();
    }
    for (const p of gone) {
      // a list still on its way, either way, may name the chapter: the delete waits for the next pull
      if (files[p] && waiting(listedIn(p)!.list)) { retryLater(p); continue; }
      await pullOne(r, p, () => lock(() => deleteChapter(p)));
    }
    await lock(() => { listChapters(); noteMissing(); });
  }

  // --- running
  let running: Promise<void> | null = null;
  // what was asked for while running: a tick covers a push, so a tick wins
  let wanted: (() => Promise<void>) | null = null;
  let current: (() => Promise<void>) | null = null;
  let timer: NodeJS.Timeout | null = null;
  let nudgeTimer: NodeJS.Timeout | null = null;

  function kindOf({ status, code }: SyncOffline): SyncError['kind'] {
    if (status === undefined) return code === 'unreadable' ? code : 'network';
    return status === 503 && code === 'rebase_in_progress' ? 'paused' : 'http';
  }
  /** `whole`: `fn` hears the server's changes. Only such a cycle clears the last error: a send alone says nothing of what the server holds. */
  async function guarded(fn: (r: Remote) => Promise<void>, whole: boolean): Promise<void> {
    const r = remote;
    if (!r) return;
    open();
    inFlight += 1;
    lastAttemptAt = new Date(now()).toISOString();
    changed();
    try {
      await learn(r);
      await firstConnect(r);
      await fn(r);
      if (online !== true) trace('sync', `connected to ${r.url}`);
      online = true;
      counted = null;
      if (whole) {
        waitsFor = null; // with the error it belongs to
        lastSync = new Date().toISOString();
        lastError = null;
      }
    } catch (err) {
      if (!(err instanceof SyncOffline)) { failedHere(err); throw err; }
      // being offline is a state, not an error: status() reports it, and sync.log says when
      if (online !== false) trace('sync', `server not reachable, keeping edits in the journal: ${err.message}`);
      online = false;
      lastError = { kind: kindOf(err), status: err.status ?? null, message: err.message };
    } finally {
      resync = null; // a read that failed is not still running
      inFlight -= 1;
      changed();
    }
  }

  /** A cycle that stopped on this computer's own disk: the server may be well, but nothing goes or comes until it can write. */
  function failedHere(err: unknown): void {
    lastError = { kind: 'local', status: null, message: err instanceof Error ? err.message : String(err) };
  }

  function run(fn: () => Promise<void>): Promise<void> {
    if (running) {
      if (wanted !== tickNow) wanted = fn;
      return running;
    }
    running = (async () => {
      try {
        for (let next: (() => Promise<void>) | null = fn; next; next = wanted, wanted = null) { current = next; await next(); }
      } finally { running = null; current = null; }
    })();
    return running;
  }

  /** The ops queue's send. A fault in it is logged, and the pull still runs. */
  async function afterPushNow(r: Remote): Promise<void> {
    try { await afterPush?.(r); } catch (err) {
      if (err instanceof SyncOffline) throw err;
      log('sync ops', err);
    }
  }

  async function tickNow(): Promise<void> {
    try { await sync.scan(); } catch (err) { if (remote) { failedHere(err); changed(); } throw err; }
    await guarded(async (r) => { await pushNow(r); await afterPushNow(r); await pullNow(r); await pushNow(r); await readHistory(r); }, true);
    // the server is well, but a folder here was not read: what is in it may not have gone
    if (remote && unread.length && lastError === null) { failedHere(new Error(unread.join('; '))); changed(); }
  }
  const pushRun = () => sync.push();
  const pullRun = () => sync.pull();

  const sync: Sync = {
    root,
    setRemote(r) { remote = r; online = null; lastAttemptAt = null; lastError = null; history = null; changed(); },
    remote: () => remote,
    async write(scopes, fn, copies) {
      const out = await lock(async () => {
        open();
        dropGone();
        try { return await fn(); } finally {
          // the write itself happened: a scan that fails is logged, and the next full scan catches up
          try { scanNow(scopes); if (copies) scanNow([copies.folder], copies.heldBy); } catch (err) { log('sync scan', err); }
        }
      });
      sync.nudge();
      return out;
    },
    scan: (scopes = ['']) => lock(() => { open(); scanNow(scopes); }),
    push: () => guarded(pushNow, false),
    pull: () => guarded(pullNow, true),
    tick: () => run(tickNow),
    nudge() {
      if (!remote || nudgeTimer) return;
      nudgeTimer = setTimeout(() => { nudgeTimer = null; run(pushRun).catch((err) => log('sync push', err)); }, nudgeDelayMs);
      nudgeTimer.unref?.();
    },
    start(intervalMs = 30_000) {
      if (timer) return;
      const go = () => { sync.tick().catch((err) => log('sync', err)); };
      interval = intervalMs;
      timer = setInterval(go, intervalMs);
      timer.unref?.();
      go();
    },
    async stop() {
      if (timer) clearInterval(timer);
      if (nudgeTimer) clearTimeout(nudgeTimer);
      timer = null; nudgeTimer = null;
      changed();
      await running?.catch(() => undefined);
      await lock(() => saveNow());
    },
    saveIndex: () => saveNow(),
    refresh: () => run(pullRun),
    versions: () => { open(); return new Map(Object.entries(files).map(([p, f]) => [p, f.version])); },
    async writeHeld(fn, sentAt, about) {
      const out = await lock(async () => {
        open();
        // an edit made outside the store since the last scan is journalled before the op, or it
        // would count as the op's own and be replaced by the server's copy; if this fails, the op does not run
        scanNow(['']);
        const before = new Map([...journal.pending()].map(([p, e]) => [p, e.id]));
        const save = about === undefined ? undefined : journal.openSave(about);
        const known = about !== undefined && (files[about]?.version != null || held.has(about) || (save !== undefined && !save.refused));
        const kept = known ? unsentBytes() : new Map<string, Ahead & { bytes: Buffer }>();
        let value: Awaited<ReturnType<typeof fn>>;
        try { value = await fn(); } finally {
          try { scanNow(['']); } catch (err) { log('sync scan', err); }
        }
        const touched: Touched[] = [];
        const unsentToo: string[] = [];
        for (const [p, e] of journal.pending()) {
          if (before.get(p) === e.id) continue;
          // a file with an unsent edit from before the op now holds both: it goes up as a file.
          // An entry an earlier queued op made is no such edit; one newer than that op's is.
          const moved = sentAt !== undefined && (sentAt.get(p) ?? null) !== (files[p]?.version ?? null);
          if ((before.get(p) ?? 0) > (held.get(p) ?? 0)) unsentToo.push(p);
          touched.push({ path: p, upTo: e.id, ...(files[p]?.hash ? { made: files[p].hash } : {}), ...(moved ? { moved } : {}) });
        }
        if (!unsentToo.every((p) => kept.has(p))) return { out: value, touched: [], mixed: unsentToo, ahead: [] };
        const ahead = unsentToo.map((p) => {
          const { bytes, ...rest } = kept.get(p)!;
          fs.mkdirSync(path.dirname(aheadFile(rest.version)), { recursive: true });
          justKept.add(rest.version);
          writeFileDurable(aheadFile(rest.version), bytes, platform);
          return rest;
        });
        for (const t of touched) held.set(t.path, t.upTo);
        for (const { path: p, made } of touched) if (made && p.endsWith('.html')) keepMade(p, made);
        return { out: value, touched, mixed: [], ahead };
      });
      return out;
    },
    hold(touched) { for (const t of touched) held.set(t.path, Math.max(held.get(t.path) ?? 0, t.upTo)); },
    unhold(touched) {
      for (const { path: p, upTo } of touched) {
        if ((held.get(p) ?? 0) > upTo) continue;
        held.delete(p);
        // words sent since moved the server's version on
        const latest = journal.latest(p);
        if (latest?.op === 'delete' && files[p]?.version && latest.base !== files[p].version) journal.append('delete', p, files[p].version, latest.after);
      }
    },
    async sendAhead(r, ahead) {
      for (let tries = 0; tries < 5; tries += 1) {
        const job = await lock(() => nextAhead(ahead));
        if (!job) return;
        const tried = new Set([ahead.path]);
        await sendJob(r, job, tried, new Set());
        if (blobId(job.bytes) === ahead.version && tried.has(ahead.path)) return;
      }
      throw new SyncOffline(`${ahead.path}: the words before an op could not be sent yet`);
    },
    async lend(r, t, version) {
      open();
      const { path: p, made } = t;
      if (t.lent || !made || made === version || !lendable(t) || (journal.latest(p)?.id ?? 0) <= t.upTo) return;
      const bytes = fs.readFileSync(aheadFile(made));
      if (blobId(bytes) !== made) { fs.rmSync(aheadFile(made), { force: true }); return; }
      // sent as a new file over the one that is there, so it is refused; the server keeps the bytes of every save it is sent
      const out = await r.put(p, bytes, null, randomUUID());
      if (out.ok || out.code === 'stale') { t.lent = true; trace('sync ops', `${p}: the server has the copy the newer words were written on`); return; }
      log('sync ops', `${p}: the server would not take the copy the newer words were written on (${out.status} ${out.code})`);
      fs.rmSync(aheadFile(made), { force: true });
    },
    offList: (p) => { open(); if (staysHere(p)) dropGone(); return isSynced(p) && !travels(p); },
    askList: (r) => { open(); return learn(r); },
    setOnMoved(fn) { onMoved = fn; },
    serversName(p) {
      open();
      if (!ignoresCase || files[p]?.version != null) return p;
      const other = otherName(p);
      return other !== undefined && files[other].version !== null ? other : inServersFolder(p);
    },
    inServersFolder: (p) => { open(); return inServersFolder(p); },
    keepAhead(versions) {
      const keep = new Set(versions);
      for (const version of keep) justKept.delete(version);
      let names: string[] = [];
      try { names = fs.readdirSync(path.join(dir, 'ahead')); } catch { return; }
      for (const name of names) if (!keep.has(name) && !justKept.has(name)) { try { fs.rmSync(aheadFile(name), { force: true }); } catch (err) { log('sync ops', err); } }
    },
    writtenSince: (touched) => { open(); return touched.some(({ path: p }) => (journal.latest(p)?.id ?? 0) > (held.get(p) ?? 0)); },
    release: (touched, server, refused, ahead = [], goesUp) => lock(() => {
      open();
      const words = ahead.filter((a) => !a.path.endsWith('.json')).flatMap((a) => aheadBytes(a) ?? []);
      const left: Touched[] = [];
      for (const t of touched) {
        try {
          if (releaseOne(t, server, refused, words, goesUp)) { if ((held.get(t.path) ?? 0) <= t.upTo) held.delete(t.path); } else left.push(t);
        } catch (err) {
          // locked, or a full disk: this file waits and the others go on
          left.push(t);
          unreleased.add(t.path, err);
        }
      }
      dirty();
      return left;
    }),
    setAfterPush(fn) { afterPush = fn; },
    setBeforePut(fn) { beforePut = fn; },
    pending: () => { open(); return sendable().map(([p]) => p); },
    clashes: readClashes,
    status: () => {
      open();
      // as pending() does: a file the server does not serve is not waiting to go
      const pending = sendable().map(([, e]) => e);
      return {
        pending: pending.length, clashes: clashCount, staying: sync.staying().length, waitsFor, online, lastSync,
        trying: inFlight > 0,
        pendingPaths: pending.map((e) => e.path),
        oldestPendingAt: pending.reduce<string | null>((min, e) => (min === null || e.at < min ? e.at : min), null),
        lastAttemptAt,
        nextAttemptAt: timer && lastAttemptAt ? new Date(Date.parse(lastAttemptAt) + interval).toISOString() : null,
        lastError,
        retryPaths: (state.retry ?? []).filter(travels),
        notServedPaths: notServed.filter((p) => !isListed(p)),
        resync,
        history,
      };
    },
    onChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    async tryNow() {
      if (!remote) return { ok: false, reason: 'no server is set' };
      // tick() while one runs asks for another after it; this only waits for the one there is
      try { await (running && (current === tickNow || wanted === tickNow) ? running : sync.tick()); } catch (err) {
        log('sync', err);
        return { ok: false, reason: (err as Error).message };
      }
      return lastError ? { ok: false, reason: lastError.message } : { ok: true, reason: null };
    },
    staying() {
      open();
      if (counted) return counted;
      const count = new Map<string, number>();
      for (const p of new Set([...stays.values()].filter(isListed).flatMap((name) => heldFiles(name)))) count.set(entryOf(p), (count.get(entryOf(p)) ?? 0) + 1);
      const theirs = new Set(Object.keys(files).filter((p) => files[p].version !== null).map(entryOf));
      counted = [...count].map(([p, n]) => ({ path: p, files: n, ...(p !== '.neo' && theirs.has(p) ? { part: true as const } : {}) })).sort((a, b) => (a.path < b.path ? -1 : 1));
      return counted;
    },
    async upload(paths) {
      await lock(() => {
        open();
        const going = [...stays.values()].filter((name) => isListed(name) && (!paths || paths.includes(entryOf(name))));
        const known = new Set(going.flatMap((name) => heldFiles(name)).map(keyOf));
        const before = [...stays.values()];
        // one that says it failed has sent nothing, and can be asked for again
        try { setStays(before.filter((name) => !going.includes(name))); } catch (err) { holdStays(before); throw err; }
        try { scanNow(['']); } catch (err) { log('sync scan', err); }
        for (const p of Object.keys(files)) if (known.has(keyOf(p))) files[p].old = true;
        dirty();
      });
      sync.nudge();
    },
    trace: (source, line) => { open(); trace(source, line); },
    onItsWay: (p) => lock(() => {
      open();
      const at = listedIn(p);
      if (!remote || !at || files[p] || !travels(p)) return false;
      checkOne(at.list);
      return listed(at.list)?.ids.has(at.id) === true && state.missing?.[p] !== NO_FILE;
    }),
    keepAside(p, why, text) {
      open();
      const at = new Date().toISOString();
      const kept = text === undefined ? keepLocal(p, at) : keepBytes(p, at, Buffer.from(text));
      record({ at, path: p, kind: 'stale', code: why, ...(kept ? { kept } : {}) });
    },
  };
  return sync;
}
