// The two lists beside a book, as its open window keeps them: Darlings and sticky notes. The
// window holds each whole, writes it whole, and keeps a write that failed until the next flush,
// which writes it again (app/cards.js writeSidecar, and flushSidecars, called from
// app/saving.js flushAllSaves, on a blur and every twenty seconds).
import path from 'node:path';
import { outOfDarlings, putAside } from './aside.ts';
import { readText } from './books.ts';
import { isInjected } from './device-disk.ts';
import { note, wordsIn } from './oracle.ts';
import { detail } from './run.ts';
import { listWritten, type Item } from './thrown.ts';
import { afresh, introduce, type Win } from './window.ts';
import type { Device } from './world.ts';

export const SIDES = ['stickies', 'darlings'] as const;
export type SideName = (typeof SIDES)[number];
export interface Entry { id?: string; html?: string; text?: string; chapterId?: string | null; [key: string]: unknown }
/** `base`: the list as JSON when the window last read or wrote it. `pending`: a write of it is owed. */
export interface Side { now: Entry[]; base: string; pending: boolean }
export type Sides = Record<SideName, Side>;
/** Both lists as they stood at some moment. */
export type Lists = Record<SideName, Entry[]>;

export const sidePath = (book: string, name: SideName) => `${book}/${name}.json`;
export const copyList = (list: Entry[]): Entry[] => structuredClone(list);
export const listsOf = ({ sides }: Win): Lists => ({ stickies: copyList(sides.stickies.now), darlings: copyList(sides.darlings.now) });

function readList(d: Device, book: string, name: SideName): Entry[] {
  try {
    const list = JSON.parse(readText(path.join(d.root, book, `${name}.json`)) ?? '[]') as unknown;
    return Array.isArray(list) ? list as Entry[] : [];
  } catch { return []; }
}
const openSide = (now: Entry[]): Side => ({ now, base: JSON.stringify(now), pending: false });
/** Both lists as the disk has them (app/editor.js openBook). */
export const openSides = (d: Device, book: string): Sides => ({ stickies: openSide(readList(d, book, 'stickies')), darlings: openSide(readList(d, book, 'darlings')) });

export const keyOfEntry = (e: Entry): string => e.id || JSON.stringify(e);
/** The entries of a list's text, for the ledger; none when it is no list. */
export function itemsIn(text: string): Item[] {
  try {
    const list = JSON.parse(text) as unknown;
    return Array.isArray(list) ? (list as Entry[]).map((e) => ({ key: keyOfEntry(e), text: JSON.stringify(e) })) : [];
  } catch { return []; }
}
/** app/cards.js mergeSidecar: what either side added stays, what either took out goes, and an entry both have is the local one. */
export function mergeSidecar(base: Entry[], local: Entry[], remote: Entry[], newestFirst: boolean): Entry[] {
  const key = (e: Entry) => e.id || JSON.stringify(e);
  const B = new Map(base.map((e) => [key(e), JSON.stringify(e)]));
  const L = new Set(local.map(key));
  const R = new Set(remote.map(key));
  const out = local.filter((e) => R.has(key(e)) || !B.has(key(e)) || B.get(key(e)) !== JSON.stringify(e));
  const added = remote.filter((e) => !L.has(key(e)) && !B.has(key(e)));
  return newestFirst ? [...added, ...out] : [...out, ...added];
}

/** What the ledger hears once Darlings are on the disk: the entries this window took out of them, or changed. */
function darlingsWritten(w: Win, before: Item[], after: Item[]): void {
  listWritten(w.run.thrown, sidePath(w.book, 'darlings'), w.d.name, before, after);
  const stay = new Set(after.map(({ key }) => key));
  for (const { key } of before) if (!stay.has(key)) outOfDarlings(w.run.ledger, w.run.aside, key);
}
/** The list goes to the disk. A write the disk refuses is logged and stays owed; false then. */
export async function writeSide(w: Win, name: SideName): Promise<boolean> {
  const side = w.sides[name];
  const json = JSON.stringify(side.now);
  side.pending = true;
  await introduce(w);
  try { await w.store.writeJSON(w.book, name, JSON.parse(json) as never); } catch (err) {
    if (!isInjected(err)) throw err;
    detail(w.run, `the save of ${name} fails (${(err as Error & { code?: string }).code})`);
    return false;
  }
  side.pending = false;
  if (name === 'darlings') darlingsWritten(w, itemsIn(side.base), itemsIn(json));
  side.base = json;
  for (const word of wordsIn(json)) w.fresh.delete(word);
  return true;
}

/** Every write still owed is tried again. */
export async function flushSides(w: Win): Promise<void> {
  for (const name of SIDES) if (w.sides[name].pending) await writeSide(w, name);
}

