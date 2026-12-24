// The steps about what goes wrong in one window by itself, or as the other device's writing comes
// in: words typed and not saved when the window looks at the disk or closes, a chapter file that
// another program holds as the book opens, a save the disk refuses in the middle of an action,
// and an action undone and done again.
import { chapterPath, parseBook } from './books.ts';
import { lockFile, unreadable, type LockCode } from './device-disk.ts';
import type { ListTallies } from './list-tallies.ts';
import { wordsIn } from './oracle.ts';
import { detail, fileOf, mintFor, readText, say, type Run } from './run.ts';
import { settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { addChapter, listOf, restWithBook, tick, twoDevices, type BookId } from './steps-list.ts';
import { acts, opened, takesBack, types, writes, type Does } from './steps-undo.ts';
import { closes } from './window-leave.ts';
import { look, pageOf, reopen, savePlace, typeAhead, type Win } from './window.ts';
import type { Device } from './world.ts';

export interface TroubleStep {
  kind?: keyof typeof KINDS;
  d?: Device;
  book?: BookId;
  /** False leaves out what goes wrong, and nothing else. */
  meets?: boolean;
  does?: Does;
  /** For a save refused: which file, and whether the action is undone while it is refused, or before. */
  file?: 'list' | 'page' | 'darlings';
  undoes?: boolean;
  /** The writer types on after that, before anything is drawn again. */
  typesOn?: boolean;
  code?: LockCode;
}
interface Trouble { d: Device; other: Device; book: BookId; o: TroubleStep; meets: boolean }

const lastOf = (w: Win) => w.meta.chapterOrder.at(-1)!;

/** The writer types a paragraph, and no save has come yet; the word. */
export function typesAhead(w: Win, id: string): string {
  const word = mintFor(w.run, w.d.name)();
  detail(w.run, `${w.d.name} types ${word} in ${id}, not saved yet`);
  typeAhead(w, id, `${pageOf(w, id)}<p>${word}</p>`);
  w.run.events.windowAhead += 1;
  return word;
}

/** Both devices change one page: this one's words are not saved when its window looks. */
async function bothChanged(run: Run, { d, other, book, meets }: Trouble): Promise<boolean> {
  const w = await opened(run, d, book);
  const id = lastOf(w);
  if (meets) await writes(run, other, chapterPath(book, id));
  await tick(run, other);
  await tick(run, d);
  typesAhead(w, id);
  const twins = run.events.windowTwins;
  await look(w);
  await savePlace(w);
  return run.events.windowTwins > twins === meets;
}

/** The window closes with words the disk refuses. */
async function closedOver(run: Run, { d, book, o, meets }: Trouble): Promise<boolean> {
  const w = await opened(run, d, book);
  const id = lastOf(w);
  const word = typesAhead(w, id);
  const lock = meets ? lockFile(fileOf(d, chapterPath(book, id)), o.code ?? run.rng.pick(['EPERM', 'EBUSY'] as const)) : null;
  const keeps = run.events.windowKeeps;
  try { await closes(w); } finally { lock?.release(); }
  reopen(run, d, book);
  const onPage = (readText(fileOf(d, chapterPath(book, id))) ?? '').includes(word);
  return meets ? run.events.windowKeeps > keeps && !onPage : onPage;
}

/** A chapter cannot be read as the book opens; the writer goes on in the others, and a later look loads it. */
async function heldAtOpen(run: Run, { d, book, o, meets }: Trouble): Promise<boolean> {
  const was = await opened(run, d, book);
  const id = lastOf(was);
  const file = fileOf(d, chapterPath(book, id));
  const text = readText(file);
  if (meets) unreadable.add(file);
  let w: Win;
  try {
    w = reopen(run, d, book)!;
    detail(run, `${d.name} opens the book${meets ? `, and ${id} cannot be read` : ''}`);
    const [first] = w.meta.chapterOrder;
    if (first !== id) { await types(w, first); await acts(w, o.does === 'split' || run.rng.chance(0.5) ? 'split' : 'delete', first); }
    await savePlace(w);
  } finally { unreadable.delete(file); }
  const kept = w.unloaded.has(id) === meets && readText(file) === text;
  if (o.undoes ?? run.rng.chance(0.4)) { if (w.undo.length) await takesBack(w); }
  await look(w);
  return kept && !w.unloaded.size;
}

/** A chapter the other device added cannot be read as this window looks: it comes in not loaded, and a later look loads it. */
async function heldAtLook(run: Run, { d, other, book, meets }: Trouble): Promise<boolean> {
  const w = await opened(run, d, book);
  const had = new Set(w.meta.chapterOrder);
  await addChapter(run, other, book);
  await tick(run, other);
  await tick(run, d);
  const id = (parseBook(readText(fileOf(d, listOf(book))))?.chapterOrder ?? []).find((c) => !had.has(c));
  if (id === undefined) return false;
  const file = fileOf(d, chapterPath(book, id));
  const text = readText(file);
  if (meets) unreadable.add(file);
  try {
    await look(w);
    detail(run, `${d.name} looks${meets ? `, and ${id} cannot be read` : ''}`);
    await types(w, w.meta.chapterOrder.find((c) => c !== id)!);
    await savePlace(w);
  } finally { unreadable.delete(file); }
  const kept = w.unloaded.has(id) === meets && readText(file) === text;
  await look(w);
  return kept && !w.unloaded.size && pageOf(w, id) === text;
}

/** An action, or its undo, meets a file the disk goes on refusing; then the disk is well again and the app's next flush tries it. */
async function refusedSave(run: Run, { d, book, o, meets }: Trouble): Promise<boolean> {
  const w = await opened(run, d, book);
  const [first] = w.meta.chapterOrder;
  const id = lastOf(w);
  const does = o.does ?? run.rng.pick(['split', 'merge', 'delete', 'darlings'] as const);
  const undoes = o.undoes ?? run.rng.chance(0.5);
  const file = { list: listOf(book), page: chapterPath(book, first), darlings: `${book}/darlings.json` }[o.file ?? run.rng.pick(['list', 'page', 'darlings'] as const)];
  if (undoes) await acts(w, does, id);
  const lock = meets ? lockFile(fileOf(d, file), o.code ?? run.rng.pick(['EPERM', 'EBUSY'] as const)) : null;
  if (lock) detail(run, `${d.name}'s disk refuses ${file}`);
  try { await (undoes ? takesBack(w) : acts(w, does, id)); } finally { lock?.release(); }
  if (o.typesOn ?? run.rng.chance(0.4)) typesAhead(w, first);
  await savePlace(w);
  detail(run, `${d.name} saves what it still owes`);
  await look(w);
  return !meets || lock!.stopped() > 0;
}

/** An action is undone and done again, with a send of each on the way. */
async function redone(run: Run, { d, book, o, meets }: Trouble): Promise<boolean> {
  const w = await opened(run, d, book);
  await acts(w, o.does ?? run.rng.pick(['split', 'merge', 'delete', 'darlings'] as const), lastOf(w));
  const after = w.meta.chapterOrder.join();
  const send = () => (run.rng.chance(0.5) ? tick(run, d) : d.sync.push());
  await send();
  await takesBack(w);
  await send();
  if (!meets) return true;
  await takesBack(w, true);
  await send();
  return w.meta.chapterOrder.join() === after;
}

const KINDS = { bothChanged, closedOver, heldAtOpen, heldAtLook, refusedSave, redone };
const TALLY: Record<keyof typeof KINDS, keyof ListTallies> = { bothChanged: 'pagesBothChanged', closedOver: 'closedOverRefusals', heldAtOpen: 'heldAtOpen', heldAtLook: 'heldAtLook', refusedSave: 'refusedActions', redone: 'redone' };
/** The words of a chapter as a device's file has them. */
export const wordsOn = (d: Device, book: string, id: string): string[] => wordsIn(readText(fileOf(d, chapterPath(book, id))) ?? '');

export async function stepTrouble(run: Run, o: TroubleStep = {}): Promise<void> {
  const kind = o.kind ?? run.rng.weighted({ bothChanged: 20, closedOver: 15, heldAtOpen: 20, heldAtLook: 12, refusedSave: 30, redone: 15 });
  const [d, other] = twoDevices(run, o.d);
  const book = o.book ?? run.rng.pick(['book-a', 'book-b'] as const);
  await endStuck(run);
  say(run, `${kind} in ${d.name}'s window on ${book}`);
  if (!await restWithBook(run, d, book)) return;
  if (await KINDS[kind](run, { d, other, book, o, meets: o.meets ?? true })) run.events[TALLY[kind]] += 1;
  await settle(run);
}
