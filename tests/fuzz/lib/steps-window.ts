// The steps about the app's open window: it saves what it holds, however old, splits a chapter,
// runs one into the chapter above, deletes one, and takes any of that back, soon or long after.
// And the step that lets time pass on the devices.
import { BOOKS, chapterPath } from './books.ts';
import { halves } from './content.ts';
import type { ListTallies } from './list-tallies.ts';
import { wordsIn } from './oracle.ts';
import { anyDevice, changeOn, detail, mintFor, say, type Run } from './run.ts';
import { LONG_WAIT_MS, rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { addChapter, deleteChapter as deleteOn, listOf, restWithBook, sharedBook, tick, twoDevices, type BookId } from './steps-list.ts';
import { chaptersIn, closeWindow, deleteChapter, deleteToDarlings, look, mergeUp, pageOf, reopen, savePlace, split, typeIn, windowOn, type Snap, type Win } from './window.ts';
import { takesBack } from './steps-undo.ts';
import type { Device } from './world.ts';

type Act = 'save' | 'look' | 'type' | 'split' | 'merge' | 'delete' | 'darlings' | 'undo' | 'redo';

/** The chapters with a page above them, so they can run into it: one not loaded takes nothing in (app/typing.js chapterStartBackspace). */
const below = (w: Win) => chaptersIn(w).filter((id) => {
  const at = w.meta.chapterOrder.indexOf(id);
  return at > 0 && !w.unloaded.has(w.meta.chapterOrder[at - 1]);
});
const roomToSplit = (w: Win) => chaptersIn(w).filter((id) => halves(w.run.rng, pageOf(w, id)) !== null);

async function typing(w: Win, id: string): Promise<void> {
  const mint = mintFor(w.run, w.d.name);
  const html = `${pageOf(w, id)}<p>${mint()} ${mint()}</p>`;
  await typeIn(w, id, html);
  detail(w.run, `${w.d.name} types ${wordsIn(html).slice(-2).join()} in ${id}`);
}

const ACTS: Record<Act, (w: Win) => Promise<void>> = {
  async save(w) { detail(w.run, `${w.d.name} saves the book as it holds it: ${w.meta.chapterOrder.join()}${await savePlace(w) ? '' : ', and the store holds it back'}`); },
  async look(w) { await look(w); detail(w.run, `${w.d.name} looks at the disk and holds ${w.meta.chapterOrder.join()}`); },
  type: (w) => typing(w, w.run.rng.pick(chaptersIn(w))),
  async split(w) {
    const id = w.run.rng.pick(roomToSplit(w));
    const parts = halves(w.run.rng, pageOf(w, id))!;
    detail(w.run, `${w.d.name} splits ${id} before ${wordsIn(parts[1])[0]}, making ${await split(w, id, parts)}`);
  },
  async merge(w) {
    const id = w.run.rng.pick(below(w));
    detail(w.run, `${w.d.name} runs ${id} into the chapter above it, of ${w.meta.chapterOrder.join()}`);
    await mergeUp(w, id);
  },
  async delete(w) {
    const id = w.run.rng.pick(chaptersIn(w));
    detail(w.run, `${w.d.name} deletes ${id}`);
    await deleteChapter(w, id);
  },
  async darlings(w) {
    const id = w.run.rng.pick(chaptersIn(w));
    detail(w.run, `${w.d.name} deletes ${id}, its words to Darlings`);
    await deleteToDarlings(w, id);
  },
  async redo(w) { await takesBack(w, true); },
  async undo(w) { await takesBack(w); },
};

/** What the window can do: only what there is a chapter for. */
const doable = (w: Win): Record<Act, number> => {
  const some = chaptersIn(w).length > 0;
  return {
    save: 20, look: 14, type: some ? 14 : 0, split: roomToSplit(w).length ? 16 : 0,
    merge: below(w).length ? 9 : 0, delete: some ? 6 : 0, darlings: some ? 6 : 0,
    undo: w.undo.length ? 21 : 0, redo: w.redo.length ? 21 : 0,
  };
};
/** An undo and a redo count themselves, as each may give up. */
const TALLY: Record<Exclude<Act, 'undo' | 'redo'>, keyof ListTallies> = {
  save: 'windowSaves', look: 'windowLooks', type: 'windowTyping', split: 'windowSplits', merge: 'windowMerges', delete: 'windowDeletes', darlings: 'windowDarlings',
};

async function act(w: Win, how: Act): Promise<void> {
  await ACTS[how](w);
  if (how !== 'undo' && how !== 'redo') w.run.events[TALLY[how]] += 1;
}

/** The send a second after a write (engine nudge): the files go, and nothing is pulled. */
async function nudge(run: Run, d: Device): Promise<void> {
  detail(run, `${d.name} sends`);
  await d.sync.push();
}

export interface WindowStep { d?: Device; book?: BookId; how?: Act }

/** One thing done in a window, which may be holding an old copy of the book. */
export async function stepWindow(run: Run, o: WindowStep = {}): Promise<void> {
  const d = o.d ?? anyDevice(run);
  const book = o.book ?? run.rng.pick(BOOKS);
  say(run, `${d.name}'s window on ${book}`);
  const w = windowOn(run, d, book);
  if (!w) { detail(run, 'there is no list to open it by'); return; }
  await act(w, o.how ?? run.rng.weighted(doable(w)));
  if (d.link.online && run.rng.chance(0.5)) await nudge(run, d);
}

/** Time passes on the devices: seconds, or more than a chapter may wait in no list. */
export function stepTime(run: Run): void {
  const ms = run.rng.chance(0.6) ? 1000 * (1 + run.rng.int(50)) : LONG_WAIT_MS + 60_000 * run.rng.int(20);
  say(run, `${ms / 1000} seconds pass`);
  run.world.passTime(ms);
  run.events.waits += 1;
}

export interface StaleStep {
  kind?: keyof typeof KINDS;
  /** The device whose window it is. */
  d?: Device;
  book?: BookId;
  /** For an undo: whether more than ten minutes pass before it, and after it. */
  wait?: 'short' | 'long';
  /** For a stale save: the device has the other's change, or only its own sends have gone between two saves. */
  pulled?: boolean;
  /** For a stale save: the app is closed right after it, before its window looks at the disk. */
  closes?: boolean;
  /** For an undo: the writer types in the chapter first. */
  typed?: boolean;
}
interface Meeting { d: Device; other: Device; book: BookId; o: StaleStep }

/** `d`'s window, opened on two chapters at least that both devices have. */
async function shared(run: Run, { d, book }: Meeting): Promise<Win> {
  for (const p of await sharedBook(run, d, book, 2)) {
    await changeOn(run, d, p, (before, mint) => ({ name: 'two paragraphs', after: `${before}<p>${mint()}</p><p>${mint()}</p>` }));
  }
  await rest(run);
  return reopen(run, d, book)!;
}

/**
 * The other device changes the book, and this one's window saves the book as it was: once that is
 * pulled, or as the writer types on before it is.
 */
async function staleSave(run: Run, m: Meeting, theirs: (id: string) => Promise<void>): Promise<boolean> {
  const { d, other } = m;
  const w = await shared(run, m);
  const held = w.meta.chapterOrder.join();
  await theirs(run.rng.pick(chaptersIn(w)));
  await tick(run, other);
  if (m.o.pulled ?? run.rng.chance(0.5)) await tick(run, d);
  else { await act(w, 'save'); await nudge(run, d); }
  const stale = w.meta.chapterOrder.join() === held && windowOn(run, d, m.book) === w;
  await act(w, 'save');
  if (m.o.closes ?? run.rng.chance(0.3)) { closeWindow(run, d, m.book); detail(run, `${d.name} closes the book`); }
  await tick(run, d);
  return stale;
}
const staleAfterDelete = (run: Run, m: Meeting) => staleSave(run, m, (id) => deleteOn(run, m.other, chapterPath(m.book, id)));
const staleAfterAdd = (run: Run, m: Meeting) => staleSave(run, m, async () => { await addChapter(run, m.other, m.book); });
const staleAfterEdit = (run: Run, m: Meeting) => staleSave(run, m, async () => {
  detail(run, `${m.other.name}: ${await changeOn(run, m.other, listOf(m.book), (before, mint) => ({ name: 'set a note', after: `${JSON.stringify({ ...JSON.parse(before!) as object, note: mint() }, null, 2)}\n` }))}`);
});

/** The window does a thing and takes it back, with a pull between and time passing before and after. */
async function undone(run: Run, m: Meeting, how: Exclude<Snap['label'], 'move' | 'throw'>): Promise<boolean> {
  const w = await shared(run, m);
  await act(w, how);
  await tick(run, m.d);
  await tick(run, m.other);
  const long = (m.o.wait ?? run.rng.pick(['short', 'long'] as const)) === 'long';
  run.world.passTime(long ? LONG_WAIT_MS : 60_000);
  detail(run, long ? 'eleven minutes pass' : 'a minute passes');
  await tick(run, m.d);
  if (m.o.typed ?? run.rng.chance(0.3)) await act(w, 'type');
  if (!w.undo.length) { detail(run, 'the window let go of its history'); return false; }
  const went = await takesBack(w);
  await tick(run, m.d);
  return went;
}
const undoSplit = (run: Run, m: Meeting) => undone(run, m, 'split');
const undoMerge = (run: Run, m: Meeting) => undone(run, m, 'merge');
const undoDelete = (run: Run, m: Meeting) => undone(run, m, 'delete');

const KINDS = { staleAfterDelete, staleAfterAdd, staleAfterEdit, undoSplit, undoMerge, undoDelete };
const WEIGHTS: Record<keyof typeof KINDS, number> = { staleAfterDelete: 18, staleAfterAdd: 18, staleAfterEdit: 22, undoSplit: 20, undoMerge: 18, undoDelete: 16 };
const REACHED: Record<keyof typeof KINDS, keyof ListTallies> = {
  staleAfterDelete: 'stalesAfterDelete', staleAfterAdd: 'stalesAfterAdd', staleAfterEdit: 'stalesAfterEdit', undoSplit: 'undoneSplits', undoMerge: 'undoneMerges', undoDelete: 'undoneDeletes',
};

/** A window's save or undo meets what the two devices made of the book meanwhile, and a settle follows. */
export async function stepStale(run: Run, o: StaleStep = {}): Promise<void> {
  const kind = o.kind ?? run.rng.weighted(WEIGHTS);
  const [d, other] = twoDevices(run, o.d);
  const book = o.book ?? run.rng.pick(BOOKS);
  await endStuck(run);
  say(run, `${d.name}'s window on ${book}, ${kind}`);
  if (!await restWithBook(run, d, book)) return;
  if (await KINDS[kind](run, { d, other, book, o })) run.events[REACHED[kind]] += 1;
  await settle(run);
}