/** What a look finds of the lists; one whose write is owed is not read. */
export async function readSides(w: Win): Promise<Partial<Lists>> {
  const found: Partial<Lists> = {};
  for (const name of SIDES) {
    if (w.sides[name].pending) continue;
    const list = await w.store.readJSON(w.book, name, null) as Entry[] | null;
    if (Array.isArray(list)) found[name] = list;
  }
  return found;
}

/** app/saving.js lookAtDisk: the lists found are taken in, and what was changed here goes with them. */
export async function takeInSides(w: Win, found: Partial<Lists>): Promise<void> {
  for (const name of SIDES) {
    const [side, remote] = [w.sides[name], found[name]];
    const json = JSON.stringify(remote);
    if (!remote || side.pending || json === side.base) continue;
    undoTakesIn(w, name, JSON.parse(side.base) as Entry[], remote);
    side.now = JSON.stringify(side.now) === side.base ? copyList(remote) : mergeSidecar(JSON.parse(side.base) as Entry[], side.now, remote, name === 'darlings');
    side.base = json;
    if (JSON.stringify(side.now) !== json) await writeSide(w, name);
  }
}

/** This entry goes in Darlings by what this window does, beside the ones that hold `there`. */
export function setAside(w: Win, entry: Entry, there: Entry[]): void {
  putAside(w.run.ledger, w.run.aside, w.d.name, { key: keyOfEntry(entry), html: JSON.stringify(entry) }, new Set(wordsIn(JSON.stringify(there))));
}

/** Entries that hold these pages go on top of Darlings, unwritten. A word there already now stands there once more. */
export function toDarlings(w: Win, pages: string[]): void {
  const entries = pages.map((html) => {
    w.run.chapters += 1;
    return { id: `d-${w.run.chapters}`, html };
  });
  for (const e of entries) setAside(w, e, w.sides.darlings.now);
  w.sides.darlings.now.unshift(...entries);
}

/** The writer changes the sticky notes, whether or not the disk takes it. */
export async function setStickies(w: Win, list: Entry[]): Promise<boolean> {
  const side = w.sides.stickies;
  note(w.run.ledger, sidePath(w.book, 'stickies'), JSON.stringify(side.now), JSON.stringify(list), w.d.name);
  side.now = list;
  return writeSide(w, 'stickies');
}

/** Darlings and stickies of a chapter run into another go with it (app/typing.js chapterStartBackspace). */
export async function repoint(w: Win, from: string, to: string): Promise<void> {
  for (const name of SIDES) {
    for (const e of w.sides[name].now) if (e.chapterId === from) e.chapterId = to;
    await writeSide(w, name);
  }
}

/** The notes an undo leaves: `after` is what its action left, `was` what stood before it. Returns the words of the notes it put back. `taken`: the Darlings that go with it once the chapters have their words. */
export function undoNotes(w: Win, after: Lists, was: Lists, taken: Set<string>): string[] {
  const side = w.sides.stickies;
  const before = wordsIn(JSON.stringify(side.now));
  side.now = mergeSidecar(after.stickies, was.stickies, side.now, false);
  const has = wordsIn(JSON.stringify(side.now));
  const back = [...new Set(has)].filter((x) => !before.includes(x));
  if (back.length) note(w.run.ledger, sidePath(w.book, 'stickies'), null, back.join(' '), w.d.name, true);
  const say = (x: string, name: SideName) => w.run.unseen.set(x, `an undo in ${w.d.name}'s window took it out of ${name} at step ${w.run.steps.length}`);
  for (const x of before) if (!has.includes(x)) say(x, 'stickies');
  const stays = new Set(wordsIn(JSON.stringify(w.sides.darlings.now.filter((e) => !taken.has(keyOfEntry(e))))));
  for (const x of w.sides.darlings.now.filter((e) => taken.has(keyOfEntry(e))).flatMap((e) => wordsIn(JSON.stringify(e)))) {
    if (!stays.has(x)) say(x, 'darlings');
  }
  return back;
}

/** app/undo.js undoTakesInList: what the other device added or took out is so in every step here too; an entry it changed ends undo. */
function undoTakesIn(w: Win, name: SideName, was: Entry[], now: Entry[]): void {
  const before = new Map(was.map((e) => [keyOfEntry(e), JSON.stringify(e)]));
  if (now.some((e) => before.has(keyOfEntry(e)) && before.get(keyOfEntry(e)) !== JSON.stringify(e))) { afresh(w); return; }
  for (const snap of [...w.undo, ...w.redo]) for (const lists of [snap.lists, snap.after?.lists]) if (lists) lists[name] = mergeSidecar(was, lists[name], now, name === 'darlings');
}
