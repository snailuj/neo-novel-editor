// The phone's side of quick capture. Everything typed or ticked goes in a queue on the phone
// first and then to the server, in the order it was made, and leaves the queue only when the
// server has it. What the page shows is the last known page with the waiting changes on it.
import { blobId } from '../store/sync/blob.ts';
import { SyncOffline, type Refused, type Remote } from '../store/sync/remote.ts';
import { createInbox, type Kept } from './capture-inbox.ts';
import { fileName, listBody, numbered, page as writePage, type Capture } from './capture-page.ts';
import { applyEdits, countOf, plainText, readCapture, type Edit, type Page } from './capture-read.ts';
import type { Store } from './capture-store.ts';

/** `tried`: the number of the last name asked for, so a repeat starts there and knows it may be its own. */
interface NewEntry { op: 'new'; id: string; title: string; name: string; html: string; tried?: number }
/** `target`: the page's path, or the id of a capture that is still waiting itself. */
interface EditEntry { op: 'edit'; id: string; target: string; title: string; edit: Edit }
type Entry = NewEntry | EditEntry;
type Held<E extends Entry = Entry> = { key: string; entry: E };

/** `missed`: ticks on items another device took out. `gone`: the list itself is gone, and items added to it are now a list of their own. */
export interface Notice { kind: 'missed' | 'gone'; title: string; words: string[] }

export interface Row { key: string; id: string; title: string; preview: string; ticked: number; total: number; waiting: boolean }
/** `page` null: this page's shape is not one the phone can change, so its `words` are shown read-only. */
export interface View { key: string; title: string; html: string; page: Page | null; words: string[]; waiting: boolean }

export interface Desk {
  /** Keeps a capture on the phone; its id, or null when the phone would not store it. */
  keep(capture: Capture): string | null;
  /** Sends a capture the phone would not store. false: no answer, so the words are only where they were typed. */
  sendNow(capture: Capture): Promise<boolean>;
  tick(key: string, index: number, on: boolean): void;
  add(key: string, text: string): void;
  waits(id: string): boolean;
  /** How many captures and changes the server does not have yet. */
  waiting(): number;
  /** Whether something waiting is held by this page alone, because the phone would not store it. */
  loose(): boolean;
  refused(): { title: string; code: string }[];
  /** Whether the server answered when it was last asked; null before that. */
  reached(): boolean | null;
  rows(): Row[];
  open(key: string): View | null;
  /** Asks the server for a page this phone has no words of. false: the server has none either. */
  fetch(key: string): Promise<boolean>;
  send(): Promise<void>;
  /** Reads the inbox again; whether the server answered. */
  refresh(): Promise<boolean>;
  /** Both, now, and again every 15 seconds while something waits or the server does not answer. */
  sync(): Promise<void>;
  close(): void;
}

export interface DeskOptions { remote: Remote; store: Store; log(message: string): void; now(): Date; notice?(notice: Notice): void; changed?(): void }

const AGAIN_MS = 15_000;
const WAIT = 'wait.';
const NAME_TAKEN = new Set(['stale', 'case_clash', 'path_conflict']);

