// The steps about an undo, a delete or a merge in one device's window with the other device's
// writing under it: words that arrive between an action and its undo, a split taken back while the
// other device holds a list of its own unsent, a merge taken back while its delete is on the way,
// and a chapter that goes with words pulled into it that the window has not shown.
import { chapterPath } from './books.ts';
import { jsonText } from './content.ts';
import { lockFile, type Lock } from './device-disk.ts';
import type { ListTallies } from './list-tallies.ts';
import { wordsIn } from './oracle.ts';
import { changeOn, crash, detail, duringCall, fileOf, mintFor, readText, runTick, say, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { listOf, restWithBook, sharedBook, tick, twoDevices, type BookId } from './steps-list.ts';
import { closeWindow, deleteChapter, deleteToDarlings, introduce, look, mergeUp, pageOf, redo, reopen, savePlace, split, stick, typeIn, undo, type Win } from './window.ts';
import type { Device } from './world.ts';

/** One of the big actions on a chapter that has one above it. */
export type Does = 'split' | 'merge' | 'delete' | 'darlings';
export interface UndoStep {
  kind?: keyof typeof KINDS;
  /** The device whose window acts. */
  d?: Device;
  book?: BookId;
  /** False leaves out what the other device does, and nothing else. */
  meets?: boolean;
  /** What the window did, and takes back; or for unseen words, how the chapter goes. */
  action?: Does;
  /** The writer types between the action and its undo, before anything arrives. */
  typed?: boolean;
  /** For words over which an action is undone: they are a sticky note, and not on a page. */
  sticky?: boolean;
  /** The other device's app is closed once it has written, so its window keeps nothing aside. */
  closes?: boolean;
  /** Whether the window has looked at the disk when it undoes. */
  looks?: boolean;
  /** For a crash after an undo: what the disk refuses, and whether a flush comes before the crash. */
  file?: 'page' | 'list';
  flushes?: boolean;
  /** For a merge undone while its delete is on the way: the device pulls too before the split is undone, and not only sends. */
  pulls?: boolean;
}
interface Meeting { d: Device; other: Device; book: BookId; o: UndoStep; meets: boolean }

const lastOf = (w: Win) => w.meta.chapterOrder.at(-1)!;

/** The other device writes a paragraph in a chapter of its copy; the word. */
export async function writes(run: Run, d: Device, p: string): Promise<string> {
  let word = '';
  await changeOn(run, d, p, (before, mint) => { word = mint(); return { name: 'new paragraph', after: `${before ?? ''}<p>${word}</p>` }; });
  detail(run, `${d.name} writes ${word} in ${p}`);
  return word;
}
/** The writer types a paragraph in the window. */
export async function types(w: Win, id: string): Promise<string> {
  const word = mintFor(w.run, w.d.name)();
  detail(w.run, `${w.d.name} types ${word} in ${id}`);
  await typeIn(w, id, `${pageOf(w, id)}<p>${word}</p>`);
  return word;
}
/** The last paragraph of a chapter goes to a new one. */
export async function splits(w: Win, id: string): Promise<string> {
  const page = pageOf(w, id);
  const at = page.lastIndexOf('<p>');
  const made = await split(w, id, [page.slice(0, at), page.slice(at)]);
  detail(w.run, `${w.d.name} splits ${id}, making ${made}`);
  return made;
}

/** `d`'s window, freshly opened on two chapters at least that both devices have, the last of at least two paragraphs. */
export async function opened(run: Run, d: Device, book: BookId): Promise<Win> {
  const ps = await sharedBook(run, d, book, 2);
  for (let n = 0; n < 2; n += 1) await writes(run, d, ps.at(-1)!);
  await rest(run);
  return reopen(run, d, book)!;
}

/** The app does nothing to a chapter that is not loaded here, nor runs one into it (app/core.js refuseNotLoaded). True when it refused, which the step says. */
export async function refuses(w: Win, does: string, ids: (string | undefined)[]): Promise<boolean> {
  // a window just opened learns only now which chapters without a file are blank
  await introduce(w);
  const closed = ids.filter((id) => id !== undefined && w.unloaded.has(id));
  if (closed.length) detail(w.run, `${w.d.name} would ${does}, and may not: ${closed.join()} is not here yet`);
  return closed.length > 0;
}
/** False when the app refused it. */
export async function acts(w: Win, does: Does, id: string): Promise<boolean> {
  const above = does === 'merge' ? w.meta.chapterOrder[w.meta.chapterOrder.indexOf(id) - 1] : undefined;
  if (await refuses(w, does === 'darlings' ? `send ${id} to Darlings` : `${does} ${id}`, [id, above])) return false;
  if (does === 'split') { await splits(w, id); return true; }
  detail(w.run, `${w.d.name} ${{ merge: 'runs', delete: 'deletes', darlings: 'sends' }[does]} ${id}${{ merge: ' into the chapter above it', delete: '', darlings: ' to Darlings' }[does]}`);
  if (does === 'darlings') { await deleteToDarlings(w, id); w.run.events.windowDarlings += 1; return true; }
  await (does === 'merge' ? mergeUp : deleteChapter)(w, id);
  return true;
}
/** The writer takes the last action back, or `again` does it again. False when that gave up, and the step says why. */
export async function takesBack(w: Win, again = false): Promise<boolean> {
  detail(w.run, `${w.d.name} ${again ? 'does its last undone thing again' : 'undoes'}`);
  const did = await (again ? redo : undo)(w);
  if (did) detail(w.run, `a ${did}, and holds ${w.meta.chapterOrder.join()}`);
  return did !== null;
}

/** The other device's writer sticks a note to the book's first chapter; the word. */
async function sticks(run: Run, d: Device, book: BookId): Promise<string> {
  const word = mintFor(run, d.name)();
  const w = reopen(run, d, book)!;
  await stick(w, w.meta.chapterOrder[0], word);
  detail(run, `${d.name} sticks ${word} to ${w.meta.chapterOrder[0]}`);
  return word;
}
/** The other device writes in `p`, or on a sticky note, and this one has it on its disk. */
async function arrives(run: Run, m: Meeting, p: string, sticky = false): Promise<string> {
  await tick(run, m.other);
  const word = await (sticky ? sticks(run, m.other, m.book) : writes(run, m.other, p));
  await tick(run, m.other);
  if (m.o.closes ?? run.rng.chance(0.5)) { closeWindow(run, m.other, m.book); detail(run, `${m.other.name} closes the book`); }
  await tick(run, m.d);
  return word;
}

/** The window acts, the other device's words arrive in a chapter the action left alone, and the window undoes the action. */
async function undoOverWords(run: Run, m: Meeting): Promise<boolean> {
  const { d, book, o } = m;
  const w = await opened(run, d, book);
  await acts(w, o.action ?? run.rng.pick(['split', 'delete'] as const), lastOf(w));
  const [first] = w.meta.chapterOrder;
  const typed = o.typed ?? run.rng.chance(0.25);
  if (typed) await types(w, first);
  await tick(run, d);
  const sticky = m.meets && (o.sticky ?? run.rng.chance(0.25));
  const word = m.meets ? await arrives(run, m, chapterPath(book, first), sticky) : '';
  if (o.looks ?? run.rng.chance(0.4)) await look(w);
  // words on a page end what there was to undo, by the look before it or the undo's own; a note goes into every step
  const went = w.undo.length > 0 && await takesBack(w);
  const kept = pageOf(w, first).includes(word) || JSON.stringify(w.sides.stickies.now).includes(word);
  await tick(run, d);
  return kept && went === (!m.meets || sticky);
}

/** The window splits a chapter, the other device writes in the new one, and the window would undo the split: the look brings the chapter in, and it stays with the words. */
async function undoOverChapter(run: Run, m: Meeting): Promise<boolean> {
  const { d, book, o } = m;
  const w = await opened(run, d, book);
  const made = await splits(w, lastOf(w));
  if (o.typed ?? run.rng.chance(0.25)) await types(w, w.meta.chapterOrder[0]);
  await tick(run, d);
  const p = chapterPath(book, made);
  const word = m.meets ? await arrives(run, m, p) : '';
  if (o.looks ?? run.rng.chance(0.3)) await look(w);
  const went = w.undo.length > 0 && await takesBack(w);
  const kept = w.meta.chapterOrder.includes(made) && pageOf(w, made).includes(word);
  await tick(run, d);
  return m.meets && kept && !went;
}

/** The next `call` of the window's store waits until `first` is done: what happens on the device in the middle of an action. Returns what puts the store back. */
export function justBefore(w: Win, call: 'writeChapter' | 'writeBookMeta' | 'writeJSON', first: () => Promise<unknown>): () => void {
  const { store } = w;
  let done = false;
  const real = store[call] as (...a: unknown[]) => Promise<unknown>;
  w.store = { ...store, [call]: async (...a: unknown[]) => { if (!done) { done = true; await first(); } return real(...a); } };
  return () => { w.store = store; };
}

/** The other device's words in the new chapter of a split reach this disk once the undo of the split has looked, and before it deletes the file. */
async function undoOverLateWords(run: Run, m: Meeting): Promise<boolean> {
  const { d, other, book, o, meets } = m;
  const w = await opened(run, d, book);
  const made = await splits(w, lastOf(w));
  await rest(run);
  if (o.typed ?? run.rng.chance(0.25)) await types(w, made);
  closeWindow(run, other, book);
  const word = meets ? await writes(run, other, chapterPath(book, made)) : '';
  closeWindow(run, other, book);
  await tick(run, other);
  const call = run.rng.pick(['writeChapter', 'writeBookMeta'] as const);
  const back = justBefore(w, call, () => tick(run, d));
  const late = run.events.undoesOverLateWords;
  const went = await takesBack(w);
  back();
  await tick(run, d);
  return went && run.events.undoesOverLateWords - late === (meets ? 1 : 0) && JSON.stringify(w.sides.darlings.now).includes(word);
}

/** A split typed in since is undone while the disk refuses Darlings, where those words would go: the undo gives up. Then the disk is well again, and the writer tries once more or not. */
async function undoDarlingsRefused(run: Run, { d, book, meets }: Meeting): Promise<boolean> {
  const w = await opened(run, d, book);
  const made = await splits(w, lastOf(w));
  const word = await types(w, made);
  if (run.rng.chance(0.5)) await rest(run);
  const lock = meets ? lockFile(fileOf(d, `${book}/darlings.json`), 'EBUSY') : null;
  if (lock) detail(run, `${d.name}'s disk refuses Darlings`);
  let went: boolean;
  try { went = await takesBack(w); } finally { lock?.release(); }
  const kept = pageOf(w, made).includes(word);
  if (meets && run.rng.chance(0.5)) await takesBack(w);
  await savePlace(w);
  return went === !meets && kept === meets;
}

/** An undo meets a page or a book.json the disk refuses, and the app is gone soon after, with a flush in between or none. */
async function undoThenCrash(run: Run, { d, book, o, meets }: Meeting): Promise<boolean> {
  const w = await opened(run, d, book);
  const [above, id] = w.meta.chapterOrder.slice(-2);
  const file = o.file ?? run.rng.pick(['page', 'list'] as const);
  const how = o.action ?? run.rng.pick(['split', 'merge', 'delete', 'darlings'] as const);
  await acts(w, how, id);
  if (run.rng.chance(0.7)) await rest(run);
  // the page the undo has to write for sure: the one put back, or the one a split had shortened
  const p = file === 'list' ? `${book}/book.json` : chapterPath(book, how === 'merge' && run.rng.chance(0.5) ? above : id);
  const lock = meets ? lockFile(fileOf(d, p), 'EBUSY') : null;
  if (lock) detail(run, `${d.name}'s disk refuses ${p}`);
  const went = await takesBack(w);
  await goesSoon(w, lock, o.flushes ?? run.rng.chance(0.3));
  if (!lock) return went;
  const reached = went && lock.stopped() > 0;
  if (reached) run.events[file === 'page' ? 'crashesAfterRefusedPage' : 'crashesAfterRefusedList'] += 1;
  return reached;
}
/** The app is gone, before its next flush or after it, and that is refused too or not. */
async function goesSoon(w: Win, lock: Lock | null, flushes: boolean): Promise<void> {
  const { run, d } = w;
  if (flushes && run.rng.chance(0.5)) lock?.release();
  if (flushes) await savePlace(w);
  lock?.release();
  detail(run, `${d.name}'s app is gone${flushes ? ', after a flush' : ''}`);
  crash(run, d);
}

/** A split is synced, typed in, sent and undone, while the other device holds a change of the list unsent. */
async function undoUnderTheirList(run: Run, { d, other, book, meets }: Meeting): Promise<boolean> {
  const w = await opened(run, d, book);
  const made = await splits(w, lastOf(w));
  await tick(run, d);
  await tick(run, other);
  const has = readText(fileOf(other, chapterPath(book, made))) !== null;
  await types(w, made);
  await tick(run, d);
  if (meets) {
    other.link.online = false;
    detail(run, `${other.name}, offline: ${await changeOn(run, other, listOf(book), (before, mint) => ({ name: 'set a note', after: jsonText({ ...JSON.parse(before!) as object, note: mint() }) }))}`);
  }
  await takesBack(w);
  await tick(run, d);
  await tick(run, other);
  return has && !w.meta.chapterOrder.includes(made);
}

/** A split is synced and run back together; that is undone while the delete it made is on its way; then the split is. */
async function undoDuringDelete(run: Run, { d, book, o, meets }: Meeting): Promise<boolean> {
  const w = await opened(run, d, book);
  const made = await splits(w, lastOf(w));
  await rest(run);
  await acts(w, 'merge', made);
  const pulls = o.pulls ?? run.rng.chance(0.4);
  let undone = !meets;
  if (meets) {
    d.link.online = true;
    say(run, `${d.name} ${pulls ? 'tick' : 'sends'}, and it undoes the merge while the delete of ${made} is held`);
    undone = await duringCall(run, d, { on: 'remove', phase: 'after' }, () => (pulls ? runTick(run, d, true) : d.sync.push()), () => takesBack(w));
  } else {
    await tick(run, d);
    await takesBack(w);
  }
  if (!undone || w.undo.length !== 1) return false;
  if (pulls) await tick(run, d); else await d.sync.push();
  await takesBack(w);
  await tick(run, d);
  return true;
}

/** A chapter goes by a delete or a merge with words of the other device's in it, on this disk and not in this window. */
async function unseenGone(run: Run, m: Meeting): Promise<boolean> {
  const { d, book, o } = m;
  const w = await opened(run, d, book);
  const id = lastOf(w);
  const word = m.meets ? await arrives(run, m, chapterPath(book, id)) : '';
  const unseen = wordsIn(readText(fileOf(d, chapterPath(book, id))) ?? '').filter((x) => !pageOf(w, id).includes(x));
  const how = o.action ?? run.rng.pick(['delete', 'merge'] as const);
  await acts(w, how, id);
  await tick(run, d);
  const reached = m.meets ? unseen.includes(word) : !unseen.length;
  if (reached) run.events[how === 'delete' ? 'unseenDeleted' : 'unseenMerged'] += 1;
  return reached;
}

const KINDS = { undoOverWords, undoOverChapter, undoUnderTheirList, undoDuringDelete, unseenGone, undoOverLateWords, undoDarlingsRefused, undoThenCrash };
/** The last three count where the state comes up. */
const TALLY: Partial<Record<keyof typeof KINDS, keyof ListTallies>> = {
  undoOverWords: 'undoesOverWords', undoOverChapter: 'undoesOverChapter', undoUnderTheirList: 'undoesUnderTheirList', undoDuringDelete: 'undoesDuringDelete', unseenGone: 'unseenGone',
};

export async function stepUndo(run: Run, o: UndoStep = {}): Promise<void> {
  const kind = o.kind ?? run.rng.weighted({ undoOverWords: 25, undoOverChapter: 20, undoUnderTheirList: 15, undoDuringDelete: 15, unseenGone: 25, undoOverLateWords: 12, undoDarlingsRefused: 10, undoThenCrash: 18 });
  const [d, other] = twoDevices(run, o.d);
  const book = o.book ?? run.rng.pick(['book-a', 'book-b'] as const);
  await endStuck(run);
  say(run, `${d.name}'s window on ${book}, ${kind}`);
  if (!await restWithBook(run, d, book)) return;
  const tally = TALLY[kind];
  if (await KINDS[kind](run, { d, other, book, o, meets: o.meets ?? true }) && tally) run.events[tally] += 1;
  await settle(run);
}
