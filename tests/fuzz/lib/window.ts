// The open window of one device on one book, as the app keeps it: what it read of the book at
// some moment, and saves from that. It goes through the store, as the app's does, in the app's
// order. It hears of the disk only when it looks (app/saving.js refreshFromDisk), so
// between looks it is stale. A pause in typing is no part of it: the page is always as last saved.
import fs from 'node:fs';
import path from 'node:path';
import { createFsStore } from '../../../src/store/fs-store.ts';
import { createSyncedStore, type SyncedStore } from '../../../src/store/synced-store.ts';
import { StoreError } from '../../../src/store/types.ts';
import { chapterIn, chapterPath, parseBook, readText, type Book } from './books.ts';
import { isInjected, unreadable } from './device-disk.ts';
import { missesNotes } from './footnotes.ts';
import { wrote, type Wrote } from './gone.ts';
import { knows, knowsIfAsked, landed, type Knew } from './heard.ts';
import { acted, bar, bothActed, changedByOther, clashesOver, mergedByOther, stopped, takenBack, writtenIn, type Act, type Copy } from './limits.ts';
import { lettingGo } from './old-copy.ts';
import { copyWords, moveWords, note, wordsIn } from './oracle.ts';
import { detail, withNote, type Run } from './run.ts';
import { putBackIn } from './thrown.ts';
import { setAside, listsOf, openSides, readSides, repoint, setStickies, sidePath, takeInSides, toDarlings, undoNotes, writeSide, flushSides, mergeSidecar, copyList, keyOfEntry, type Entry, type Lists, type SideName, type Sides } from './window-sides.ts';
import type { Device } from './world.ts';

type Pages = Map<string, string>;

/** What ⌘Z puts back (app/undo.js captureStructure). `after` is the state the action itself left, until something is typed. */
interface Put { chapters: string[]; notes: string[] }
export interface Snap { label: 'split' | 'merge' | 'delete' | 'move' | 'throw'; order: string[]; pages: Pages; lists: Lists; after: { pages: Pages; lists: Lists } | null; act: Act | null; /** For a split taken back: that, as an act of its own on the chapter the split had made. */ turned?: Act; /** For a redo: the chapters and the notes the undo had put back, which is all that this may take out. */ put?: Put }

export interface Win {
  run: Run; d: Device; book: string; store: SyncedStore; introduced: boolean;
  /** The book.json it holds, and the pages of the chapters in it. */
  meta: Book; pages: Pages;
  /** What it last knew each chapter's file to hold (app/saving.js diskKnown), which a save tells the store. */
  disk: Pages;
  /** What its device knew of each chapter when it last read the page off the disk. */
  knew: Map<string, Knew>;
  /** The chapters whose page is newer than the last save of it: a look at the disk leaves them alone, and their save meets what is there. */
  unsaved: Set<string>;
  /** The chapters whose file is there and could not be read here (app/core.js chapterUnloaded): never typed in, saved or deleted until a look reads them. */
  unloaded: Set<string>;
  /** Of those, the ones whose file is still to come from the other device (app/core.js onItsWay). */
  late: Set<string>;
  /** Words typed here that no save has put on the disk yet. */
  fresh: Set<string>;
  /** Every chapter it has ever seen listed, which it tells the store with each save. */
  known: Set<string>;
  /** The list and the rest of the book as it last knew them on disk. */
  savedOrder: string[]; savedSig: string;
  /** The book.json it last took from the disk, which goes with each write of it (app/core.js tookMeta). */
  taken: { key: string; text: string };
  undo: Snap[];
  /** What undos took back, for ⇧⌘Z (app/undo.js redoStack). */
  redo: Snap[];
  /** Darlings and the sticky notes. */
  sides: Sides;
}

let takings = 0;
const took = (meta: Book) => ({ key: `taken-${++takings}`, text: JSON.stringify(meta) });

const BLANK = '<p><br></p>';
/** The store's own lines on what a stale window meets; anything else it logs is a problem. */
const STORE_SAYS = new Set(['conflict', 'book.json', 'kept unsaved', 'unsaved copy removed, its words saved']);
/** A save reads library.json for its catalog. One that an edit here or on the other device deleted comes back from its spare, as the app means it to; one that is there and unreadable is a problem. */
const isDeletedLibrary = (d: Device, source: string, said: string) =>
  source === 'recovered' && /library\.json was (?:unreadable|lost)/.test(said) && !fs.existsSync(path.join(d.root, 'library.json'));
/** A write the disk refused leaves its spare, which stands in for a list that has no file yet. */
const isSpareOfRefused = (source: string, said: string) => source === 'recovered' && /\/(?:darlings|stickies|library|book)\.json was unreadable; restored from \S+\.tmp$/.test(said);
const isAsked = (d: Device, source: string, said: string) => STORE_SAYS.has(source) || isDeletedLibrary(d, source, said) || isSpareOfRefused(source, said) || said.includes('harness: injected');
/** The device's store as the window opened it: what it reads of the book first is the book as it was then, whatever the disk holds by now. */
function storeOf(run: Run, d: Device, opened: Book, sides: Sides): SyncedStore {
  const local = createFsStore({
    root: d.root,
    log: (source, said) => { if (!isAsked(d, source, String(said))) run.world.problems.push(`device ${d.name} store logged ${source}: ${String(said)}`); },
  });
  let first: Book | null = structuredClone(opened);
  const readBookMeta: typeof local.readBookMeta = async (book) => {
    if (!first) return local.readBookMeta(book);
    const was = first;
    first = null;
    return was as never;
  };
  const lists = new Map<string, string>(Object.entries(sides).map(([name, { base }]) => [name, base]));
  const readJSON: typeof local.readJSON = async (book, name, fallback) => {
    const was = lists.get(name);
    if (was === undefined) return local.readJSON(book, name, fallback);
    lists.delete(name);
    return JSON.parse(was) as never;
  };
  // a file held by another program: it can be neither read nor compared before a save
  const readable = (book: string, id: string) => {
    if (unreadable.has(path.join(d.root, book, 'chapters', `${id}.html`))) throw new StoreError('unreadable', 'harness: injected, the file is held');
  };
  const readChapter: typeof local.readChapter = async (book, id) => { readable(book, id); return local.readChapter(book, id); };
  const writeChapter: typeof local.writeChapter = async (book, id, html, expected) => { if (expected !== undefined) readable(book, id); return local.writeChapter(book, id, html, expected); };
  return createSyncedStore({ ...local, readBookMeta, readJSON, readChapter, writeChapter }, d.sync);
}
/** Whether the store says that a chapter with no file has none to come (app/core.js readNewChapter). */
async function isBlank(w: Win, id: string): Promise<boolean> {
  try { await w.store.readChapter(w.book, id); } catch (err) { return err instanceof StoreError && err.code === 'not_found'; }
  return false;
}
/** The store hears what the window read when it opened, which happened outside a step. Only it can say that a chapter with no file then is blank. */
export async function introduce(w: Win): Promise<void> {
  if (w.introduced) return;
  w.introduced = true;
  await w.store.readBookMeta(w.book);
  for (const id of [...w.late]) if (await isBlank(w, id)) { w.late.delete(id); w.unloaded.delete(id); w.disk.set(id, ''); }
  w.run.events.windowUnloaded += w.late.size;
  for (const name of Object.keys(w.sides) as SideName[]) await w.store.readJSON(w.book, name, []);
}

