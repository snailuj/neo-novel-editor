// The steps about a thing that fails and is tried again: a list beside a book, or library.json,
// that the device's own disk refuses once; a save that lands with its answer lost and then fails
// twice more, so the engine gives it up for newer text (src/store/sync/engine.ts GIVE_UP_AFTER);
// and the first fetch of a chapter the other device made, while this window shows it empty.
import type { LibraryRecord } from '../../../src/store/types.ts';
import { chapterPath } from './books.ts';
import { jsonText } from './content.ts';
import { failOnce, type OnceAt, type OnceCode } from './device-disk.ts';
import type { ListTallies } from './list-tallies.ts';
import { note, wordsIn } from './oracle.ts';
import { changeOn, detail, fileOf, mintFor, say, type Run } from './run.ts';
import { settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { listOf, restWithBook, tick, twoDevices, type BookId } from './steps-list.ts';
import { acts, opened, refuses, splits, types } from './steps-undo.ts';
import { deleteChapter, footnoteOut, introduce, look, mergeUp, savePlace, stick, undo, windowOn, type Win } from './window.ts';
import type { Device } from './world.ts';

export interface TriesStep {
  kind?: keyof typeof KINDS;
  d?: Device;
  book?: BookId;
  /** False leaves the fault out, and nothing else. */
  fails?: boolean;
  /** For a list refused by the disk. */
  file?: SideFile;
  at?: OnceAt;
  code?: OnceCode;
  /** The writer adds to the list again before it is tried again. */
  further?: boolean;
  /** For a save given up: what the writer does then, and whether the writer types on first. */
  then?: Then;
  typed?: boolean;
  /** How many tries fail; three make the engine give up. */
  tries?: number;
  /** How the tries after the first fail; not 429. */
  how?: Exclude<Fail, 429>;
  /** For a first fetch: how many ticks it fails in, and what is done with the chapter shown empty. */
  ticks?: number;
  /** The other device has typed in the new chapter. */
  fresh?: boolean;
  does?: Does;
}
type SideFile = 'darlings' | 'stickies' | 'library';
type Then = 'delete' | 'merge' | 'restore';
type Does = 'delete' | 'type' | 'merge' | 'leave';
interface Meeting { d: Device; other: Device; book: BookId; o: TriesStep; fails: boolean }

const PAGE = '<html><body><h1>Not now</h1></body></html>';
const lastOf = (w: Win) => w.meta.chapterOrder.at(-1)!;

/** One entry more in the file, by the window that has it open; false when the disk refused it. */
type Adds = (w: Win) => Promise<boolean>;

const addNote: Adds = async (w) => {
  const word = mintFor(w.run, w.d.name)();
  detail(w.run, `${w.d.name} sticks ${word} to ${lastOf(w)}`);
  return stick(w, lastOf(w), word);
};
export const addDarling: Adds = async (w) => {
  const id = lastOf(w);
  const page = w.pages.get(id)!;
  // a page with no paragraph goes whole
  const at = Math.max(0, page.lastIndexOf('<p>'));
  detail(w.run, `${w.d.name} deletes the footnote ${wordsIn(page.slice(at)).join()} of ${id}, which goes to Darlings`);
  return footnoteOut(w, id, [page.slice(0, at) || '<p><br></p>', page.slice(at)]);
};
/** app/core.js writeLibrary, :293: the whole object goes down each time, and one that failed waits for the next change. */
function addToLibrary(held: LibraryRecord): Adds {
  let lib = held as Record<string, unknown>;
  return async (w) => {
    const word = mintFor(w.run, w.d.name)();
    const next = { ...lib, [`tag-${word.length}-${w.run.chapters += 1}`]: word };
    note(w.run.ledger, 'library.json', JSON.stringify(lib), JSON.stringify(next), w.d.name);
    lib = next;
    detail(w.run, `${w.d.name} adds ${word} to library.json`);
    try { await w.store.writeLibrary(next as LibraryRecord); } catch (err) {
      if (!(err instanceof Error && err.message.includes('harness: injected'))) throw err;
      detail(w.run, 'the save of library.json fails');
      return false;
    }
    return true;
  };
}

/** A list is refused once by the disk, tried again as the app does, and added to again. */
async function listRefused(run: Run, { d, book, o, fails }: Meeting): Promise<boolean> {
  const w = await opened(run, d, book);
  const file = o.file ?? run.rng.pick(['darlings', 'stickies', 'library'] as const);
  await introduce(w);
  const adds = file === 'darlings' ? addDarling : file === 'stickies' ? addNote : addToLibrary(await w.store.readLibrary());
  await adds(w);
  const at = o.at ?? run.rng.pick(['open', 'rename'] as const);
  const code = o.code ?? run.rng.pick(['ENOSPC', 'EPERM', 'EBUSY'] as const);
  const p = file === 'library' ? 'library.json' : `${book}/${file}.json`;
  const fault = fails ? failOnce(fileOf(d, p), at, code) : null;
  if (fault) detail(run, `${d.name}'s disk refuses ${p} once, ${code} at ${at}`);
  let saved = false;
  try { saved = await adds(w); } finally { fault?.release(); }
  // library.json has no other retry than the next change
  if (file === 'library' || (o.further ?? run.rng.chance(0.4))) await adds(w);
  else { await savePlace(w); detail(run, `${d.name} saves what it still owes`); }
  await tick(run, d);
  if (run.rng.chance(0.5)) { await look(w); await adds(w); }
  if (saved === fails || fault?.stopped() === 0) return false;
  run.events[({ darlings: 'refusedDarlings', stickies: 'refusedStickies', library: 'refusedLibrary' } as const)[file]] += 1;
  return true;
}

type Fail = 'lost' | 500 | 502 | 503 | 403 | 413 | 429;
const FAILS: Fail[] = ['lost', 500, 502, 503, 403, 413, 429];

/** One send of what waits, in which the save of `p` fails this way. */
async function pushFailing(run: Run, d: Device, p: string, how: Fail | 'landed'): Promise<boolean> {
  const { tally } = run.world;
  const met = () => tally.dropBefore + tally.dropAfter + tally.walled;
  const before = met();
  const silent = how === 'landed' || how === 'lost';
  d.link.online = true;
  // a wall that lets a call through still says whose failures were asked for
  d.link.wall = { path: p, answer: () => (silent ? null : { status: how, body: PAGE }) };
  if (silent) d.link.fault = { kind: how === 'landed' ? 'drop-after' : 'drop-before', after: 0, on: 'put', path: p };
  try { await d.sync.push(); } finally { d.link.fault = null; d.link.wall = null; }
  const struck = met() > before;
  const said = how === 'landed' ? 'it lands and the answer is lost' : how === 'lost' ? 'the request is lost' : `refused with ${how}`;
  detail(run, `${d.name} sends ${p}: ${struck ? said : 'no such call'}`);
  return struck;
}

/** The save of `p` fails `times` times more; false when one of them met no fault. */
async function failsAgain(run: Run, d: Device, p: string, times: number, given?: Fail): Promise<boolean> {
  let struck = true;
  for (let n = 0; n < times;) {
    const how = given ?? run.rng.pick(FAILS);
    struck = await pushFailing(run, d, p, how) && struck;
    // a 429 is about the device, not the file, so the engine does not count it as this save's
    if (how !== 429) n += 1;
  }
  return struck;
}

/** The device has the list as it is on the server, and saves it with a note of its own. */
async function savesList(run: Run, d: Device, book: BookId): Promise<void> {
  await tick(run, d);
  detail(run, `${d.name}: ${await changeOn(run, d, listOf(book), (before, mint) => ({ name: 'set a note', after: jsonText({ ...JSON.parse(before!) as object, note: mint() }) }))}`);
  await tick(run, d);
}

/** A save lands unanswered and fails twice more; the writer types on, and then the chapter goes or comes back. */
async function saveGivenUp(run: Run, { d, other, book, o, fails }: Meeting): Promise<boolean> {
  const w = await opened(run, d, book);
  const then = o.then ?? run.rng.pick(['delete', 'merge', 'restore'] as const);
  const id = lastOf(w);
  const p = then === 'restore' ? listOf(book) : chapterPath(book, id);
  if (then === 'restore') { await deleteChapter(w, id); detail(run, `${d.name} deletes ${id}`); } else await types(w, id);
  let struck = !fails || await pushFailing(run, d, p, 'landed');
  if (then === 'restore') await savesList(run, other, book);
  if (fails) struck = await failsAgain(run, d, p, (o.tries ?? 3) - 1, o.how) && struck;
  if (o.typed ?? run.rng.chance(0.6)) await types(w, then === 'restore' ? w.meta.chapterOrder[0] : id);
  detail(run, `${d.name} ${{ delete: 'deletes it', merge: 'runs it into the chapter above', restore: 'puts it back' }[then]}`);
  if (then === 'restore') await undo(w); else await (then === 'delete' ? deleteChapter : mergeUp)(w, id);
  await tick(run, d);
  if (struck) run.events[({ delete: 'givenUpThenDelete', merge: 'givenUpThenMerge', restore: 'givenUpThenRestore' } as const)[then]] += 1;
  return struck;
}

const DID = { delete: 'emptyThenDelete', type: 'emptyThenType', merge: 'emptyThenMerge', leave: 'emptyThenLeave' } as const;
const REFUSED = { delete: 'refusedDelete', type: 'refusedType', merge: 'refusedMerge', leave: 'emptyThenLeave' } as const;
/** The other device splits a chapter, and this one has the list and not the new chapter's file. */
async function firstFetchFails(run: Run, { d, other, book, o, fails }: Meeting): Promise<boolean> {
  const theirs = await opened(run, other, book);
  const made = await splits(theirs, lastOf(theirs));
  // without this the page as it was before the split holds every word, and a look puts that in Darlings
  if (o.fresh ?? run.rng.chance(0.8)) await types(theirs, made);
  const p = chapterPath(book, made);
  // open since before the split: a window that opens on a list naming a chapter with no file refuses to delete it
  const w = windowOn(run, d, book)!;
  await look(w);
  await tick(run, other);
  const met = run.world.tally.walled;
  const status = run.rng.pick([403, 500, 503] as const);
  if (fails) d.link.wall = { path: p, on: 'get', answer: () => ({ status, body: PAGE }) };
  const does = o.does ?? run.rng.weighted({ delete: 35, type: 20, merge: 25, leave: 20 });
  let did: boolean;
  try {
    const ticks = o.ticks ?? run.rng.pick([1, 1, 4] as const);
    for (let n = 0; n < ticks; n += 1) { await tick(run, d); if (fails) detail(run, `its fetch of ${p} fails, ${status}`); }
    await look(w);
    if (!w.meta.chapterOrder.includes(made)) { detail(run, `${d.name} has not heard of ${made}`); return false; }
    did = await withEmpty(w, made, does);
    if (ticks > 1) await tick(run, d);
  } finally { d.link.wall = null; }
  await tick(run, d);
  if (fails && run.world.tally.walled === met) return false;
  run.events[(did ? DID : REFUSED)[does]] += 1;
  return true;
}
/** What the writer does with the chapter; false when the app refuses it. */
async function withEmpty(w: Win, id: string, does: Does): Promise<boolean> {
  const { run, d } = w;
  detail(run, `${d.name} shows ${id} ${wordsIn(w.pages.get(id) ?? '').length ? 'with its words' : 'empty'}`);
  if (does === 'leave') return true;
  if (does !== 'type') return acts(w, does, id);
  if (await refuses(w, `type in ${id}`, [id])) return false;
  await types(w, id);
  return true;
}

const KINDS = { listRefused, saveGivenUp, firstFetchFails };
const TALLY: Record<keyof typeof KINDS, keyof ListTallies> = { listRefused: 'listsRefused', saveGivenUp: 'savesGivenUp', firstFetchFails: 'firstFetchFails' };

export async function stepTries(run: Run, o: TriesStep = {}): Promise<void> {
  const kind = o.kind ?? run.rng.weighted({ listRefused: 30, saveGivenUp: 35, firstFetchFails: 35 });
  const [d, other] = twoDevices(run, o.d);
  const book = o.book ?? run.rng.pick(['book-a', 'book-b'] as const);
  await endStuck(run);
  say(run, `${kind} on ${d.name}, ${book}`);
  if (!await restWithBook(run, d, book)) return;
  if (await KINDS[kind](run, { d, other, book, o, fails: o.fails ?? true })) run.events[TALLY[kind]] += 1;
  await settle(run);
}