const encode = (html: string) => new TextEncoder().encode(html);
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
const fileTitle = (path: string) => path.replace(/^inbox\//, '').replace(/\.html$/, '');

function titleOf(html: string, page: Page | null, path: string): string {
  const raw = page ? page.title : plainText(/<title[^>]*>([\s\S]*?)<\/title/i.exec(html)?.[1] ?? '').join(' ');
  return raw || fileTitle(path);
}

/** What a list still needs, or the words of a note after its title. */
function previewOf({ page, title, words }: View): string {
  if (page?.kind !== 'list') {
    const lines = page ? page.lines.map((line) => line.text) : words;
    return (lines[0] === title ? lines.slice(1) : lines).join(' ').slice(0, 200);
  }
  const open = page.items.filter((i) => !i.on);
  return (open.length > 0 ? open : page.items).map((i) => i.text).join(', ').slice(0, 200);
}

/** Whether a page is the capture that was sent, edited since: the same day and title, with every word still in it. */
function isOurs(sent: string, found: Kept): boolean {
  const [ours, theirs] = [readCapture(sent), readCapture(found.html)];
  return ours !== null && theirs !== null && ours.title === theirs.title && ours.created === theirs.created
    && ours.lines.every((line) => theirs.lines.some((l) => l.text === line.text));
}

export function createDesk({ remote, store, log, now, notice = () => {}, changed = () => {} }: DeskOptions): Desk {
  const inbox = createInbox({ remote, store });
  /** Entries the phone would not store, held while the page is open. */
  const held = new Map<string, Entry>();
  let refusals = new Map<string, { title: string; code: string }>();
  let answered: boolean | null = null;
  let sending: Promise<void> | null = null;
  let refreshing: Promise<boolean> | null = null;
  let again = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // ---- the queue: one stored name per entry, so two open pages never write over each other's

  function entries(): Held[] {
    const names = [...new Set([...store.names(WAIT), ...held.keys()])].sort();
    return names.map((key) => ({ key, entry: held.get(key) ?? store.get<Entry>(key) })).filter((e): e is Held => e.entry !== null);
  }

  const nextKey = (id: string) => {
    const last = [...store.names(WAIT), ...held.keys()].sort().at(-1);
    return `${WAIT}${String(Number(last?.split('.')[1] ?? 0) + 1).padStart(8, '0')}.${id}`;
  };

  /** Whether the phone stored it. Either way it is in the queue. */
  function put(key: string, entry: Entry): boolean {
    const stored = store.set(key, entry);
    if (stored) held.delete(key); else held.set(key, entry);
    return stored;
  }

  function drop(done: readonly Held[]): void {
    for (const { key } of done) { store.remove(key); held.delete(key); }
  }

  const editsOf = (target: string) => entries().filter((e): e is Held<EditEntry> => e.entry.op === 'edit' && e.entry.target === target);
  const isNew = (e: Held): e is Held<NewEntry> => e.entry.op === 'new';
  const waitingNew = (id: string) => entries().filter(isNew).find((e) => e.entry.id === id);
  const made = (capture: Capture): NewEntry => ({ op: 'new', id: newId(), ...capture });

  // ---- sending

  /** The next name nobody is known to have. A page of these very bytes counts as free: it would be ours. */
  function freeFrom(name: string, version: string, from: number): number {
    let n = from;
    while (![undefined, version].includes(inbox.version(numbered(name, n)))) n += 1;
    return n;
  }

  async function sendNew(waiting: Held<NewEntry>): Promise<void> {
    const { entry } = waiting;
    const bytes = encode(entry.html);
    const version = blobId(bytes);
    for (let n = entry.tried ?? freeFrom(entry.name, version, 1); ; n = freeFrom(entry.name, version, n + 1)) {
      const path = numbered(entry.name, n);
      const repeat = entry.tried === n;
      entry.tried = n;
      put(waiting.key, entry);
      const result = await remote.put(path, bytes, null, `${entry.id}-${n}`);
      if (result.ok) return land(waiting, path, { version, html: entry.html, exact: true }, result.version ?? version);
      if (!NAME_TAKEN.has(result.code)) return refuse([waiting], result);
      if (!repeat) continue;
      const found = await inbox.fetch(path);
      if (found && isOurs(entry.html, found)) return land(waiting, path, found, found.version);
    }
  }

  function land(waiting: Held<NewEntry>, path: string, page: Kept, version: string): void {
    const { id } = waiting.entry;
    inbox.landed(path, { ...page, from: id }, version);
    // before the entry goes: a change made to the waiting capture has to know where it went
    for (const { key, entry } of editsOf(id)) put(key, { ...entry, target: path });
    drop([waiting]);
    log(`saved ${path}`);
  }

  function refuse(group: readonly Held[], { status, code }: Refused): void {
    for (const { key, entry } of group) refusals.set(key, { title: entry.title, code });
    log(`refused ${group[0].entry.title}: ${status} ${code}`);
  }

  async function sendEdits(path: string): Promise<void> {
    let page = inbox.page(path);
    for (let tries = 0, fresh = false; tries < 10; tries++) {
      const group = editsOf(path);
      if (group.length === 0) return;
      if (!page) {
        page = await inbox.fetch(path);
        fresh = true;
      }
      const done = page?.exact ? applyEdits(page.html, group.map((e) => e.entry.edit)) : null;
      // the words kept on the phone may be old, so nothing is given up on without asking
      if (!fresh && (!done || done.missed.length > 0 || done.html === page!.html)) { page = null; continue; }
      if (!page || !done) return gone(path, group);
      const result = await write(path, page, done.html);
      if (result.ok) return settle(group, done.missed);
      if (result.code !== 'stale') return refuse(group, result);
      page = null;
    }
    throw new SyncOffline(`${path} kept changing`);
  }

  async function write(path: string, page: Kept, html: string): Promise<{ ok: true } | Refused> {
    if (html === page.html) return { ok: true };
    const bytes = encode(html);
    const version = blobId(bytes);
    const result = await remote.put(path, bytes, page.version);
    if (!result.ok) return result;
    inbox.landed(path, { ...page, version, html }, result.version ?? version);
    log(`saved ${path}`);
    return { ok: true };
  }

  function settle(group: readonly Held<EditEntry>[], missed: readonly Edit[]): void {
    drop(group);
    if (missed.length > 0) tell({ kind: 'missed', title: group[0].entry.title, words: missed.map((e) => e.text) });
  }

  function tell(what: Notice): void {
    log(`${what.kind}: ${what.title}: ${what.words.length}`);
    notice(what);
  }

  /** The list is not there to change any more. Ticks have nothing left to say, but added words do. */
  function gone(path: string, group: readonly Held<EditEntry>[]): void {
    const edits = group.map((e) => e.entry.edit);
    const added = edits.filter((e) => e.op === 'add');
    const { title } = group[0].entry;
    if (added.length > 0) {
      const html = writePage(title, listBody(added.map(({ text }) => ({ text, on: false }))), now());
      const entry = made({ title, name: fileName(title, now()), html });
      // counted again from nothing, so a tick on an added item finds it in the new list
      const ticks = edits.filter((e) => e.op === 'tick' && added.some((a) => a.text === e.text)).map((e) => ({ ...e, nth: 0 }));
      put(nextKey(entry.id), { ...entry, html: applyEdits(html, ticks)!.html });
      again = true;
    }
    drop(group);
    log(`${path} is gone or no longer a list`);
    tell({ kind: 'gone', title, words: added.map((e) => e.text) });
  }

  /** One go at everything waiting. A file the server fails on is passed over; a dropped connection ends the go. */
  async function sendAll(): Promise<void> {
    refusals = new Map();
    const tried = new Set<string>();
    const about = ({ entry }: Held) => (entry.op === 'new' ? entry.id : entry.target);
    for (;;) {
      const next = entries().find((e) => !tried.has(about(e)));
      if (!next || closed) return;
      tried.add(about(next));
      try {
        if (isNew(next)) await sendNew(next);
        else if (!waitingNew(about(next))) await sendEdits(about(next));
        answered = true;
      } catch (err) {
        if (!(err instanceof SyncOffline)) throw err;
        log(`no answer: ${err.message}`);
        answered = false;
        if (err.whole || err.cause !== undefined) return;
      }
      changed();
    }
  }

  function send(): Promise<void> {
    again = true;
    sending ??= (async () => {
      while (again) {
        again = false;
        await sendAll();
      }
    })().finally(() => { sending = null; schedule(); changed(); });
    return sending;
  }

  /** Whether the server answered. */
  function refresh(): Promise<boolean> {
    refreshing ??= inbox.refresh(changed).then(() => (answered = true), (err: unknown) => {
      if (!(err instanceof SyncOffline)) throw err;
      log(`no answer: ${err.message}`);
      return (answered = false);
    }).finally(() => { refreshing = null; schedule(); changed(); });
    return refreshing;
  }

  async function sync(): Promise<void> {
    const [, seen] = await Promise.all([send(), refresh()]);
    // the server is there after all, so what went unanswered need not wait for the next round
    if (seen && entries().some(({ key }) => !refusals.has(key))) await send();
  }

  function schedule(): void {
    clearTimeout(timer);
    if (closed || (answered !== false && entries().length === 0)) return;
    timer = setTimeout(() => { sync().catch((err: unknown) => { log(`error: ${(err as Error).stack}`); }); }, AGAIN_MS);
  }

  // ---- what the page shows

  const pathOf = (key: string) => (key.startsWith('inbox/') ? key : inbox.landedAs(key));

  function open(key: string): View | null {
    const waiting = waitingNew(key)?.entry;
    const target = waiting ? key : pathOf(key);
    const base = waiting ? { html: waiting.html, exact: true } : target && inbox.page(target);
    if (!target || !base) return null;
    const edits = editsOf(target);
    const html = (base.exact ? applyEdits(base.html, edits.map((e) => e.entry.edit)) : null)?.html ?? base.html;
    const page = base.exact ? readCapture(html) : null;
    return { key: target, title: waiting?.title ?? titleOf(html, page, target), html, page, words: page ? [] : plainText(html), waiting: waiting !== undefined || edits.length > 0 };
  }

  function row(key: string): Row {
    const id = inbox.page(key)?.from ?? key;
    const view = open(key);
    if (!view) return { key, id, title: fileTitle(key), preview: '', ticked: 0, total: 0, waiting: false };
    const items = view.page?.items ?? [];
    return { key, id, title: view.title, preview: previewOf(view), ticked: items.filter((i) => i.on).length, total: items.length, waiting: view.waiting };
  }

  function change(key: string, edit: Edit): void {
    const target = open(key)?.key ?? pathOf(key) ?? key;
    const entry: EditEntry = { op: 'edit', id: newId(), target, title: open(key)?.title ?? fileTitle(target), edit };
    // a box tapped again is one change, the last
    const before = edit.op === 'add' ? [] : editsOf(target).filter(({ entry: { edit: e } }) => e.op === 'tick' && e.text === edit.text && e.nth === edit.nth);
    put(nextKey(entry.id), entry);
    drop(before);
    changed();
  }

  return {
    keep(capture) {
      const entry = made(capture);
      const key = nextKey(entry.id);
      if (!put(key, entry)) { held.delete(key); return null; }
      changed();
      return entry.id;
    },
    async sendNow(capture) {
      const entry = made(capture);
      const key = nextKey(entry.id);
      held.set(key, entry);
      try {
        await send();
        return !held.has(key);
      } finally { held.delete(key); }
    },
    tick(key, index, on) {
      const items = open(key)?.page?.items ?? [];
      const { text } = items[index];
      change(key, { op: 'tick', text, nth: items.slice(0, index).filter((i) => i.text === text).length, on });
    },
    add(key, text) {
      // words are kept even for a page the phone cannot show just now; sending finds where they go
      const page = open(key)?.page;
      change(key, { op: 'add', text, nth: page ? countOf(page, text) : 0 });
    },
    waits: (id) => waitingNew(id) !== undefined,
    waiting: () => entries().length,
    loose: () => held.size > 0,
    refused: () => entries().flatMap(({ key }) => refusals.get(key) ?? []),
    reached: () => answered,
    rows() {
      const waiting = entries().filter(isNew).map((e) => e.entry);
      // in the inbox already, though the answer that said so was lost
      const unheard = new Set(waiting.map(({ name, tried, html }) => {
        const path = numbered(name, tried ?? 1);
        return inbox.version(path) === blobId(encode(html)) ? path : null;
      }));
      return [...waiting.map((e) => row(e.id)).reverse(), ...inbox.newest().filter((path) => !unheard.has(path)).map(row)];
    },
    open,
    async fetch(key) { const path = pathOf(key); return path !== null && (await inbox.fetch(path)) !== null; },
    send, refresh, sync,
    close() { closed = true; clearTimeout(timer); },
  };
}