export const pathOf = (w: Win, id: string) => chapterPath(w.book, id);
const diskText = (d: Device, p: string) => readText(path.join(d.root, ...p.split('/')));

/** app/saving.js metaSig: the book without what every device changes all the time. */
const PASSING = new Set(['lastPosition', 'modified', 'wordCount', 'dailyCounts']);
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (typeof v === 'object' && Object.keys(v!).length === 0);
export const sigOf = (meta: Book) => JSON.stringify(Object.keys(meta).sort().filter((k) => !PASSING.has(k) && !isEmpty(meta[k])).map((k) => [k, meta[k]]));

/** Opens the book from the disk as it is (app/editor.js openBook); null when it has no list to read. */
function openWindow(run: Run, d: Device, book: string): Win | null {
  const meta = parseBook(diskText(d, `${book}/book.json`));
  if (!meta) return null;
  // one that cannot be read, or whose file is still to come, opens not loaded, and the rest of the book opens
  const held = (id: string) => unreadable.has(path.join(d.root, book, 'chapters', `${id}.html`));
  const text = (id: string) => (held(id) ? null : diskText(d, chapterPath(book, id)));
  const pages: Pages = new Map(meta.chapterOrder.map((id) => [id, text(id) ?? '']));
  const disk: Pages = new Map([...pages].filter(([id]) => text(id) !== null));
  const sides = openSides(d, book);
  return {
    run, d, book, sides, store: storeOf(run, d, meta, sides), introduced: false, meta, pages, disk,
    knew: new Map(meta.chapterOrder.map((id) => [id, knows(run.gone.heard, chapterPath(book, id), d.name)])),
    unsaved: new Set(), unloaded: new Set(meta.chapterOrder.filter((id) => text(id) === null)), late: new Set(meta.chapterOrder.filter((id) => !held(id) && text(id) === null)), fresh: new Set(), known: new Set(meta.chapterOrder),
    savedOrder: [...meta.chapterOrder], savedSig: sigOf(meta), taken: took(meta), undo: [], redo: [],
  };
}

export type Windows = Map<string, Win>;
const keyOf = (d: Device, book: string) => `${d.name}/${book}`;

/** app/core.js chapterOnItsWay. */
export const isLate = (w: Win, id: string): boolean => w.unloaded.has(id) && w.late.has(id);

/** The device's window on the book as last opened; null when there is no book to open. */
export function windowOn(run: Run, d: Device, book: string): Win | null {
  return run.windows.get(keyOf(d, book)) ?? reopen(run, d, book);
}
/** The app is closed: its window looks at nothing any more, and the next one opens on the disk as it is. */
export const closeWindow = (run: Run, d: Device, book: string): void => { run.windows.delete(keyOf(d, book)); };
/** The window is opened afresh: the app started again, or the write just made was this window's own. */
export function reopen(run: Run, d: Device, book: string): Win | null {
  const was = run.windows.get(keyOf(d, book));
  const owed = was ? was.meta.chapterOrder.filter((id) => was.unsaved.has(id) && wordsIn(was.pages.get(id) ?? '').some((word) => was.fresh.has(word))) : [];
  if (owed.length) throw new Error(`harness: ${d.name}'s window on ${book} is opened again over words it never saved in ${owed.join()}`);
  const w = openWindow(run, d, book);
  if (w) run.windows.set(keyOf(d, book), w); else run.windows.delete(keyOf(d, book));
  return w;
}

/** app/saving.js noteRemovedChapters. */
function noteRemoved(w: Win): void {
  const here = new Set(w.meta.chapterOrder);
  const list = (w.meta.removedChapters ?? []).filter((c) => !here.has(c));
  for (const c of w.savedOrder) if (!here.has(c) && !list.includes(c)) list.push(c);
  if (list.length) w.meta.removedChapters = list; else delete w.meta.removedChapters;
}

/** The words in the file at `p` that the window has never seen and is about to take out, so a loss can be traced to it. */
function noteUnseen(w: Win, p: string, mine: string, does: string): void {
  const seen = new Set(wordsIn(mine));
  for (const word of wordsIn(diskText(w.d, p) ?? '')) {
    if (!seen.has(word) && !w.run.ledger.removed.has(word)) w.run.unseen.set(word, `a stale window of ${w.d.name} ${does} ${p} with it unseen at step ${w.run.steps.length}`);
  }
}

/**
 * What the app does with a write that may be refused: the disk's no is logged, and the rest of the
 * action goes on without it or stops there, as the caller says. False when it was refused.
 */
export async function attempt(w: Win, what: string, write: () => Promise<unknown>): Promise<boolean> {
  try { await write(); return true; } catch (err) {
    if (!isInjected(err)) throw err;
    detail(w.run, `${what} is refused`);
    return false;
  }
}

/** app/saving.js saveMeta. False when the disk lists a chapter this window has not seen, and the look did not help. Throws when the disk refuses it: the next flush tries again. */
async function putMeta(w: Win, again = false): Promise<boolean> {
  noteRemoved(w);
  for (const c of w.meta.chapterOrder) w.known.add(c);
  const sig = sigOf(w.meta);
  const order = [...w.meta.chapterOrder];
  w.savedOrder = [...new Set([...w.savedOrder, ...order])];
  noteUnseen(w, `${w.book}/book.json`, JSON.stringify(w.meta), 'saved');
  await introduce(w);
  const stamp = await w.store.writeBookMeta(w.book, w.meta as never, [...w.known], w.taken as never);
  if (typeof stamp === 'object' && stamp && 'unseen' in stamp) {
    if (again) return false;
    await look(w);
    return putMeta(w, true);
  }
  w.savedSig = sig;
  w.savedOrder = order;
  return true;
}
export type Saved = 'saved' | 'held back' | 'refused';
export async function saveMeta(w: Win, again = false): Promise<Saved> {
  let out: Saved = 'refused';
  await attempt(w, 'the save of book.json', async () => { out = await putMeta(w, again) ? 'saved' : 'held back'; });
  return out;
}

