import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appendLineDurable, writeFileDurable } from '../durable.ts';
import type { Log } from '../types.ts';
import { SYNC_DIR, type Clash, type Staying, type Sync, type SyncStatus } from './engine.ts';
import { isNote } from './notes.ts';
import type { OpsQueue } from './ops.ts';

// What the window shows of sync: the engine's status, the ops queue and what needs a look, as one
// snapshot, with the writer's seen marks. Items come from this device's clash records and the
// server's backup state only; the library's shared report speaks for other devices too.

/** A backup trouble shorter than this is usually gone by the next push. */
const BACKUP_AFTER_MS = 60 * 60_000;
const ITEMS_MAX = 200;
const SEEN_LINES_MAX = 1000;
const STAYING_NAMED = 5;

export interface SyncItem {
  /** Made from when, where and what, so it is the same after a restart. */
  id: string;
  kind: Clash['kind'] | 'backup' | 'not-served' | 'staying';
  /** '' for the backup, for files the server does not serve and for what stays. */
  path: string;
  /** not-served: the files that stay on this computer, sorted. */
  paths?: string[];
  /** '' for what stays, which has no time of its own. */
  at: string;
  keptPath: string | null;
  detail: string | null;
  staying?: StayingSummary;
  seen: boolean;
}

/** What is only on this computer, counted, with the first few by path. */
export interface StayingSummary {
  books: number;
  notes: number;
  files: number;
  /** Books and notes the server has, but for some of their files. */
  bookParts: number;
  noteParts: number;
  /** `.neo`, the app's own records, comes last. */
  named: { path: string; part: boolean }[];
  more: number;
}

export interface SyncViewState extends Pick<SyncStatus, 'online' | 'trying' | 'pendingPaths' | 'oldestPendingAt' | 'resync' | 'lastSync' | 'lastAttemptAt' | 'nextAttemptAt' | 'lastError' | 'waitsFor' | 'retryPaths' | 'history'> {
  server: string | null;
  pendingCount: number;
  opsQueued: number;
  /** Newest first. */
  items: SyncItem[];
  unseen: number;
}

export interface SyncView {
  snapshot(): SyncViewState;
  markSeen(ids: readonly string[]): void;
  markUnseen(id: string): void;
  /** Calls `fn` with the snapshot after changes, at most once per throttle window. Returns the unsubscribe. */
  subscribe(fn: (state: SyncViewState) => void): () => void;
  /** The kept words of an item; null when it has none here. */
  keptCopy(id: string): Promise<{ path: string; text: string } | null>;
  /** All of what stays, for the item with this id; null once the list is another. */
  staying(id: string): Staying[] | null;
  /** Has what stays go up, as the item with this id lists it. False, with nothing sent, once the list is another. */
  upload(id: string): Promise<boolean>;
  /** Stops listening, for when the library is swapped. */
  close(): void;
}

export interface SyncViewOptions {
  sync: Sync;
  ops: Pick<OpsQueue, 'queued' | 'onChange'>;
  root: string;
  server: () => string | null;
  log: Log;
  now?: () => number;
  throttleMs?: number;
}

const idOf = (...parts: string[]): string => createHash('sha1').update(parts.join('\0')).digest('hex').slice(0, 16);
const earlier = (a: string | null, b: string | null): string | null => (a === null || (b !== null && b < a) ? b : a);

/** Its id comes from the paths, so a list that changed is a new item. */
const stayingId = (list: readonly Staying[]): string => idOf('staying', ...list.map((e) => e.path));
function summaryOf(list: readonly Staying[]): StayingSummary {
  const out: StayingSummary = { books: 0, notes: 0, files: 0, bookParts: 0, noteParts: 0, named: [], more: 0 };
  for (const { path: p, files, part = false } of list) {
    if (p === '.neo') out.files += files;
    else if (/^book-[^/]*$/.test(p)) out[part ? 'bookParts' : 'books'] += 1;
    else if (isNote(p)) out[part ? 'noteParts' : 'notes'] += 1;
    else out.files += 1;
    if (out.named.length < STAYING_NAMED) out.named.push({ path: p, part }); else out.more += 1;
  }
  return out;
}

