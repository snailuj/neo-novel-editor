// The steps about a device that stops before its index is saved, with something only the index
// knew: that a chapter outlived a delete, that a pulled file never reached the disk, or that a
// copy's delete waits for the file that took its words.
import { createFsStore } from '../../../src/store/fs-store.ts';
import { createSyncedStore, type SyncedStore } from '../../../src/store/synced-store.ts';
import { BOOKS } from './books.ts';
import { editUnit, paragraphUnits } from './content.ts';
import { lockFile, type LockCode } from './device-disk.ts';
import { wrote } from './gone.ts';
import type { ListTallies } from './list-tallies.ts';
import { note, wordsIn } from './oracle.ts';
import { changeOn, crash, detail, fileOf, mintFor, runTick, say, type Run } from './run.ts';
import { settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { deleteChapter, restWithBook, sharedBook, tick, twoDevices, typeIn, type BookId } from './steps-list.ts';
import { sharedPage } from './steps-words.ts';
import type { Device } from './world.ts';

export interface CrashStep {
  kind?: keyof typeof KINDS;
  /** The device that stops. */
  d?: Device;
  book?: BookId;
  /** For an outlived delete: the edit is this device's and goes up again, or the delete is and the edit comes back. */
  outlived?: 'my-edit' | 'their-edit';
  code?: LockCode;
  /** False leaves the stop out, and nothing else. */
  stops?: boolean;
}
const WIKI = 'wiki/Harbour.html';
interface Meeting { d: Device; other: Device; book: BookId; o: CrashStep }

/** `d` stops with its index as last saved. */
function stop(run: Run, d: Device, stops = true): void {
  if (!stops) return;
  say(run, `${d.name} stops before its index is saved, and restarts`);
  crash(run, d);
}

/** One device's edit of a chapter outlives the other's delete, and `d` stops as soon as it has seen to that. */
async function outlivedDelete(run: Run, { d, other, book, o }: Meeting): Promise<boolean> {
  const mine = (o.outlived ?? run.rng.pick(['my-edit', 'their-edit'] as const)) === 'my-edit';
  const p = run.rng.pick(await sharedBook(run, d, book, 2));
  d.sync.saveIndex();
  d.link.online = false;
  other.link.online = true;
  if (mine) {
    await deleteChapter(run, other, p);
    await typeIn(run, d, p, 0);
  } else {
    await typeIn(run, other, p, 0);
    await deleteChapter(run, d, p);
    // sent after the delete: while something waits, the index is not saved with the emptied journal
    await changeOn(run, d, WIKI, (before, mint) => ({ name: 'new paragraph', after: `${before ?? ''}<p>${mint()}</p>` }));
  }
  await tick(run, other);
  d.link.online = true;
  say(run, `${d.name} tick, and it stops once ${mine ? 'the chapter has gone up again' : `the next file, ${WIKI}, has gone up`}`);
  const crashes = run.events.crashes;
  // the first send of the chapter is refused, as it is gone; the second makes it again
  if (o.stops !== false) d.link.fault = mine ? { kind: 'crash-after', after: 1, on: 'put', path: p } : { kind: 'crash-after', after: 0, on: 'put', path: WIKI };
  await runTick(run, d, false);
  return o.stops === false || run.events.crashes > crashes;
}

/** `d`'s save is refused, the server's copy cannot be written over its locked file, the writer types on, and it stops. */
async function lockedCopy(run: Run, { d, other, book, o }: Meeting): Promise<boolean> {
  const p = `${book}/chapters/c1.html`;
  const at = run.rng.pick(paragraphUnits(p, await sharedPage(run, d, p, 2)));
  d.link.online = false;
  await typeIn(run, other, p, at);
  await tick(run, other);
  await typeIn(run, d, p, at);
  d.sync.saveIndex();
  const lock = lockFile(fileOf(d, p), o.code ?? run.rng.pick(['EPERM', 'EBUSY'] as const));
  d.link.online = true;
  say(run, `${d.name} tick with ${p} locked`);
  try { await runTick(run, d, false); } finally { lock.release(); }
  detail(run, `${lock.stopped()} writes stopped`);
  await typeIn(run, d, p, at);
  stop(run, d, o.stops);
  await tick(run, d);
  return lock.stopped() > 0;
}

const windowOf = (run: Run, d: Device): SyncedStore => createSyncedStore(createFsStore({
  root: d.root,
  // the store's own line on each copy it keeps and removes
  log: (source, said) => { if (!source.includes('unsaved')) run.world.problems.push(`device ${d.name} store logged ${source}: ${String(said)}`); },
}), d.sync);

/** The words a window could not save go to Unsaved/; its later save takes them over, clashes, and `d` stops. */
async function unsavedCopy(run: Run, { d, other, book, o }: Meeting): Promise<boolean> {
  const p = `${book}/chapters/c1.html`;
  const seen = await sharedPage(run, d, p, 2);
  const at = run.rng.pick(paragraphUnits(p, seen));
  const mine = editUnit(run.rng, p, seen, at, 'append', mintFor(run, d.name)).after!;
  const words = wordsIn(mine).filter((w) => !wordsIn(seen).includes(w));
  note(run.ledger, p, seen, mine, d.name);
  wrote(run.gone, p, d.name, 'edit');
  const window = windowOf(run, d);
  await window.keepUnsaved(book, 'c1', mine);
  detail(run, `${d.name} keeps ${words.join(',')} in Unsaved/`);
  await tick(run, d);
  d.sync.saveIndex();
  const held = [...(await run.world.serverFiles())].some(([at, bytes]) => at.startsWith('Unsaved/') && bytes.includes(words[0]));
  await typeIn(run, other, p, at);
  await tick(run, other);
  await window.writeChapter(book, 'c1', mine, seen);
  detail(run, `${d.name} saves them in the chapter`);
  stop(run, d, o.stops);
  const refused = run.world.tally.stale;
  await tick(run, d);
  await settle(run);
  const server = [...(await run.world.serverFiles()).values()].flatMap((b) => wordsIn(b.toString('utf8')));
  // the server keeps the copy for good when the save that took its words ends in a clash
  const gone = words.filter((w) => !server.includes(w));
  if (gone.length) run.found.violations.push(`Unsaved-Copy-Gone step ${run.steps.length}: ${gone.join(',')}, kept in Unsaved/ by ${d.name}, on the server nowhere`);
  return held && run.world.tally.stale > refused;
}

const KINDS = { outlivedDelete, lockedCopy, unsavedCopy };
const TALLY: Record<keyof typeof KINDS, keyof ListTallies> = {
  outlivedDelete: 'crashesAfterOutlivedDelete', lockedCopy: 'crashesWithLockedCopy', unsavedCopy: 'crashesWithUnsavedCopy',
};

export async function stepStop(run: Run, o: CrashStep = {}): Promise<void> {
  const kind = o.kind ?? run.rng.weighted({ outlivedDelete: 40, lockedCopy: 40, unsavedCopy: 20 });
  const [d, other] = twoDevices(run, o.d);
  const book = o.book ?? run.rng.pick(BOOKS);
  await endStuck(run);
  say(run, `${d.name} stops before its index is saved, ${kind} in ${book}`);
  if (!await restWithBook(run, d, book)) return;
  if (await KINDS[kind](run, { d, other, book, o })) run.events[TALLY[kind]] += 1;
  await settle(run);
}