/** The words of `a`, each instance by itself: the ones `b` holds too, and the ones beyond those. */
function compared(a: string, b: string): { shared: string[]; beyond: string[] } {
  const there = wordsIn(b);
  const [shared, beyond]: string[][] = [[], []];
  for (const word of wordsIn(a)) {
    const at = there.indexOf(word);
    if (at >= 0) there.splice(at, 1);
    (at < 0 ? beyond : shared).push(word);
  }
  return { shared, beyond };
}
/** How often each word stands in a text as the app counts them: any run of letters between spaces and tags. */
function bag(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const word of text.replace(/<[^>]*>/g, ' ').split(/\s+/)) if (word) out.set(word, (out.get(word) ?? 0) + 1);
  return out;
}
const holdsMore = (a: Map<string, number>, b: Map<string, number>): boolean => [...a].some(([word, n]) => n > (b.get(word) ?? 0));
/** The text with each footnote's words beside its marker, which holds them (app/footnotes.js footnoteMark). */
const withNotes = (html: string): string => html.replace(/<span\b[^>]*?\bdata-note="([^"]*)"[^>]*>/g, (_, words: string) => ` ${words.replace(/[<>]/g, ' ')} `);
/** app/saving.js wordsBeyond: whether `a` holds a word more often than `b` does, a footnote's among them. */
export function wordsBeyond(a: string, b: string): boolean {
  const all = (html: string) => bag(withNotes(html).replace(/&nbsp;/g, ' '));
  return holdsMore(all(a), all(b));
}
/** app/saving.js onlyDrops: the disk's copy has nothing new, and lacks words of the page. It does not look at footnotes. */
export const onlyDrops = (page: string, disk: string): boolean => !holdsMore(bag(disk), bag(page)) && holdsMore(bag(page), bag(disk));

export const newChapterId = (w: Win): string => { w.run.chapters += 1; return `c${w.d.name}${w.run.chapters}`; };

/** app/undo.js undoAfresh: the other device's words are in, and nothing done here before them is taken back over them. */
export function afresh(w: Win): void {
  w.undo = [];
  w.redo = [];
}

/** The disk's text of `id` becomes the chapter after it, on a page of its own that is not saved yet; its id. */
function addTwin(w: Win, id: string, disk: string, mine: string): string {
  afresh(w);
  const twin = newChapterId(w);
  const at = w.meta.chapterOrder.indexOf(id);
  w.meta.chapterOrder.splice(at < 0 ? w.meta.chapterOrder.length : at + 1, 0, twin);
  const both = new Set(wordsIn(mine));
  moveWords(w.run.ledger, wordsIn(disk).filter((x) => !both.has(x)), pathOf(w, twin));
  copyWords(w.run.ledger, compared(disk, mine).shared);
  onPage(w, twin, 'edit');
  for (const x of wordsIn(disk)) w.run.twins.set(x, `${twin} was made of another version of ${pathOf(w, id)} that holds it, at step ${w.run.steps.length}`);
  noteTwin(w, id, twin, { disk, mine });
  w.pages.set(twin, disk);
  w.unsaved.add(twin);
  w.run.events.windowTwins += 1;
  detail(w.run, `the other version of ${id} becomes ${twin}`);
  return twin;
}
const othersThan = ({ run, d }: Win): Device[] => run.world.all.filter((one) => one !== d);
/** Notes a twin of `id`, when both devices typed in it at once: the other's file has more than the version kept, or gets it before its writer hears of the twin. */
function noteTwin(w: Win, id: string, twin: string, { disk, mine }: { disk: string; mine: string }): void {
  const { run, d } = w;
  const others = othersThan(w);
  const [p, theirs] = [pathOf(w, id), new Set(wordsIn(disk))];
  // typed here in this chapter: a word that came by a merge or an undo is no writing in it
  const typed = wordsIn(mine).some((x) => x.startsWith(`w${d.name}`) && !theirs.has(x) && !run.ledger.moved.has(x) && run.ledger.written.get(x) === p);
  if (!typed || !others.some(({ name }) => run.gone.writers.get(p)?.has(name))) return;
  const wroteOn = others.some((other) => wordsIn(diskText(other, p) ?? '').some((x) => x.startsWith(`w${other.name}`) && !theirs.has(x)));
  const shows = ({ order, text }: Copy) => order.includes(twin) || text(twin) !== null;
  acted(run.limits, { name: 'Twin-Chapter-Doubles-What-Is-Written-On', p, page: disk, step: run.steps.length, by: d.name, writes: run.gone.writes, others: others.map(({ name }) => name), shows, covers: [] }, wroteOn);
}
const knowsNow = (w: Win, id: string): Knew => knows(w.run.gone.heard, pathOf(w, id), w.d.name);
/** The window changes a chapter on its page, and what it saves of that may not land. */
const onPage = (w: Win, id: string, what: Wrote): void => wrote(w.run.gone, pathOf(w, id), w.d.name, what, true);
/** app/saving.js worthKeeping. */
const worthKeeping = (w: Win, id: string, disk: string, mine: string) => wordsBeyond(disk, mine) && ![...w.pages].some(([c, text]) => c !== id && text === disk);

/** The disk has a page this window has not shown, and words were typed here meanwhile: counted when it has footnotes the page misses. */
function countNotes(w: Win, disk: string, mine: string): void {
  const how = wordsBeyond(mine, disk) ? missesNotes(mine, disk) : null;
  if (how) w.run.events[how === 'new' ? 'footnotesMet' : 'footnotesMetWordedAnew'] += 1;
}

/** app/saving.js persistChapter: a file the window has not seen as it is now becomes a chapter of its own first (keepOtherDeviceVersion). Throws when the disk refuses it. */
async function putPage(w: Win, id: string, html: string): Promise<void> {
  if (w.unloaded.has(id)) throw new Error(`harness: a save of ${id}, which is not loaded here`);
  w.pages.set(id, html);
  // until it has landed the page counts as unsaved, and the next flush tries again
  w.unsaved.add(id);
  let out = await w.store.writeChapter(w.book, id, html, w.disk.get(id));
  for (let tries = 0; typeof out === 'object' && tries < 3; tries += 1) {
    const { conflict } = out;
    w.disk.set(id, conflict);
    countNotes(w, conflict, html);
    if (worthKeeping(w, id, conflict, html)) {
      await putPage(w, addTwin(w, id, conflict, html), conflict);
      await putMeta(w);
    }
    w.knew.set(id, knowsNow(w, id));
    out = await w.store.writeChapter(w.book, id, html, conflict);
  }
  w.disk.set(id, html);
  w.unsaved.delete(id);
  // the other device could not have heard of words typed before this
  if (wordsIn(html).some((x) => w.fresh.has(x))) edits(w, id);
  landed(w.run.gone.heard, pathOf(w, id), w.d.name);
  for (const word of wordsIn(html)) w.fresh.delete(word);
}
/** False when the disk refused it. */
export async function persist(w: Win, id: string, html: string): Promise<boolean> {
  if (await attempt(w, `the save of ${id}`, () => putPage(w, id, html))) return true;
  // persistChapter books it as what the disk was last known to hold: a chapter put back whole is that text, so no flush tries it again
  if (w.disk.get(id) === html) w.unsaved.delete(id);
  return false;
}

