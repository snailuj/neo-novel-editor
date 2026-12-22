// The open window of one device on one book, as the app keeps it: what it read of the book at
// some moment, and saves from that. It goes through the store, as the app's does, in the app's
// order. It hears of the disk only when it looks (app/saving.js refreshFromDisk, :1222), so
// between looks it is stale. A pause in typing is no part of it: the page is always as last saved.
import fs from 'node:fs';
import path from 'node:path';
import { createFsStore } from '../../../src/store/fs-store.ts';
import { createSyncedStore, type SyncedStore } from '../../../src/store/synced-store.ts';
import { StoreError } from '../../../src/store/types.ts';
import { chapterIn, chapterPath, parseBook, readText, type Book } from './books.ts';
import { wrote } from './gone.ts';
import { acted, bar, changedByOther, readNow, takenBack, undoneSplit, writtenIn, type Act, type Copy, type ReadAt } from './limits.ts';
import { copyWords, moveWords, note, wordsIn } from './oracle.ts';
import type { Run } from './run.ts';
import { listsOf, openSides, readSides, repoint, setStickies, sidePath, takeInSides, toDarlings, undoLists, writeSide, flushSides, type Lists, type SideName, type Sides } from './window-sides.ts';
import type { Device } from './world.ts';

type Pages = Map<string, string>;

/** What ⌘Z puts back (app/undo.js captureStructure, :145). `after` is the state the action itself left, until something is typed. */
export interface Snap { label: 'split' | 'merge' | 'delete'; order: string[]; pages: Pages; lists: Lists; after: { pages: Pages; lists: Lists } | null; act: Act | null }

export interface Win {
  run: Run; d: Device; book: string; store: SyncedStore; introduced: boolean;
  /** The book.json it holds, and the pages of the chapters in it. */
  meta: Book; pages: Pages;
  /** What it last knew each chapter's file to hold (app/saving.js diskKnown, :260), which a save tells the store. */
  disk: Pages;
  /** When it last read each page off the disk. */
  readAt: Map<string, ReadAt>;
  /** The chapters whose page is newer than the last save of it: a look at the disk leaves them alone, and their save meets what is there. */
  unsaved: Set<string>;
  /** Every chapter it has ever seen listed, which it tells the store with each save. */
  known: Set<string>;
  /** The list and the rest of the book as it last knew them on disk. */
  savedOrder: string[]; savedSig: string;
  /** The book.json it last took from the disk, which goes with each write of it (app/core.js tookMeta). */
  taken: { key: string; text: string };
  undo: Snap[];
  /** Darlings and the sticky notes. */
  sides: Sides;
}

let takings = 0;
const took = (meta: Book) => ({ key: `taken-${++takings}`, text: JSON.stringify(meta) });

const BLANK = '<p><br></p>';
/** The store's own lines on what a stale window meets; anything else it logs is a problem. */
const STORE_SAYS = new Set(['conflict', 'book.json']);
/** A save reads library.json for its catalog. One that an edit here or on the other device deleted comes back from its spare, as the app means it to; one that is there and unreadable is a problem. */
const isDeletedLibrary = (d: Device, source: string, said: string) =>
  source === 'recovered' && /library\.json was (?:unreadable|lost)/.test(said) && !fs.existsSync(path.join(d.root, 'library.json'));
