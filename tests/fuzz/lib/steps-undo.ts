// The steps about an undo, a delete or a merge in one device's window with the other device's
// writing under it: words that arrive between an action and its undo, a split taken back while the
// other device holds a list of its own unsent, a merge taken back while its delete is on the way,
// and a chapter that goes with words pulled into it that the window has not shown.
import { chapterPath } from './books.ts';
import { jsonText } from './content.ts';
import type { ListTallies } from './list-tallies.ts';
import { wordsIn } from './oracle.ts';
import { changeOn, detail, duringCall, fileOf, mintFor, readText, runTick, say, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { listOf, restWithBook, sharedBook, tick, twoDevices, type BookId } from './steps-list.ts';
import { closeWindow, deleteChapter, look, mergeUp, reopen, split, stick, typeIn, undo, type Snap, type Win } from './window.ts';
import type { Device } from './world.ts';

export interface UndoStep {
  kind?: keyof typeof KINDS;
  /** The device whose window acts. */
  d?: Device;
  book?: BookId;
  /** False leaves out what the other device does, and nothing else. */
  meets?: boolean;
  /** What the window did, and takes back; or for unseen words, how the chapter goes. */
  action?: Snap['label'];
  /** The writer types between the action and its undo, before anything arrives. */
  typed?: boolean;
  /** For words over which an action is undone: they are a sticky note, and not on a page. */
  sticky?: boolean;
  /** The other device's app is closed once it has written, so its window keeps nothing aside. */
  closes?: boolean;
  /** Whether the window has looked at the disk when it undoes. */
  looks?: boolean;
  /** For a merge undone while its delete is on the way: the device pulls too before the split is undone, and not only sends. */
  pulls?: boolean;
}
interface Meeting { d: Device; other: Device; book: BookId; o: UndoStep; meets: boolean }

const lastOf = (w: Win) => w.meta.chapterOrder.at(-1)!;
const pageOf = (w: Win, id: string) => w.pages.get(id) ?? '';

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

async function acts(w: Win, how: Snap['label'], id: string): Promise<void> {
  if (how === 'split') { await splits(w, id); return; }
  detail(w.run, `${w.d.name} ${how === 'merge' ? 'runs' : 'deletes'} ${id}${how === 'merge' ? ' into the chapter above it' : ''}`);
  await (how === 'merge' ? mergeUp : deleteChapter)(w, id);
}
async function takesBack(w: Win): Promise<void> {
  detail(w.run, `${w.d.name} undoes its ${await undo(w)} and holds ${w.meta.chapterOrder.join()}`);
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
  const word = m.meets ? await arrives(run, m, chapterPath(book, first), o.sticky ?? run.rng.chance(0.25)) : '';
  if (o.looks ?? run.rng.chance(0.75)) await look(w);
  const adopted = pageOf(w, first).includes(word) || JSON.stringify(w.sides.stickies.now).includes(word);
  if (!w.undo.length) return false;
  await takesBack(w);
  await tick(run, d);
  return adopted;
}

/** The window splits a chapter, the other device writes in the new one, and the window undoes the split. */
async function undoOverChapter(run: Run, m: Meeting): Promise<boolean> {
  const { d, book, o } = m;
  const w = await opened(run, d, book);
  const made = await splits(w, lastOf(w));
  if (o.typed ?? run.rng.chance(0.25)) await types(w, w.meta.chapterOrder[0]);
  await tick(run, d);
  const p = chapterPath(book, made);
  const word = m.meets ? await arrives(run, m, p) : '';
  if (o.looks ?? run.rng.chance(0.6)) await look(w);
  const here = (readText(fileOf(d, p)) ?? '').includes(word);
  if (!w.undo.length) return false;
  await takesBack(w);
  await tick(run, d);
  return here && !w.meta.chapterOrder.includes(made);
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

const KINDS = { undoOverWords, undoOverChapter, undoUnderTheirList, undoDuringDelete, unseenGone };
const TALLY: Record<keyof typeof KINDS, keyof ListTallies> = {
  undoOverWords: 'undoesOverWords', undoOverChapter: 'undoesOverChapter', undoUnderTheirList: 'undoesUnderTheirList', undoDuringDelete: 'undoesDuringDelete', unseenGone: 'unseenGone',
};

export async function stepUndo(run: Run, o: UndoStep = {}): Promise<void> {
  const kind = o.kind ?? run.rng.weighted({ undoOverWords: 25, undoOverChapter: 20, undoUnderTheirList: 15, undoDuringDelete: 15, unseenGone: 25 });
  const [d, other] = twoDevices(run, o.d);
  const book = o.book ?? run.rng.pick(['book-a', 'book-b'] as const);
  await endStuck(run);
  say(run, `${d.name}'s window on ${book}, ${kind}`);
  if (!await restWithBook(run, d, book)) return;
  if (await KINDS[kind](run, { d, other, book, o, meets: o.meets ?? true })) run.events[TALLY[kind]] += 1;
  await settle(run);
}