/** app/core.js loadChapter: null when there is no file yet; one that cannot be read is not loaded, and null too. */
async function readChapter(w: Win, id: string): Promise<string | null> {
  try {
    const html = await w.store.readChapter(w.book, id);
    w.unloaded.delete(id); w.late.delete(id);
    return html;
  } catch (err) {
    if (!(err instanceof StoreError)) throw err;
    if (err.code === 'not_here') { w.late.add(id); return null; }
    if (err.code === 'not_found') { if (w.late.delete(id) && w.unloaded.delete(id)) return ''; return null; }
    if (!isInjected(err)) throw err;
    return null;
  }
}
/** A chapter new to this window. */
async function readNew(w: Win, id: string): Promise<string> {
  const html = await readChapter(w, id);
  if (html === null && (w.late.has(id) || unreadable.has(path.join(w.d.root, ...pathOf(w, id).split('/'))))) { w.unloaded.add(id); w.run.events.windowUnloaded += 1; }
  return html ?? '';
}

/** The chapters of `other` that stay though the list taken does not name them, each put after the one it followed. */
function keepIn(order: string[], other: string[], stays: (id: string) => boolean): void {
  other.forEach((id, i) => {
    if (order.includes(id) || !stays(id)) return;
    const before = other.slice(0, i).reverse().find((c) => order.includes(c));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id);
  });
}

/** The page is what the disk holds now. */
function takeIn(w: Win, id: string, html: string): void {
  w.pages.set(id, html);
  w.disk.set(id, html);
  // one let go before its save, and back since, owes nothing any more (app/vim.js deleteChapterQuiet)
  w.unsaved.delete(id);
  for (const word of wordsIn(html)) w.fresh.delete(word);
  w.knew.set(id, knowsNow(w, id));
}

const hasWords = (html: string | undefined) => wordsIn(html ?? '').length > 0;

/** app/saving.js lookAtDisk: the list on disk is another device's, and chapters come and go by it. */
function restructure(w: Win, theirs: Book, incoming: Pages, onDisk: Set<string>): void {
  const mine = sigOf(w.meta) !== w.savedSig;
  const [theirRemoved, myRemoved] = [new Set(theirs.removedChapters ?? []), new Set(w.meta.removedChapters ?? [])];
  const order = mine ? [...w.meta.chapterOrder] : theirs.chapterOrder.filter((c) => !(myRemoved.has(c) && !w.pages.has(c) && !hasWords(incoming.get(c))));
  if (mine) keepIn(order, theirs.chapterOrder, (id) => (hasWords(incoming.get(id)) || w.unloaded.has(id)) && !(w.savedOrder.includes(id) && myRemoved.has(id)));
  // a page with words not saved yet stays whatever they did
  else keepIn(order, w.meta.chapterOrder, (id) => w.unsaved.has(id) || ((hasWords(w.pages.get(id)) || w.unloaded.has(id)) && !theirRemoved.has(id) && onDisk.has(id)));
  if (mine && order.length === w.meta.chapterOrder.length) return;
  for (const [id, html] of incoming) {
    if (!order.includes(id)) continue;
    takeIn(w, id, html);
    // of a file not read nothing is known, and no save may say so
    if (w.unloaded.has(id)) w.disk.delete(id);
  }
  const removed = (mine ? [...new Set([...myRemoved, ...theirRemoved])] : theirs.removedChapters ?? []).filter((c) => !order.includes(c));
  if (!mine) { w.savedSig = sigOf(theirs); w.savedOrder = [...theirs.chapterOrder]; w.taken = took(theirs); }
  w.meta = { ...(mine ? w.meta : theirs), chapterOrder: order };
  if (removed.length) w.meta.removedChapters = removed; else delete w.meta.removedChapters;
  afresh(w);
}

/** A page changed here and not saved, whose file holds something new (app/saving.js lookAtDisk): an older copy is written over, and any other becomes a chapter of its own. */
async function meetUnsaved(w: Win, id: string, disk: string): Promise<void> {
  const page = w.pages.get(id)!;
  countNotes(w, disk, page);
  const twin = worthKeeping(w, id, disk, page) ? addTwin(w, id, disk, page) : null;
  w.disk.set(id, disk);
  w.knew.set(id, knowsNow(w, id));
  if (twin) await persist(w, twin, disk);
  await persist(w, id, page);
}

/** A blank page whose file went and is coming back with the other device's words is no longer all there is: it is closed until they are here (app/saving.js lookAtDisk). */
function shutsLate(w: Win, id: string): void {
  if (w.unloaded.has(id) || !w.late.has(id) || w.unsaved.has(id) || hasWords(w.pages.get(id))) return;
  w.unloaded.add(id);
  afresh(w);
  w.run.events.windowUnloaded += 1;
}

/** One page of the look (app/saving.js lookAtDisk): one not changed since its last save is what the disk holds. Returns a page that loses words by that. */
async function takeInPage(w: Win, id: string): Promise<string | null> {
  const wasUnloaded = w.unloaded.has(id);
  const disk = await readChapter(w, id);
  const page = w.pages.get(id) ?? '';
  if (disk === null) { shutsLate(w, id); return null; }
  const before = w.disk.get(id) ?? '';
  const unsaved = !wasUnloaded && w.unsaved.has(id);
  if (!wasUnloaded && (disk === before || disk === '')) {
    if (!unsaved) takeIn(w, id, disk || page);
    return null;
  }
  if (unsaved) { await meetUnsaved(w, id, disk); return null; }
  afresh(w);
  takeIn(w, id, disk);
  // it may be an older copy coming back
  return onlyDrops(page, disk) ? page : null;
}

/** All of them, and the pages that lose words go to Darlings. */
async function takeInPages(w: Win): Promise<void> {
  const replaced: string[] = [];
  for (const id of [...w.meta.chapterOrder]) {
    const lost = await takeInPage(w, id);
    if (lost !== null) replaced.push(lost);
  }
  if (replaced.length) { toDarlings(w, replaced); await writeSide(w, 'darlings'); }
}

/** The window looks at the disk: app/saving.js refreshFromDisk. What it made of the book's list is saved a moment later. */
export async function look(w: Win): Promise<void> {
  await takeInDisk(w);
  if (sigOf(w.meta) !== w.savedSig) await saveMeta(w, true);
}
/** The look itself (app/saving.js lookAtDisk), with book.json not written. */
async function takeInDisk(w: Win): Promise<void> {
  await introduce(w);
  const read = await w.store.readBookMeta(w.book) as Book | null;
  if (!read || !Array.isArray(read.chapterOrder)) return;
  const incoming: Pages = new Map();
  for (const id of read.chapterOrder) if (!w.pages.has(id)) incoming.set(id, await readNew(w, id));
  const lists = await readSides(w);
  noteRemoved(w);
  if (sigOf(read) !== w.savedSig) restructure(w, read, incoming, new Set(Object.keys(await w.store.chapterStamps(w.book))));
  for (const id of read.chapterOrder) w.known.add(id);
  await takeInSides(w, lists);
  await takeInPages(w);
}