/** The device's store as the window opened it: what it reads of the book first is the book as it was then, whatever the disk holds by now. */
function storeOf(run: Run, d: Device, opened: Book, sides: Sides): SyncedStore {
  const local = createFsStore({
    root: d.root,
    log: (source, said) => { if (!STORE_SAYS.has(source) && !isDeletedLibrary(d, source, String(said))) run.world.problems.push(`device ${d.name} store logged ${source}: ${String(said)}`); },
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
  return createSyncedStore({ ...local, readBookMeta, readJSON }, d.sync);
}
/** The store hears what the window read when it opened, which happened outside a step. */
export async function introduce(w: Win): Promise<void> {
  if (w.introduced) return;
  w.introduced = true;
  await w.store.readBookMeta(w.book);
  for (const name of Object.keys(w.sides) as SideName[]) await w.store.readJSON(w.book, name, []);
}

const pathOf = (w: Win, id: string) => chapterPath(w.book, id);
const diskText = (d: Device, p: string) => readText(path.join(d.root, ...p.split('/')));

/** app/saving.js metaSig, :425: the book without what every device changes all the time. */
const PASSING = new Set(['lastPosition', 'modified', 'wordCount', 'dailyCounts']);
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (typeof v === 'object' && Object.keys(v!).length === 0);
const sigOf = (meta: Book) => JSON.stringify(Object.keys(meta).sort().filter((k) => !PASSING.has(k) && !isEmpty(meta[k])).map((k) => [k, meta[k]]));

/** Opens the book from the disk as it is (app/editor.js openBook, :8); null when it has no list to read. */
function openWindow(run: Run, d: Device, book: string): Win | null {
  const meta = parseBook(diskText(d, `${book}/book.json`));
  if (!meta) return null;
  const pages: Pages = new Map(meta.chapterOrder.map((id) => [id, diskText(d, chapterPath(book, id)) ?? '']));
  const disk: Pages = new Map([...pages].filter(([id]) => diskText(d, chapterPath(book, id)) !== null));
  const sides = openSides(d, book);
  return { run, d, book, sides, store: storeOf(run, d, meta, sides), introduced: false, meta, pages, disk, readAt: new Map(meta.chapterOrder.map((id) => [id, readNow(run.gone, chapterPath(book, id))])), unsaved: new Set(), known: new Set(meta.chapterOrder), savedOrder: [...meta.chapterOrder], savedSig: sigOf(meta), taken: took(meta), undo: [] };
}

export type Windows = Map<string, Win>;
const keyOf = (d: Device, book: string) => `${d.name}/${book}`;

/** The device's window on the book as last opened; null when there is no book to open. */
export function windowOn(run: Run, d: Device, book: string): Win | null {
  return run.windows.get(keyOf(d, book)) ?? reopen(run, d, book);
}
/** The app is closed: its window looks at nothing any more, and the next one opens on the disk as it is. */
export const closeWindow = (run: Run, d: Device, book: string): void => { run.windows.delete(keyOf(d, book)); };
/** The window is opened afresh: the app started again, or the write just made was this window's own. */
export function reopen(run: Run, d: Device, book: string): Win | null {
  const w = openWindow(run, d, book);
  if (w) run.windows.set(keyOf(d, book), w); else run.windows.delete(keyOf(d, book));
  return w;
}

/** app/saving.js noteRemovedChapters, :445. */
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

/** app/saving.js saveMeta, :453. False when the disk lists a chapter this window has not seen, and the look did not help. */
export async function saveMeta(w: Win, again = false): Promise<boolean> {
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
    return saveMeta(w, true);
  }
  w.savedSig = sig;
  w.savedOrder = order;
  return true;
}

/** Whether `a` holds a word more often than `b` does. */
export function wordsBeyond(a: string, b: string): boolean {
  const there = wordsIn(b);
  return wordsIn(a).some((word) => { const at = there.indexOf(word); if (at >= 0) there.splice(at, 1); return at < 0; });
}

export const newChapterId = (w: Win): string => { w.run.chapters += 1; return `c${w.d.name}${w.run.chapters}`; };

/** app/saving.js keepOtherDeviceVersion, :372: the disk's text becomes the chapter after `id`. */
async function keepTwin(w: Win, id: string, disk: string, mine: string): Promise<void> {
  const twin = newChapterId(w);
  const at = w.meta.chapterOrder.indexOf(id);
  w.meta.chapterOrder.splice(at < 0 ? w.meta.chapterOrder.length : at + 1, 0, twin);
  const both = new Set(wordsIn(mine));
  moveWords(w.run.ledger, wordsIn(disk).filter((x) => !both.has(x)), pathOf(w, twin));
  copyWords(w.run.ledger, new Set(wordsIn(disk).filter((x) => both.has(x))));
  wrote(w.run.gone, pathOf(w, twin), w.d.name, 'edit');
  await persist(w, twin, disk);
  await saveMeta(w);
}

/** app/saving.js persistChapter, :311: a file the window has not seen as it is now becomes a chapter of its own first. */
export async function persist(w: Win, id: string, html: string): Promise<void> {
  w.pages.set(id, html);
  let out = await w.store.writeChapter(w.book, id, html, w.disk.get(id));
  for (let tries = 0; typeof out === 'object' && tries < 3; tries += 1) {
    const { conflict } = out;
    const kept = [...w.pages].some(([c, text]) => c !== id && text === conflict);
    if (wordsBeyond(conflict, html) && !kept) await keepTwin(w, id, conflict, html);
    w.readAt.set(id, readNow(w.run.gone, pathOf(w, id)));
    out = await w.store.writeChapter(w.book, id, html, conflict);
  }
  w.disk.set(id, html);
  w.unsaved.delete(id);
}

async function readChapter(w: Win, id: string): Promise<string | null> {
  try { return await w.store.readChapter(w.book, id); } catch (err) {
    if (err instanceof StoreError && err.code === 'not_found') return null;
    throw err;
  }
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
  w.readAt.set(id, readNow(w.run.gone, pathOf(w, id)));
}

const hasWords = (html: string | undefined) => wordsIn(html ?? '').length > 0;

/** app/saving.js refreshFromDisk, :1306-1375: the list on disk is another device's, and chapters come and go by it. */
function restructure(w: Win, theirs: Book, incoming: Pages, onDisk: Set<string>): void {
  const mine = sigOf(w.meta) !== w.savedSig;
  const [theirRemoved, myRemoved] = [new Set(theirs.removedChapters ?? []), new Set(w.meta.removedChapters ?? [])];
  const order = mine ? [...w.meta.chapterOrder] : theirs.chapterOrder.filter((c) => !(myRemoved.has(c) && !w.pages.has(c) && !hasWords(incoming.get(c))));
  if (mine) keepIn(order, theirs.chapterOrder, (id) => hasWords(incoming.get(id)) && !(w.savedOrder.includes(id) && myRemoved.has(id)));
  else keepIn(order, w.meta.chapterOrder, (id) => hasWords(w.pages.get(id)) && !theirRemoved.has(id) && onDisk.has(id));
  if (mine && order.length === w.meta.chapterOrder.length) return;
  for (const [id, html] of incoming) if (order.includes(id)) takeIn(w, id, html);
  const removed = (mine ? [...new Set([...myRemoved, ...theirRemoved])] : theirs.removedChapters ?? []).filter((c) => !order.includes(c));
  if (!mine) { w.savedSig = sigOf(theirs); w.savedOrder = [...theirs.chapterOrder]; w.taken = took(theirs); }
  w.meta = { ...(mine ? w.meta : theirs), chapterOrder: order };
  if (removed.length) w.meta.removedChapters = removed; else delete w.meta.removedChapters;
  // a snapshot of the old structure must not go over the new one
  w.undo = [];
}

/** The pages the window has not changed since their last save are what the disk holds, and one that loses words by that goes to Darlings (app/saving.js, :1441). */
async function takeInPages(w: Win): Promise<void> {
  const replaced: string[] = [];
  for (const id of w.meta.chapterOrder.filter((c) => !w.unsaved.has(c))) {
    const disk = await readChapter(w, id);
    const page = w.pages.get(id) ?? '';
    if (disk === null || (disk === '' && page)) continue;
    // it may be an older copy coming back
    if (wordsBeyond(page, disk) && !wordsBeyond(disk, page)) replaced.push(page);
    takeIn(w, id, disk);
  }
  if (replaced.length) { toDarlings(w, replaced); await writeSide(w, 'darlings'); }
}

/** The window looks at the disk: app/saving.js refreshFromDisk, :1222. */
export async function look(w: Win): Promise<void> {
  await introduce(w);
  const read = await w.store.readBookMeta(w.book) as Book | null;
  if (!read || !Array.isArray(read.chapterOrder)) return;
  const incoming: Pages = new Map();
  for (const id of read.chapterOrder) if (!w.pages.has(id)) incoming.set(id, await readChapter(w, id) ?? '');
  const lists = await readSides(w);
  if (sigOf(read) !== w.savedSig) restructure(w, read, incoming, new Set(Object.keys(await w.store.chapterStamps(w.book))));
  for (const id of read.chapterOrder) w.known.add(id);
  await takeInSides(w, lists);
  await takeInPages(w);
  // app/saving.js:1372: what the look made of the two lists is saved a moment later
  if (sigOf(w.meta) !== w.savedSig) await saveMeta(w, true);
}

/** app/undo.js snapshotStructure, :164. */
function snapshot(w: Win, label: Snap['label']): Snap {
  seal(w);
  const snap: Snap = { label, order: [...w.meta.chapterOrder], pages: new Map(w.pages), lists: listsOf(w), after: null, act: null };
  w.undo.push(snap);
  return snap;
}
/** app/undo.js sealUndo, :133: what stands now is the last action's own doing. */
function seal(w: Win): void {
  const top = w.undo.at(-1);
  if (top) top.after ??= { pages: new Map(w.pages), lists: listsOf(w) };
}

/** The book as the device's disk has it, and as a window has it, which may not have looked since. */
export const copyOn = (d: Device, book: string): Copy => ({ order: parseBook(diskText(d, `${book}/book.json`))?.chapterOrder ?? [], text: (id) => diskText(d, chapterPath(book, id)) });
const copyIn = (w: Win): Copy => ({ order: w.meta.chapterOrder, text: (id) => w.pages.get(id) ?? null });

/** Notes a split or a merge of `id`: with writing of the other device's in the chapter that the page lacks, now or by the time its writer hears of it, what it doubles is a known limit. */
function noteAct(w: Win, id: string, name: Act['name'], shows: Act['shows']): Act {
  const { run, d } = w;
  const other = d === run.world.devices.A ? run.world.devices.B : run.world.devices.A;
  const [p, page] = [pathOf(w, id), w.pages.get(id)!];
  const file = path.join(other.root, ...p.split('/'));
  const changed = changedByOther(run.gone, run.ledger, { p, page, readAt: w.readAt.get(id), by: d.name }, { name: other.name, file });
  return acted(run.limits, { name, p, page, step: run.steps.length, writes: run.gone.writes, other: other.name, shows, covers: [] }, changed);
}

/** Types in a chapter: the page changes, and is saved after a pause. */
export async function typeIn(w: Win, id: string, html: string): Promise<void> {
  seal(w);
  note(w.run.ledger, pathOf(w, id), w.pages.get(id)!, html, w.d.name);
  // its device may have pulled the split, and the page typed in is still the whole one
  writtenIn(w.run.limits, pathOf(w, id), w.d.name, copyIn(w), true);
  wrote(w.run.gone, pathOf(w, id), w.d.name, 'edit');
  await persist(w, id, html);
}

/** A footnote's mark is deleted, so its words go to Darlings (app/footnotes.js footnoteToDarlings, :217), and the page is saved without it. False when the disk refused Darlings. */
export async function footnoteOut(w: Win, id: string, [stays, goes]: [string, string]): Promise<boolean> {
  seal(w);
  moveWords(w.run.ledger, wordsIn(goes), sidePath(w.book, 'darlings'));
  toDarlings(w, [goes]);
  const saved = await writeSide(w, 'darlings');
  wrote(w.run.gone, pathOf(w, id), w.d.name, 'edit');
  await persist(w, id, stays);
  return saved;
}

/** The writer adds a sticky note to a chapter (app/footnotes.js insertPlaceholder, :265). False when the disk refused it. */
export async function stick(w: Win, id: string, text: string): Promise<boolean> {
  seal(w);
  return setStickies(w, [...w.sides.stickies.now, { id: `s-${w.run.chapters += 1}`, chapterId: id, text }]);
}

/**
 * app/typing.js splitChapterAt, :909, with createChapterAt, app/vim.js:377: the new chapter goes
 * down blank, then the list, then its words, and the old page, shortened, after a pause.
 */
export async function split(w: Win, id: string, [stays, goes]: [string, string]): Promise<string> {
  const made = newChapterId(w);
  const act = noteAct(w, id, 'Split-Of-A-Changed-Chapter-Doubles', ({ order, text }) => order.includes(made) || text(made) !== null || !wordsIn(text(id) ?? '').some((x) => wordsIn(goes).includes(x)));
  snapshot(w, 'split').act = act;
  w.meta.chapterOrder.splice(w.meta.chapterOrder.indexOf(id) + 1, 0, made);
  moveWords(w.run.ledger, wordsIn(goes), pathOf(w, made));
  for (const c of [id, made]) wrote(w.run.gone, pathOf(w, c), w.d.name, 'edit');
  await persist(w, made, BLANK);
  for (const [c, html] of [[id, stays], [made, goes]]) { w.pages.set(c, html); w.unsaved.add(c); }
  await saveMeta(w);
  await persist(w, made, goes);
  await persist(w, id, stays);
  return made;
}

/**
 * app/saving.js deleteChapterFile, :264: the store hears what the window knows the file to hold. The app
 * names savedHTML as well, which differs from diskKnown only while a save is on its way; here
 * each save has landed before the next thing is done, so the two are always one text.
 */
const deleteFile = (w: Win, id: string) => w.store.deleteChapter(w.book, id, w.disk.has(id) ? [w.disk.get(id)!] : []);

/** What leaves the window with a chapter. */
function dropChapter(w: Win, id: string): void {
  noteUnseen(w, pathOf(w, id), w.pages.get(id)!, 'deleted');
  w.meta.chapterOrder = w.meta.chapterOrder.filter((c) => c !== id);
  w.pages.delete(id);
  wrote(w.run.gone, pathOf(w, id), w.d.name, 'delete');
}

/** app/typing.js, :645-690: the chapter above with both texts, then the list, then this chapter's file goes. */
export async function mergeUp(w: Win, id: string): Promise<void> {
  const above = w.meta.chapterOrder[w.meta.chapterOrder.indexOf(id) - 1];
  const goes = w.pages.get(id)!;
  const came = wordsIn(goes).filter((x) => !wordsIn(w.pages.get(above)!).includes(x));
  const act = noteAct(w, id, 'Merge-Of-A-Changed-Chapter-Doubles', ({ order, text }) => !order.includes(id) || wordsIn(text(above) ?? '').some((x) => came.includes(x)));
  snapshot(w, 'merge').act = act;
  moveWords(w.run.ledger, wordsIn(goes), pathOf(w, above));
  wrote(w.run.gone, pathOf(w, above), w.d.name, 'edit');
  const joined = `${w.pages.get(above)}${goes}`;
  await repoint(w, id, above);
  dropChapter(w, id);
  // its words are in the chapter above, so nobody puts it back as a deleted one
  w.run.removed.delete(pathOf(w, id));
  await persist(w, above, joined);
  await saveMeta(w);
  // listed again by the look of a save held back, it is doubled by that, whoever wrote in it
  if (w.meta.chapterOrder.includes(id)) bar(w.run.limits, act);
  await deleteFile(w, id);
}

/** app/vim.js deleteChapterQuiet, :396: the list lets go of the chapter before its file goes. */
export async function deleteChapter(w: Win, id: string): Promise<void> {
  snapshot(w, 'delete');
  const text = w.pages.get(id)!;
  note(w.run.ledger, pathOf(w, id), text, null, w.d.name);
  w.run.removed.set(pathOf(w, id), text);
  dropChapter(w, id);
  await setStickies(w, w.sides.stickies.now.filter((s) => s.chapterId !== id));
  await saveMeta(w);
  await deleteFile(w, id);
}

/** The pages an undo puts back, and the ones whose later writing goes to Darlings (app/undo.js, :181-197). */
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

/** Where each word of the book is owed once the undo is done. */
function accountForUndo(w: Win, order: string[], pages: Pages, displaced: string[]): void {
  const { ledger, gone, removed } = w.run;
  const had = new Set([...w.pages.values()].flatMap(wordsIn));
  for (const id of order) {
    const [p, text] = [pathOf(w, id), pages.get(id) ?? ''];
    const back = wordsIn(text).filter((x) => !had.has(x));
    // what the action took out is written again
    if (back.length) note(ledger, p, null, back.join(' '), w.d.name, true);
    moveWords(ledger, wordsIn(text), p);
    if (!w.pages.has(id)) { wrote(gone, p, w.d.name, 'edit'); removed.delete(p); }
  }
  const stand = new Set(order.flatMap((id) => wordsIn(pages.get(id) ?? '')));
  const aside = new Set(displaced.flatMap(wordsIn));
  for (const word of had) if (!stand.has(word) && !aside.has(word)) w.run.unseen.set(word, `an undo in ${w.d.name}'s window took it off the page at step ${w.run.steps.length}`);
  moveWords(ledger, displaced.flatMap(wordsIn).filter((x) => !stand.has(x)), `${w.book}/darlings.json`);
  for (const id of w.meta.chapterOrder) if (!order.includes(id)) wrote(gone, pathOf(w, id), w.d.name, 'undone split');
}

/** app/undo.js structuralUndo, :175: every page of the old structure is written, then Darlings, then the list. */
export async function undo(w: Win): Promise<Snap['label']> {
  seal(w);
  const snap = w.undo.pop()!;
  if (snap.act) takenBack(w.run.limits, snap.act);
  if (snap.label === 'merge') for (const id of snap.order) if (!w.pages.has(id) && w.d.link.removing === pathOf(w, id)) w.run.limits.crossed.add(pathOf(w, id));
  if (snap.label === 'split') for (const id of w.meta.chapterOrder) if (!snap.order.includes(id)) undoneSplit(w.run.limits, pathOf(w, id), w.pages.get(id)!);
  const { pages, displaced } = putBack(w, snap);
  accountForUndo(w, snap.order, pages, displaced);
  toDarlings(w, displaced);
  undoLists(w, snap.after!.lists, snap.lists);
  // a file the undo does not list again stays where it is
  w.meta.chapterOrder = [...snap.order];
  w.pages = new Map([...pages].filter(([id]) => snap.order.includes(id)));
  for (const id of snap.order) w.unsaved.add(id);
  for (const id of snap.order) await persist(w, id, pages.get(id) || BLANK);
  // a list the disk refuses stays owed (:237)
  for (const name of ['darlings', 'stickies'] as const) await writeSide(w, name);
  await saveMeta(w);
  return snap.label;
}

/** The caret moved, so the book is saved with nothing else new (app/saving.js flushAllSaves, :476). */
export async function savePlace(w: Win): Promise<boolean> {
  w.meta.lastPosition = { chapterId: w.meta.chapterOrder[0] ?? null, pIdx: w.run.rng.int(5), off: w.run.rng.int(40) };
  await introduce(w);
  await flushSides(w);
  return saveMeta(w);
}

/** The window's own chapters that are on its device's disk too. */
export const chaptersIn = (w: Win): string[] => w.meta.chapterOrder.filter((id) => fs.existsSync(path.join(w.d.root, ...pathOf(w, id).split('/'))));

/** The window of `who` on the book `p` belongs to is opened again after a write of its own. */
export function wroteItself(run: Run, who: string, p: string): void {
  const book = chapterIn(p)?.book ?? (p.endsWith('/book.json') ? p.split('/')[0] : null);
  if (book !== null && (who === 'A' || who === 'B')) reopen(run, run.world.devices[who], book);
}