export function createSyncView({ sync, ops, root, server, log, now = Date.now, throttleMs = 500 }: SyncViewOptions): SyncView {
  const file = path.join(root, SYNC_DIR, 'seen.jsonl');
  // id -> the last line about it says seen
  let marks: Map<string, boolean> | null = null;
  let lines = 0;
  // the not-served row's id and when this view first saw that list
  let notServed: { id: string; at: string } | null = null;

  function load(): Map<string, boolean> {
    if (marks) return marks;
    marks = new Map();
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log('sync seen', err); }
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      lines += 1;
      try {
        const line = JSON.parse(raw) as { seen?: string; unseen?: string };
        if (line.seen !== undefined) marks.set(line.seen, true);
        else if (line.unseen !== undefined) marks.set(line.unseen, false);
      } catch { log('sync seen', 'dropped an unreadable line of seen.jsonl'); }
    }
    return marks;
  }

  /** What stays, with the app's own records last. */
  const stayingNow = (): Staying[] => sync.staying().toSorted((a, b) => Number(a.path === '.neo') - Number(b.path === '.neo'));
  function stayingOf(id: string): Staying[] | null {
    const list = stayingNow();
    return list.length && stayingId(list) === id ? list : null;
  }

  /** Every item, newest first, uncapped. What stays has no time, so it comes last. */
  function everyItem({ history, notServedPaths: offList }: Pick<SyncStatus, 'history' | 'notServedPaths'>): SyncItem[] {
    const seen = load();
    const found = new Map<string, Omit<SyncItem, 'seen'>>();
    for (const c of sync.clashes()) {
      const id = idOf(c.at, c.path, c.kind);
      found.set(id, { id, kind: c.kind, path: c.path, at: c.at, keptPath: c.kept ?? null, detail: c.code ?? null });
    }
    if (history?.since && now() - Date.parse(history.since) > BACKUP_AFTER_MS) {
      const id = idOf('backup', history.since);
      found.set(id, { id, kind: 'backup', path: '', at: history.since, keptPath: null, detail: history.message });
    }
    if (offList.length) {
      const paths = [...offList].sort();
      const id = idOf('not-served', ...paths);
      if (notServed?.id !== id) notServed = { id, at: new Date(now()).toISOString() };
      found.set(id, { id, kind: 'not-served', path: '', paths, at: notServed.at, keptPath: null, detail: null });
    }
    const staying = stayingNow();
    if (staying.length) found.set(stayingId(staying), { id: stayingId(staying), kind: 'staying', path: '', at: '', keptPath: null, detail: null, staying: summaryOf(staying) });
    return [...found.values()]
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
      .map((item) => ({ ...item, seen: seen.get(item.id) === true }));
  }
  /** Every unseen item, so none goes uncounted, and the newest seen ones up to ITEMS_MAX in all. What stays is always there: its row is the one place to upload it from. */
  function items(s: Pick<SyncStatus, 'history' | 'notServedPaths'>): SyncItem[] {
    const all = everyItem(s);
    let room = ITEMS_MAX - all.filter((i) => !i.seen).length;
    return all.filter((i) => !i.seen || i.kind === 'staying' || room-- > 0);
  }

  function snapshot(): SyncViewState {
    const s = sync.status();
    const queued = ops.queued();
    const list = items(s);
    return {
      server: server(),
      online: s.online, trying: s.trying,
      pendingPaths: s.pendingPaths,
      pendingCount: s.pendingPaths.length + queued.count,
      oldestPendingAt: earlier(s.oldestPendingAt, queued.oldestAt),
      opsQueued: queued.count,
      resync: s.resync, lastSync: s.lastSync, lastAttemptAt: s.lastAttemptAt, nextAttemptAt: s.nextAttemptAt, lastError: s.lastError, waitsFor: s.waitsFor, retryPaths: s.retryPaths, history: s.history,
      items: list,
      unseen: list.filter((i) => !i.seen).length,
    };
  }

  // --- subscribers
  const subscribers = new Set<(state: SyncViewState) => void>();
  let timer: NodeJS.Timeout | null = null;
  let last = 0;
  function emit(): void {
    timer = null;
    let state: SyncViewState;
    try { state = snapshot(); } catch (err) { last = Date.now(); log('sync view', err); return; }
    // the window counts from delivery: a slow snapshot (the first opens the library) must not shorten the gap subscribers see
    last = Date.now();
    for (const fn of subscribers) { try { fn(state); } catch (err) { log('sync view', err); } }
  }
  /** The snapshot is read when the timer fires, so the last change of a burst is in it. */
  function changed(): void {
    if (timer || !subscribers.size) return;
    timer = setTimeout(emit, Math.max(0, last + throttleMs - Date.now()));
    timer.unref?.();
  }
  const offSync = sync.onChange(changed);
  const offOps = ops.onChange(changed);

  // --- seen marks
  function mark(id: string, seen: boolean): boolean {
    const all = load();
    if ((all.get(id) === true) === seen) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    appendLineDurable(file, JSON.stringify(seen ? { seen: id, at: new Date(now()).toISOString() } : { unseen: id, at: new Date(now()).toISOString() }));
    all.set(id, seen);
    lines += 1;
    return true;
  }
  /** Keeps a line for each item still on record and seen: an item with no line is unseen. */
  function compact(): void {
    if (lines <= SEEN_LINES_MAX) return;
    // every seen item still on record, listed or not: one dropped here would come back unseen
    const kept = everyItem(sync.status()).filter((i) => i.seen).map((i) => i.id);
    const at = new Date(now()).toISOString();
    writeFileDurable(file, kept.map((seen) => `${JSON.stringify({ seen, at })}\n`).join(''));
    marks = new Map(kept.map((id) => [id, true]));
    lines = kept.length;
  }

  return {
    snapshot,
    markSeen(ids) {
      let any = false;
      for (const id of ids) any = mark(id, true) || any;
      if (!any) return;
      compact();
      changed();
    },
    markUnseen(id) {
      if (!mark(id, false)) return;
      compact();
      changed();
    },
    subscribe(fn) { subscribers.add(fn); return () => { subscribers.delete(fn); }; },
    async keptCopy(id) {
      // any item on record: a row drawn a moment ago may have made way for newer since
      const kept = everyItem(sync.status()).find((i) => i.id === id)?.keptPath;
      if (!kept) return null;
      let text: string;
      try {
        const top = fs.realpathSync(root);
        const real = fs.realpathSync(path.resolve(root, kept));
        const rel = path.relative(top, real);
        if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
          log('sync view', `refused a kept copy outside the library: ${kept}`);
          return null;
        }
        text = fs.readFileSync(real, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log('sync view', err);
        return null;
      }
      return { path: kept, text };
    },
    staying: stayingOf,
    async upload(id) {
      const list = stayingOf(id);
      if (!list) return false;
      await sync.upload(list.map((e) => e.path));
      return true;
    },
    close() {
      offSync();
      offOps();
      subscribers.clear();
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