/** app/undo.js snapshotStructure. */
function snapshot(w: Win, label: Snap['label']): Snap {
  seal(w);
  const snap = capture(w, label);
  w.undo.push(snap);
  w.redo = [];
  return snap;
}
/** app/undo.js captureStructure. */
const capture = (w: Win, label: Snap['label']): Snap => ({ label, order: [...w.meta.chapterOrder], pages: new Map(w.pages), lists: listsOf(w), after: null, act: null });
/** app/undo.js sealUndo: what stands now is the last action's own doing. */
function seal(w: Win, top = w.undo.at(-1)): void {
  if (top) top.after ??= { pages: new Map(w.pages), lists: listsOf(w) };
}
/** The writer types, anywhere: the last action is sealed, and nothing can be put back over this (app/undo.js, on input). */
export function input(w: Win): void {
  seal(w);
  w.redo = [];
}

/** The book as the device's disk has it, and as a window has it, which may not have looked since. */
export const copyOn = (d: Device, book: string): Copy => ({ order: parseBook(diskText(d, `${book}/book.json`))?.chapterOrder ?? [], text: (id) => diskText(d, chapterPath(book, id)) });
const copyIn = (w: Win): Copy => ({ order: w.meta.chapterOrder, text: (id) => w.pages.get(id) ?? null });

/** The window writes in a chapter, which a split or a merge on the other device may have changed unseen. */
function edits(w: Win, id: string): void {
  writtenIn(w.run.limits, pathOf(w, id), { who: w.d.name, copy: copyIn(w), knew: w.knew.get(id) ?? knowsNow(w, id), inWindow: true });
  onPage(w, id, 'edit');
}

/** Notes a split or a merge of `id`: with writing of the other device's in the chapter that the page lacks, now or by the time its writer hears of it, what it doubles is a known limit. */
function noteAct(w: Win, id: string, { name, shows, went, made }: Pick<Act, 'name' | 'shows' | 'went' | 'made'>): Act {
  const { run, d } = w;
  const others = othersThan(w);
  const [p, page] = [pathOf(w, id), w.pages.get(id)!];
  const held = { p, knew: w.knew.get(id) ?? knowsNow(w, id) };
  const changed = others.some((other) => changedByOther(run.gone, held, other.name));
  if (name === 'Merge-Of-A-Changed-Chapter-Doubles' && mergedByOther(run.limits, held, d.name)) bothActed(run.limits, page);
  clashesOver(run.limits, name, { p, knew: knowsIfAsked(run.gone.heard, p, d.name) }, { who: d.name, page });
  // the save that follows keeps a file the window has not read as a chapter of its own, unseen words and all
  const twin = changed && diskText(d, p) !== w.disk.get(id) ? diskText(d, p) ?? '' : '';
  return acted(run.limits, { name, p, page: page + twin, step: run.steps.length, by: d.name, writes: run.gone.writes, others: others.map((other) => other.name), shows, went, made, covers: [] }, changed);
}

export const pageOf = (w: Win, id: string): string => w.pages.get(id) ?? '';

/** Types in a chapter, and the pause after which it is saved has not come yet. */
export function typeAhead(w: Win, id: string, typed: string): void {
  input(w);
  const html = withNote(w.run, pathOf(w, id), pageOf(w, id), typed);
  const { ledger } = w.run;
  for (const word of wordsIn(html)) if (!ledger.written.has(word)) w.fresh.add(word);
  note(ledger, pathOf(w, id), pageOf(w, id), html, w.d.name);
  edits(w, id);
  w.pages.set(id, html);
  // a chapter the book has let go is never saved (app/saving.js scheduleChapterSave)
  if (w.meta.chapterOrder.includes(id)) w.unsaved.add(id);
}
/** Types in a chapter: the page changes, and is saved after a pause. */
export async function typeIn(w: Win, id: string, typed: string): Promise<void> {
  input(w);
  const html = withNote(w.run, pathOf(w, id), pageOf(w, id), typed);
  for (const word of wordsIn(html)) if (!w.run.ledger.written.has(word)) w.fresh.add(word);
  note(w.run.ledger, pathOf(w, id), w.pages.get(id)!, html, w.d.name);
  // its device may have pulled the split, and the page typed in is still the whole one
  edits(w, id);
  await persist(w, id, html);
}

/** The pages not on the disk yet are saved, by the pause in typing or the flush every 20 seconds (app/saving.js scheduleChapterSave and flushAllSaves). */
export async function flushPages(w: Win): Promise<void> {
  for (const id of [...w.meta.chapterOrder]) if (w.unsaved.has(id) && !w.unloaded.has(id)) await persist(w, id, w.pages.get(id)!);
}

/** A footnote's mark is deleted, so its words go to Darlings (app/footnotes.js footnoteToDarlings), and the page is saved without it. False when the disk refused Darlings. */
export async function footnoteOut(w: Win, id: string, [stays, goes]: [string, string]): Promise<boolean> {
  input(w);
  toDarlings(w, [goes]);
  moveWords(w.run.ledger, wordsIn(goes), sidePath(w.book, 'darlings'));
  const saved = await writeSide(w, 'darlings');
  onPage(w, id, 'edit');
  await persist(w, id, stays);
  return saved;
}

/** The writer adds a sticky note to a chapter (app/footnotes.js insertPlaceholder). False when the disk refused it. */
export async function stick(w: Win, id: string, text: string): Promise<boolean> {
  input(w);
  for (const word of wordsIn(text)) w.fresh.add(word);
  w.run.chapters += 1;
  return setStickies(w, [...w.sides.stickies.now, { id: `s-${w.run.chapters}`, chapterId: id, text }]);
}

/** A new chapter, blank, at `at` (app/vim.js createChapterAt): its page, then the list. No undo takes it back by itself. */
export async function addBlank(w: Win, at: number): Promise<string> {
  const made = newChapterId(w);
  w.meta.chapterOrder.splice(at, 0, made);
  edits(w, made);
  await persist(w, made, BLANK);
  await saveMeta(w);
  return made;
}
/** The chapter goes to `at` in the list without it (app/cards.js moveChapterCard). */
export async function moveTo(w: Win, id: string, at: number): Promise<void> {
  snapshot(w, 'move');
  const order = w.meta.chapterOrder.filter((c) => c !== id);
  order.splice(at, 0, id);
  w.meta.chapterOrder = order;
  await saveMeta(w);
}
/** The book gets another title, which is saved a moment later (app/saving.js scheduleMetaSave). */
export async function retitle(w: Win, title: string): Promise<void> {
  w.meta.title = title;
  await saveMeta(w);
}

/**
 * app/typing.js splitChapterAt, with app/vim.js createChapterAt: the new chapter goes
 * down blank, then the list, then its words, and the old page, shortened, after a pause.
 */
export async function split(w: Win, id: string, [stays, goes]: [string, string]): Promise<string> {
  const made = newChapterId(w);
  const act = noteAct(w, id, {
    name: 'Split-Of-A-Changed-Chapter-Doubles', went: wordsIn(goes), made,
    shows: ({ order, text }) => order.includes(made) || text(made) !== null || !wordsIn(text(id) ?? '').some((x) => wordsIn(goes).includes(x)),
  });
  snapshot(w, 'split').act = act;
  w.meta.chapterOrder.splice(w.meta.chapterOrder.indexOf(id) + 1, 0, made);
  moveWords(w.run.ledger, wordsIn(goes), pathOf(w, made));
  for (const c of [id, made]) edits(w, c);
  await persist(w, made, BLANK);
  for (const [c, html] of [[id, stays], [made, goes]]) { w.pages.set(c, html); w.unsaved.add(c); }
  await saveMeta(w);
  await persist(w, made, goes);
  await persist(w, id, stays);
  return made;
}

