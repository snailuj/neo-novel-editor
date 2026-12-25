// The steps about a book's chapters: one device adding, deleting, putting back and moving them,
// and two devices whose changes of one list meet, with an answer lost where that matters.
import { BOOKS, chapterIn, chapterPath, parseBook } from './books.ts';
import { edit, editUnit, jsonText, unitCount } from './content.ts';
import type { FaultKind } from './faults.ts';
import type { ListTallies } from './list-tallies.ts';
import { anyDevice, changeOn, detail, duringPut, fileOf, readText, runTick, say, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import type { Device } from './world.ts';

export type BookId = (typeof BOOKS)[number];
export const listOf = (book: string) => `${book}/book.json`;

const bookOn = (d: Device, book: string) => parseBook(readText(fileOf(d, listOf(book))));
const has = (d: Device, p: string) => readText(fileOf(d, p)) !== null;
/** The chapters a device's list names and its folder holds. */
export const chaptersOn = (d: Device, book: string): string[] =>
  (bookOn(d, book)?.chapterOrder ?? []).map((id) => chapterPath(book, id)).filter((p) => has(d, p));

/** Adds a chapter under an id no other device or step uses; returns its path. */
export async function addChapter(run: Run, d: Device, book: string): Promise<string> {
  run.chapters += 1;
  const p = chapterPath(book, `c${d.name}${run.chapters}`);
  detail(run, `${d.name} adds ${p}: ${await changeOn(run, d, p, (before, mint) => edit(run.rng, p, before, mint))}`);
  return p;
}

export async function deleteChapter(run: Run, d: Device, p: string): Promise<void> {
  await changeOn(run, d, p, () => ({ name: 'delete file', after: null }));
  detail(run, `${d.name} deletes ${p}`);
}

/** Puts a deleted chapter back, as it was or with new words. */
export async function restoreChapter(run: Run, d: Device, p: string, how: 'same' | 'new'): Promise<void> {
  const text = run.removed.get(p)!;
  const said = await changeOn(run, d, p, (_before, mint) => ({ name: 'put back', after: how === 'same' ? text : `${text}<p>${mint()}</p>`, back: true }));
  detail(run, `${d.name} puts ${p} back ${how === 'same' ? 'as it was' : 'with new words'}: ${said}`);
}

/** Moves one chapter to another place in the list; false when there are not two. */
export async function moveChapter(run: Run, d: Device, book: string): Promise<boolean> {
  const order = bookOn(d, book)?.chapterOrder ?? [];
  if (order.length < 2) return false;
  const from = run.rng.int(order.length);
  const to = (from + 1 + run.rng.int(order.length - 1)) % order.length;
  await changeOn(run, d, listOf(book), (before) => {
    const now = parseBook(before)!;
    now.chapterOrder.splice(to, 0, ...now.chapterOrder.splice(from, 1));
    return { name: 'move', after: jsonText(now) };
  });
  detail(run, `${d.name} moves ${order[from]} of ${book} to ${to}`);
  return true;
}

/** Types in the unit at `at` of a page that is there. */
export async function typeIn(run: Run, d: Device, p: string, at: number): Promise<void> {
  detail(run, `${d.name}: ${await changeOn(run, d, p, (before, mint) => ({ ...editUnit(run.rng, p, before!, at, 'append', mint), typed: true }))} in ${p}`);
}

type Single = 'add' | 'delete' | 'restore' | 'move';

/** What `d` can do to `book`: only what there is a chapter for. */
function doable(run: Run, d: Device, book: string): Record<Single, number> {
  return {
    add: 35, delete: chaptersOn(d, book).length ? 20 : 0,
    restore: restorable(run, d, book).length ? 35 : 0, move: (bookOn(d, book)?.chapterOrder.length ?? 0) > 1 ? 15 : 0,
  };
}
const restorable = (run: Run, d: Device, book: string) =>
  (bookOn(d, book)?.removedChapters ?? []).map((id) => chapterPath(book, id)).filter((p) => run.removed.has(p));

export interface ChapterStep { d?: Device; book?: BookId; how?: Single }

/** One change of a book's chapters on one device. */
export async function stepChapter(run: Run, o: ChapterStep = {}): Promise<void> {
  const d = o.d ?? anyDevice(run);
  const book = o.book ?? run.rng.pick(BOOKS);
  const how = o.how ?? run.rng.weighted(doable(run, d, book));
  say(run, `${d.name} changes the chapters of ${book}`);
  if (!bookOn(d, book)) { detail(run, 'it has no list to read'); return; }
  if (how === 'add') await addChapter(run, d, book);
  if (how === 'delete') await deleteChapter(run, d, run.rng.pick(chaptersOn(d, book)));
  if (how === 'restore') await restoreChapter(run, d, run.rng.pick(restorable(run, d, book)), run.rng.pick(['same', 'new'] as const));
  if (how === 'move') await moveChapter(run, d, book);
  run.events[({ add: 'chapterAdds', delete: 'chapterDeletes', restore: 'chapterRestores', move: 'chapterMoves' } as const)[how]] += 1;
}

/** Both devices at rest; false when `d` then has no list of `book` it can read, so no step on it can run. */
export async function restWithBook(run: Run, d: Device, book: string): Promise<boolean> {
  await rest(run);
  if (bookOn(d, book)) return true;
  detail(run, `${book} has no list to read`);
  return false;
}

/** At least `n` chapters of `book` on both devices, which are at rest; returns their paths. */
export async function sharedBook(run: Run, d: Device, book: string, n: number): Promise<string[]> {
  while (chaptersOn(d, book).length < n) await addChapter(run, d, book);
  await rest(run);
  return chaptersOn(d, book);
}

/** One tick in which the line goes at `path`'s call `on`, or at its answer, so nothing is tried again in it; false when there was no such call. */
export async function tickLosing(run: Run, d: Device, kind: FaultKind, on: 'put' | 'remove', path: string, save: boolean): Promise<boolean> {
  d.link.online = true;
  const { tally } = run.world;
  const before = tally.dropBefore + tally.dropAfter;
  say(run, `${d.name} tick, ${kind === 'drop-before' ? 'its' : 'the answer to its'} ${on} of ${path} lost`);
  d.link.fault = { kind, after: 0, on, path, cut: true };
  await runTick(run, d, save);
  return tally.dropBefore + tally.dropAfter > before;
}

/** One tick with nothing in its way. */
export async function tick(run: Run, d: Device): Promise<void> {
  d.link.online = true;
  say(run, `${d.name} tick`);
  await runTick(run, d, run.rng.chance(0.5));
}

export interface ListStep {
  kind?: keyof typeof KINDS;
  /** The device that deletes, or restores early; the other is the one it meets. */
  d?: Device;
  book?: BookId;
  /** For a delete after a lost save: whether the save had landed. */
  landed?: boolean;
}
interface Meeting { d: Device; other: Device; book: BookId; o: ListStep }

/** A chapter added on one device while both move others. */
async function addWhileMoved(run: Run, { d, other, book }: Meeting): Promise<boolean> {
  await sharedBook(run, d, book, 3);
  d.link.online = false;
  other.link.online = false;
  await addChapter(run, d, book);
  const moved = [await moveChapter(run, d, book), await moveChapter(run, other, book)];
  await tick(run, run.rng.pick([d, other]));
  return moved.every(Boolean);
}

/** A delete while the other device types in the chapter offline. */
async function deleteOfEdited(run: Run, { d, other, book }: Meeting): Promise<boolean> {
  const p = run.rng.pick(await sharedBook(run, d, book, 2));
  d.link.online = false;
  other.link.online = false;
  await typeIn(run, other, p, 0);
  await deleteChapter(run, d, p);
  await tick(run, run.rng.pick([d, other]));
  return true;
}

/** A save with no answer, the other device types in the chapter, and then the first deletes it. */
async function deleteAfterLostSave(run: Run, { d, other, book, o }: Meeting): Promise<boolean> {
  const p = run.rng.pick(await sharedBook(run, d, book, 2));
  const at = run.rng.int(unitCount(p, readText(fileOf(d, p))!));
  await typeIn(run, d, p, at);
  const lost = await tickLosing(run, d, o.landed ?? run.rng.chance(0.4) ? 'drop-after' : 'drop-before', 'put', p, run.rng.chance(0.5));
  await tick(run, other);
  await typeIn(run, other, p, at);
  await tick(run, other);
  await deleteChapter(run, d, p);
  await tick(run, d);
  return lost;
}

/** A delete and an add whose book.json lands unanswered, while the other device has typed in the deleted chapter. */
async function lostListAnswer(run: Run, { d, other, book }: Meeting): Promise<boolean> {
  const p = run.rng.pick(await sharedBook(run, d, book, 2));
  other.link.online = false;
  await typeIn(run, other, p, 0);
  await deleteChapter(run, d, p);
  await addChapter(run, d, book);
  const lost = await tickLosing(run, d, 'drop-after', 'put', listOf(book), run.rng.chance(0.5));
  await tick(run, other);
  return lost;
}

/** What follows a list sent without an answer: the other device pulls it and adds a chapter, then the first tries again. */
async function otherAdds(run: Run, { d, other, book }: Meeting): Promise<void> {
  await tick(run, other);
  await addChapter(run, other, book);
  await tick(run, other);
  await tick(run, d);
}

/** A delete whose book.json lands unanswered, undone on the same device before it tries again. */
async function restoreAfterLostList(run: Run, m: Meeting): Promise<boolean> {
  const p = run.rng.pick(await sharedBook(run, m.d, m.book, 2));
  await deleteChapter(run, m.d, p);
  const lost = await tickLosing(run, m.d, 'drop-after', 'put', listOf(m.book), run.rng.chance(0.5));
  await restoreChapter(run, m.d, p, 'new');
  await otherAdds(run, m);
  return lost;
}

/** The twin: an add whose book.json lands unanswered, taken back before the device tries again. */
async function undoneAdd(run: Run, m: Meeting): Promise<boolean> {
  await sharedBook(run, m.d, m.book, 1);
  const p = await addChapter(run, m.d, m.book);
  const lost = await tickLosing(run, m.d, 'drop-after', 'put', listOf(m.book), run.rng.chance(0.5));
  await deleteChapter(run, m.d, p);
  await otherAdds(run, m);
  return lost;
}

/** The other device's delete has reached this one's list and not its file when the chapter is put back as it was. */
async function earlyRestore(run: Run, { d, other, book }: Meeting): Promise<boolean> {
  const p = run.rng.pick(await sharedBook(run, d, book, 2));
  await deleteChapter(run, other, p);
  const lost = await tickLosing(run, other, 'drop-before', 'remove', p, run.rng.chance(0.5));
  await tick(run, d);
  const early = has(d, p) && !bookOn(d, book)!.chapterOrder.includes(chapterIn(p)!.id);
  await restoreChapter(run, d, p, 'same');
  await tick(run, d);
  await tick(run, other);
  return lost && early;
}

/** A delete while the save that will be refused is on its way: no answer is lost. */
async function deleteDuringSend(run: Run, { d, other, book }: Meeting): Promise<boolean> {
  const p = run.rng.pick(await sharedBook(run, d, book, 2));
  const at = run.rng.int(unitCount(p, readText(fileOf(d, p))!));
  await typeIn(run, other, p, at);
  await tick(run, other);
  await typeIn(run, d, p, at);
  say(run, `${d.name} tick, and it deletes the chapter while its save is held`);
  const held = await duringPut(run, d, 'after', run.rng.chance(0.5), () => deleteChapter(run, d, p));
  await tick(run, d);
  return held;
}

const KINDS = { addWhileMoved, deleteOfEdited, deleteAfterLostSave, lostListAnswer, restoreAfterLostList, undoneAdd, earlyRestore, deleteDuringSend };
const WEIGHTS: Record<keyof typeof KINDS, number> = { addWhileMoved: 20, deleteOfEdited: 15, deleteAfterLostSave: 15, lostListAnswer: 15, restoreAfterLostList: 12, undoneAdd: 10, earlyRestore: 13, deleteDuringSend: 10 };
const TALLY: Record<keyof typeof KINDS, keyof ListTallies> = {
  addWhileMoved: 'addsWhileMoved', deleteOfEdited: 'deletesOfEdited', deleteAfterLostSave: 'deletesAfterLostSave', lostListAnswer: 'lostListAnswers',
  restoreAfterLostList: 'restoresAfterLostList', undoneAdd: 'undoneAdds', earlyRestore: 'earlyRestores', deleteDuringSend: 'deletesDuringSend',
};

/** The two devices, `d` first. */
export function twoDevices(run: Run, d: Device = anyDevice(run)): [Device, Device] {
  const { A, B } = run.world.devices;
  return d === A ? [A, B] : [B, A];
}

/** Two devices' changes of one book's chapters meet, and a settle follows. */
export async function stepList(run: Run, o: ListStep = {}): Promise<void> {
  const kind = o.kind ?? run.rng.weighted(WEIGHTS);
  const [d, other] = twoDevices(run, o.d);
  const book = o.book ?? run.rng.pick(BOOKS);
  await endStuck(run);
  say(run, `the chapters of ${book}, ${kind}, ${d.name} first`);
  if (!await restWithBook(run, d, book)) return;
  if (await KINDS[kind](run, { d, other, book, o })) run.events[TALLY[kind]] += 1;
  await settle(run);
}
