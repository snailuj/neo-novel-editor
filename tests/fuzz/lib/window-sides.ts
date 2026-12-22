// The two lists beside a book, as its open window keeps them: Darlings and sticky notes. The
// window holds each whole, writes it whole, and keeps a write that failed until the next flush,
// which writes it again (app/cards.js writeSidecar, :2755, and flushSidecars, :2767, called from
// app/saving.js flushAllSaves, :520, on a blur and every twenty seconds, :1540-1541).
import path from 'node:path';
import { readText } from './books.ts';
import { copyWords, note, wordsIn } from './oracle.ts';
import { detail } from './run.ts';
import { introduce, type Win } from './window.ts';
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
/** Both lists as the disk has them (app/editor.js openBook, :30-31 and :53-54). */
export const openSides = (d: Device, book: string): Sides => ({ stickies: openSide(readList(d, book, 'stickies')), darlings: openSide(readList(d, book, 'darlings')) });

/** app/cards.js mergeSidecar, :2745: what either side added stays, what either took out goes, and an entry both have is the local one. */
export function mergeSidecar(base: Entry[], local: Entry[], remote: Entry[], newestFirst: boolean): Entry[] {
  const key = (e: Entry) => e.id || JSON.stringify(e);
  const B = new Map(base.map((e) => [key(e), JSON.stringify(e)]));
  const L = new Set(local.map(key));
  const R = new Set(remote.map(key));
  const out = local.filter((e) => R.has(key(e)) || !B.has(key(e)) || B.get(key(e)) !== JSON.stringify(e));
  const added = remote.filter((e) => !L.has(key(e)) && !B.has(key(e)));
  return newestFirst ? [...added, ...out] : [...out, ...added];
}

const isInjected = (err: unknown) => err instanceof Error && err.message.includes('harness: injected');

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
  side.base = json;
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

/** app/saving.js refreshFromDisk, :1392-1407: the lists found are taken in, and what was changed here goes with them. */
export async function takeInSides(w: Win, found: Partial<Lists>): Promise<void> {
  for (const name of SIDES) {
    const [side, remote] = [w.sides[name], found[name]];
    const json = JSON.stringify(remote);
    if (!remote || side.pending || json === side.base) continue;
    side.now = JSON.stringify(side.now) === side.base ? copyList(remote) : mergeSidecar(JSON.parse(side.base) as Entry[], side.now, remote, name === 'darlings');
    side.base = json;
    if (JSON.stringify(side.now) !== json) await writeSide(w, name);
  }
}

/** Entries that hold these pages go on top of Darlings, unwritten. A word there already now stands there once more. */
export function toDarlings(w: Win, pages: string[]): void {
  const { now } = w.sides.darlings;
  const there = new Set(wordsIn(JSON.stringify(now)));
  copyWords(w.run.ledger, pages.flatMap(wordsIn).filter((x) => there.has(x)));
  now.unshift(...pages.map((html) => ({ id: `d-${w.run.chapters += 1}`, html })));
}

/** The writer changes the sticky notes, whether or not the disk takes it. */
export async function setStickies(w: Win, list: Entry[]): Promise<boolean> {
  const side = w.sides.stickies;
  note(w.run.ledger, sidePath(w.book, 'stickies'), JSON.stringify(side.now), JSON.stringify(list), w.d.name);
  side.now = list;
  return writeSide(w, 'stickies');
}

/** Darlings and stickies of a chapter run into another go with it (app/typing.js, :655-658). */
export async function repoint(w: Win, from: string, to: string): Promise<void> {
  for (const name of SIDES) {
    for (const e of w.sides[name].now) if (e.chapterId === from) e.chapterId = to;
    await writeSide(w, name);
  }
}

/** The lists an undo leaves (app/undo.js, :229-230): `after` is what its action left, `was` what stood before it. */
export function undoLists(w: Win, after: Lists, was: Lists): void {
  for (const name of SIDES) {
    const side = w.sides[name];
    const before = JSON.stringify(side.now);
    side.now = mergeSidecar(after[name], was[name], side.now, name === 'darlings');
    const [had, has] = [new Set(wordsIn(before)), new Set(wordsIn(JSON.stringify(side.now)))];
    const back = [...has].filter((x) => !had.has(x));
    if (back.length && name === 'stickies') note(w.run.ledger, sidePath(w.book, name), null, back.join(' '), w.d.name, true);
    for (const x of had) if (!has.has(x)) w.run.unseen.set(x, `an undo in ${w.d.name}'s window took it out of ${name} at step ${w.run.steps.length}`);
  }
}