/**
 * app/saving.js deleteChapterFile: the store hears what the window knows the file to hold. The app
 * names savedHTML as well, which differs from diskKnown only while a save is on its way; here
 * each save has landed before the next thing is done, so the two are always one text.
 */
async function deleteFile(w: Win, id: string): Promise<void> {
  // back in the book by now
  if (w.meta.chapterOrder.includes(id)) return;
  await w.store.deleteChapter(w.book, id, w.disk.has(id) ? [w.disk.get(id)!] : []);
  // so that a refused save of the chapter put back counts as unsaved
  w.disk.set(id, '');
}

/** What leaves the window with a chapter. */
function dropChapter(w: Win, id: string): void {
  noteUnseen(w, pathOf(w, id), w.pages.get(id)!, 'deleted');
  w.meta.chapterOrder = w.meta.chapterOrder.filter((c) => c !== id);
  w.pages.delete(id);
  onPage(w, id, 'delete');
}

/** app/typing.js chapterStartBackspace: the chapter above with both texts, then the list, then this chapter's file goes. */
export async function mergeUp(w: Win, id: string): Promise<void> {
  const above = w.meta.chapterOrder[w.meta.chapterOrder.indexOf(id) - 1];
  const goes = w.pages.get(id)!;
  const came = wordsIn(goes).filter((x) => !wordsIn(w.pages.get(above)!).includes(x));
  const act = noteAct(w, id, {
    name: 'Merge-Of-A-Changed-Chapter-Doubles', went: wordsIn(goes),
    shows: ({ order, text }) => !order.includes(id) || wordsIn(text(above) ?? '').some((x) => came.includes(x)),
  });
  snapshot(w, 'merge').act = act;
  moveWords(w.run.ledger, wordsIn(goes), pathOf(w, above));
  edits(w, above);
  const joined = `${w.pages.get(above)}${goes}`;
  await repoint(w, id, above);
  dropChapter(w, id);
  // its words are in the chapter above, so nobody puts it back as a deleted one
  w.run.removed.delete(pathOf(w, id));
  // a save the disk refuses ends it there, and the chapter's file stays until nobody (chapterStartBackspace)
  if (!await persist(w, above, joined) || await saveMeta(w) === 'refused') { leftBehind(w, id, 'merge'); return; }
  // listed again by the look of a save held back, it is doubled by that, whoever wrote in it
  if (w.meta.chapterOrder.includes(id)) bar(w.run.limits, act);
  await letFileGo(w, id, 'merge');
}

/** What takes a chapter out of the book. */
type Taking = Exclude<Wrote, 'edit'>;
/** The chapter is out of the window's book, and its file stays: the list names it as taken out once it is saved. */
function leftBehind(w: Win, id: string, by: Taking): void {
  wrote(w.run.gone, pathOf(w, id), w.d.name, by);
  w.run.gone.left.add(pathOf(w, id));
  stopped(w.run.limits, pathOf(w, id), w.d.name);
}
async function letFileGo(w: Win, id: string, by: Taking): Promise<void> {
  const { run, d } = w;
  const p = pathOf(w, id);
  const aside = [...run.sent.values()].some((one) => one.p === p && one.by === d.name);
  const went = lettingGo(run.limits, run.gone, p, d, { copy: copyOn(d, w.book), aside });
  if (!await attempt(w, `the delete of ${id}`, () => deleteFile(w, id))) { leftBehind(w, id, by); return; }
  landed(run.gone.heard, p, d.name);
  if (by === 'delete') went();
}

/** app/vim.js deleteChapterQuiet: the list lets go of the chapter before its file goes. */
async function takeOut(w: Win, id: string): Promise<void> {
  dropChapter(w, id);
  await setStickies(w, w.sides.stickies.now.filter((s) => s.chapterId !== id));
  if (await saveMeta(w) === 'refused') { leftBehind(w, id, 'delete'); return; }
  await letFileGo(w, id, 'delete');
}
/** The chapter goes and its words with it. */
export async function deleteChapter(w: Win, id: string): Promise<void> {
  snapshot(w, 'delete');
  const text = w.pages.get(id)!;
  note(w.run.ledger, pathOf(w, id), text, null, w.d.name);
  w.run.removed.set(pathOf(w, id), text);
  await takeOut(w, id);
}
/** app/editor.js deleteChapterToDarlings: the words go to Darlings first. A Darlings the disk refuses stops it there, with the chapter still in the book; false then. */
export async function deleteToDarlings(w: Win, id: string): Promise<boolean> {
  snapshot(w, 'delete');
  const text = w.pages.get(id)!;
  if (wordsIn(text).length) {
    const entry = asDarling(w, text);
    setAside(w, entry, w.sides.darlings.now);
    w.sides.darlings.now.push(entry);
    if (!await writeSide(w, 'darlings')) { copyWords(w.run.ledger, wordsIn(text)); return false; }
    sentAlone(w, id, wordsIn(text));
  }
  w.run.removed.delete(pathOf(w, id));
  await takeOut(w, id);
  return true;
}

/** An entry of Darlings goes from the list by the writer's hand, or comes `back` to it. */
function accountForEntry(w: Win, entry: Entry, back: boolean): void {
  const words = wordsIn(JSON.stringify(entry));
  if (!words.length) return;
  const onPages = new Set([...w.pages.values()].flatMap(wordsIn));
  if (!back) for (const x of words) if (onPages.has(x)) w.run.besidePage.add(x);
  note(w.run.ledger, sidePath(w.book, 'darlings'), back ? null : words.join(' '), back ? words.join(' ') : null, w.d.name, back);
}
/** The writer deletes an entry of Darlings forever (app/cards.js renderDarlings). False when the disk refused it: the next flush tries again. */
export async function throwAway(w: Win, key: string): Promise<boolean> {
  snapshot(w, 'throw');
  const side = w.sides.darlings;
  for (const e of side.now.filter((one) => keyOfEntry(one) === key)) accountForEntry(w, e, false);
  side.now = side.now.filter((e) => keyOfEntry(e) !== key);
  w.run.events.darlingsThrownAway += 1;
  return writeSide(w, 'darlings');
}
/** An undo puts back in Darlings what was thrown away; a redo throws it away again. */
function accountForThrow(w: Win, { label }: Snap, back: Entry[], taken: Set<string>): void {
  if (label !== 'throw') return;
  for (const e of back) accountForEntry(w, e, true);
  for (const e of w.sides.darlings.now) if (taken.has(keyOfEntry(e))) accountForEntry(w, e, false);
}

/** The pages an undo puts back, and the ones whose later writing goes to Darlings (app/undo.js planTakeBack). */
function putBack(w: Win, snap: Snap): { pages: Pages; displaced: string[] } {
  const pages = new Map(snap.pages);
  const displaced: string[] = [];
  for (const [id, now] of w.pages) {
    const was = snap.after!.pages.get(id);
    if (now === was) continue;
    if (snap.pages.has(id) && snap.pages.get(id) === was) pages.set(id, now);
    else if (wordsBeyond(now, pages.get(id) ?? '')) displaced.push(now);
  }
  return { pages, displaced };
}

/** Where each word of the book is owed once the undo is done. `sent`: the words the action only sent to Darlings, which come back from there. */
function accountForUndo(w: Win, { order, by }: { order: string[]; by: Taking }, pages: Pages, displaced: string[], sent: Set<string>): void {
  const { ledger, removed } = w.run;
  const had = new Set([...w.pages.values()].flatMap(wordsIn));
  for (const id of order) {
    const [p, text] = [pathOf(w, id), pages.get(id) ?? ''];
    // what the action took out is written again; one it only sent to Darlings was never taken out by it, so the other device's delete of the same chapter stands
    const back = wordsIn(text).filter((x) => !had.has(x) && !(sent.has(x) && ledger.removedFrom.get(x)?.has(p)));
    if (back.length) note(ledger, p, null, back.join(' '), w.d.name, true);
    moveWords(ledger, wordsIn(text), p);
    if (!w.pages.has(id)) { onPage(w, id, 'edit'); removed.delete(p); }
  }
  const stand = new Set(order.flatMap((id) => wordsIn(pages.get(id) ?? '')));
  const aside = new Set(displaced.flatMap(wordsIn));
  for (const word of had) if (!stand.has(word) && !aside.has(word)) w.run.unseen.set(word, `an undo in ${w.d.name}'s window took it off the page at step ${w.run.steps.length}`);
  moveWords(ledger, displaced.flatMap(wordsIn).filter((x) => !stand.has(x)), `${w.book}/darlings.json`);
  for (const id of w.meta.chapterOrder) if (!order.includes(id)) onPage(w, id, by);
}

/** A chapter is out of the book, and these words of it are in Darlings instead. */
function sentAlone(w: Win, id: string, words: string[]): void {
  moveWords(w.run.ledger, words, sidePath(w.book, 'darlings'));
  for (const x of words) w.run.sent.set(x, { p: pathOf(w, id), by: w.d.name });
}
/** A redo takes chapters out again: their words are in Darlings by it, or go as they went before. A word written in one since is not the action's to take. */
function accountForRedo(w: Win, before: { order: string[]; pages: Pages }, { put, lists }: Snap): void {
  const { ledger } = w.run;
  const { chapters, notes } = put!;
  // by what it should put back in Darlings, and not by what is there: one it drops is lost by it
  const [stands, aside] = [new Set([...w.pages.values()].flatMap(wordsIn)), new Set(wordsIn(JSON.stringify(lists.darlings)))];
  const stuck = new Set(wordsIn(JSON.stringify(w.sides.stickies.now)));
  const off = notes.filter((x) => !stuck.has(x));
  if (off.length) note(ledger, sidePath(w.book, 'stickies'), off.join(' '), null, w.d.name);
  for (const id of chapters.filter((c) => before.order.includes(c) && !w.meta.chapterOrder.includes(c))) {
    const gone = wordsIn(before.pages.get(id) ?? '').filter((x) => !stands.has(x));
    sentAlone(w, id, gone.filter((x) => aside.has(x)));
    const away = gone.filter((x) => !aside.has(x));
    if (away.length) note(ledger, pathOf(w, id), away.join(' '), null, w.d.name);
  }
}

/** How a chapter goes that an undo or a redo leaves out: a merge and a delete done again take one out as they did before. */
const takenBy = ({ label }: Snap, again: boolean): Taking => (again && (label === 'merge' || label === 'delete') ? label : 'undone split');

/** What the limits hear of an action taken back, or done again. */
function noteTurn(w: Win, snap: Snap, forward: Snap, again: boolean): void {
  if (again && snap.turned) takenBack(w.run.limits, snap.turned);
  if (again) { if (snap.act) forward.act = noteAct(w, chapterIn(snap.act.p)!.id, snap.act); return; }
  forward.act = snap.act;
  if (snap.act) takenBack(w.run.limits, snap.act);
  if (snap.label !== 'split') return;
  for (const id of w.meta.chapterOrder.filter((c) => !snap.order.includes(c))) {
    // its words are whole again in the chapter above, as after a merge
    forward.turned = noteAct(w, id, { name: 'Undone-Split-Of-A-Changed-Chapter-Doubles', shows: ({ order }) => !order.includes(id) });
  }
}

/** app/undo.js putInDarlings: false, with the entries out again, when the disk refuses them. */
async function putInDarlings(w: Win, entries: Entry[]): Promise<boolean> {
  const side = w.sides.darlings;
  const waiting = side.pending;
  side.now.unshift(...entries);
  if (await writeSide(w, 'darlings')) return true;
  side.now = side.now.filter((e) => !entries.includes(e));
  side.pending = waiting;
  return false;
}
/** The same, for entries `made` now and ones that come `back`: only once the disk has them do they count as put there. */
async function setsAside(w: Win, made: Entry[], back: Entry[] = []): Promise<boolean> {
  const was = [...w.sides.darlings.now];
  if (!await putInDarlings(w, [...made, ...back])) return false;
  for (const e of made) setAside(w, e, was);
  // one put back may stand beside a newer one that holds its words too
  for (const e of back) setAside(w, e, w.sides.darlings.now.filter((one) => one !== e));
  putBackIn(w.run.thrown, sidePath(w.book, 'darlings'), w.d.name, back.map(keyOfEntry));
  return true;
}
const asDarling = (w: Win, html: string): Entry => ({ id: `d-${w.run.chapters += 1}`, html });

/** The chapters an undo changes are saved; false when the disk refused one. */
async function savePages(w: Win, forward: Snap): Promise<boolean> {
  let landed = true;
  for (const id of w.meta.chapterOrder) {
    // one it leaves as it was is not written, unless a save of it is owed
    if (w.unloaded.has(id) || (forward.order.includes(id) && forward.pages.get(id) === w.pages.get(id) && !w.unsaved.has(id))) continue;
    landed = await persist(w, id, w.pages.get(id) || BLANK) && landed;
  }
  return landed;
}

/** The file of a chapter an undo takes out of the book goes; what another device has put in it since the look goes to Darlings first, and the file stays when they are refused. */
async function takeFileAway(w: Win, id: string, by: Taking, { mine, known }: { mine?: string; known?: string }): Promise<void> {
  const disk = await readChapter(w, id);
  // one that cannot be read, or that is on its way again, stays
  if (w.late.delete(id) || unreadable.has(path.join(w.d.root, ...pathOf(w, id).split('/')))) { w.unloaded.delete(id); leftBehind(w, id, by); return; }
  if (disk !== null && disk !== known && disk !== mine && wordsBeyond(disk, mine ?? '')) {
    const stand = new Set([...w.pages.values()].flatMap(wordsIn));
    if (!await setsAside(w, [asDarling(w, disk)])) { leftBehind(w, id, by); return; }
    moveWords(w.run.ledger, wordsIn(disk).filter((x) => !stand.has(x)), sidePath(w.book, 'darlings'));
    w.disk.set(id, disk);
    w.run.events.undoesOverLateWords += 1;
  }
  noteUnseen(w, pathOf(w, id), `${mine ?? ''}${disk ?? ''}`, 'deleted');
  await letFileGo(w, id, by);
}

/**
 * The saves of an undo, once it is on the page (app/undo.js takeBack, "The saves"): the chapters it
 * changes; then Darlings let go of `taken`; then the list; then the files of the chapters it takes
 * out. A refusal leaves what comes after it as it is.
 */
async function writeBack(w: Win, forward: Snap, { gone, by }: { gone: string[]; by: Taking }, known: Pages, taken: Set<string>): Promise<void> {
  const landed = await savePages(w, forward);
  await writeSide(w, 'stickies');
  if (landed && taken.size) {
    w.sides.darlings.now = w.sides.darlings.now.filter((e) => !taken.has(keyOfEntry(e)));
    await writeSide(w, 'darlings');
  }
  if (!landed || await saveMeta(w) === 'refused') { for (const id of gone) leftBehind(w, id, by); return; }
  for (const id of gone) await takeFileAway(w, id, by, { mine: forward.pages.get(id), known: known.get(id) });
}

const topOf = (w: Win, again: boolean) => (again ? w.redo : w.undo).at(-1);
/** app/saving.js lookBeforeUndo: what the other device wrote comes in, and then there is nothing to undo. False when that is so. */
async function looksFirst(w: Win, again: boolean): Promise<boolean> {
  const snap = topOf(w, again);
  await takeInDisk(w);
  if (topOf(w, again) === snap) return true;
  detail(w.run, 'nothing, for the other device\'s words came in');
  w.run.events[again ? 'redoesGivenUp' : 'undoesGivenUp'] += 1;
  // the save of book.json that the look put off: an undo that goes ahead has saved it by then
  if (sigOf(w.meta) !== w.savedSig) await saveMeta(w, true);
  return false;
}
/** What was written since the action, and what the action took out of Darlings, go there before anything else is done. The entries made; null when the disk refused them. */
async function fillDarlings(w: Win, displaced: string[], back: Entry[]): Promise<Entry[] | null> {
  const made = displaced.map((html) => asDarling(w, html));
  if (!back.length && !made.length) return made;
  if (!await setsAside(w, made, back)) {
    detail(w.run, 'nothing, for Darlings are refused');
    w.run.events.undoesDarlingsRefused += 1;
    return null;
  }
  return made;
}

/** app/undo.js takeBack. `again`: a redo, which puts back what an undo left. Null when it gave up: the other device's words came in, or the disk refused Darlings. */
async function turnBack(w: Win, again: boolean): Promise<Snap['label'] | null> {
  const snap = topOf(w, again);
  if (!snap || !await looksFirst(w, again)) return null;
  seal(w, snap);
  const { pages, displaced } = putBack(w, snap);
  const next = mergeSidecar(snap.after!.lists.darlings, snap.lists.darlings, w.sides.darlings.now, true);
  const here = new Set(w.sides.darlings.now.map(keyOfEntry));
  const back = next.filter((e) => !here.has(keyOfEntry(e)));
  const asideEntries = await fillDarlings(w, displaced, back);
  if (!asideEntries) return null;
  (again ? w.redo : w.undo).pop();
  const forward = capture(w, snap.label);
  const broughtBack = new Set(back.map(keyOfEntry));
  forward.lists.darlings = forward.lists.darlings.filter((e) => !broughtBack.has(keyOfEntry(e)));
  const staying = new Set([...next, ...asideEntries].map(keyOfEntry));
  const taken = new Set(w.sides.darlings.now.map(keyOfEntry).filter((k) => !staying.has(k)));
  const before = { order: [...w.meta.chapterOrder], pages: new Map(w.pages) };
  noteTurn(w, snap, forward, again);
  const by = takenBy(snap, again);
  accountForUndo(w, { order: snap.order, by }, pages, displaced, new Set(wordsIn(JSON.stringify(w.sides.darlings.now.filter((e) => taken.has(keyOfEntry(e)))))));
  accountForThrow(w, snap, back, taken);
  forward.put = { chapters: snap.order, notes: undoNotes(w, snap.after!.lists, snap.lists, taken) };
  // one put back has its words from the step, whatever the look made of its file
  for (const id of snap.order) if (!before.order.includes(id)) w.unloaded.delete(id);
  w.meta.chapterOrder = [...snap.order];
  w.pages = new Map([...pages].filter(([id]) => snap.order.includes(id)));
  if (again) accountForRedo(w, before, snap);
  // with no save of theirs left waiting
  const gone = before.order.filter((id) => !snap.order.includes(id) && !w.unloaded.has(id));
  for (const id of gone) w.unsaved.delete(id);
  for (const id of snap.order) if (!w.unloaded.has(id) && w.pages.get(id) !== w.disk.get(id)) w.unsaved.add(id);
  seal(w, forward);
  forward.after!.lists.darlings = copyList(w.sides.darlings.now.filter((e) => !taken.has(keyOfEntry(e))));
  (again ? w.undo : w.redo).push(forward);
  await writeBack(w, forward, { gone, by }, new Map(w.disk), taken);
  w.run.events[again ? 'windowRedoes' : 'windowUndoes'] += 1;
  return snap.label;
}
export const undo = (w: Win): Promise<Snap['label'] | null> => turnBack(w, false);
/** app/undo.js structuralRedo. */
export const redo = (w: Win): Promise<Snap['label'] | null> => turnBack(w, true);

/** The caret moved, so the book is saved with nothing else new (app/saving.js flushAllSaves). */
export async function savePlace(w: Win): Promise<boolean> {
  w.meta.lastPosition = { chapterId: w.meta.chapterOrder[0] ?? null, pIdx: w.run.rng.int(5), off: w.run.rng.int(40) };
  await introduce(w);
  await flushPages(w);
  await flushSides(w);
  return await saveMeta(w) === 'saved';
}

/** The window's own chapters that are on its device's disk too. */
export const chaptersIn = (w: Win): string[] => w.meta.chapterOrder.filter((id) => !w.unloaded.has(id) && fs.existsSync(path.join(w.d.root, ...pathOf(w, id).split('/'))));

/** The window of `who` on the book `p` belongs to is opened again after a write of its own. */
export function wroteItself(run: Run, who: string, p: string): void {
  const book = chapterIn(p)?.book ?? (p.endsWith('/book.json') ? p.split('/')[0] : null);
  const d = run.world.all.find(({ name }) => name === who);
  if (book !== null && d) reopen(run, d, book);
}
