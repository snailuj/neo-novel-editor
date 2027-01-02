import type { Json } from '../types.ts';
import { mergeJson, type Merged } from './merge-json.ts';

// library.json and each book.json name the library's books and a book's chapters. A chapter
// file no list names is out of the writer's sight, so when the server refuses one of these as
// stale the two sides' lists are merged here instead of one replacing the other. A book's
// darlings.json and stickies.json (its comments) are merged as well, entry by entry.

const BOOK_JSON = /^[^/]+\/book\.json$/;
const DARLINGS = /^[^/]+\/darlings\.json$/;
const COMMENTS = /^[^/]+\/stickies\.json$/;
const CHAPTER = /^([^/]+)\/chapters\/([^/]+)\.html$/;
/** Written on every save and holding no words: the server's value stands, and that is no clash. */
const VOLATILE = /^(modified|lastPosition|wordCount|dailyCounts)\b/;

export const isList = (p: string) => p === 'library.json' || BOOK_JSON.test(p);
/** A file whose two sides are merged when the server refuses it as stale. */
export const isMerged = (p: string) => isList(p) || DARLINGS.test(p) || COMMENTS.test(p);
/** The merge for a file `isMerged` names. */
export const mergeStale = (p: string, base: Uint8Array | null, server: Uint8Array, local: Uint8Array, sent: Uint8Array | null) =>
  (isList(p) ? mergeList(base, server, local, sent) : mergeEntries(base, server, local, sent, DARLINGS.test(p)));

const parse = (bytes: Uint8Array): Json => { try { return JSON.parse(Buffer.from(bytes).toString('utf8')) as Json; } catch { return null; } };
const isObject = (v: Json): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v);
const bytesOf = (v: Json) => Buffer.from(JSON.stringify(v, null, 2)); // as json.ts writes them

/**
 * The server's copy with this device's changes since `base` put in. Where both changed one value
 * the server's stands and `conflicts` names the place. With no `base` nothing counts as removed.
 * Null when a copy does not read as an object.
 *
 * `sent`: a save of this file on `base` whose answer never came. The server's copy may or may not
 * be built on it, so for the chapters both are looked at. One listed only here went on the list
 * after the save if the save left it out, and stays. One listed only there that the save had, or
 * the base had, was taken off here, and goes. `doubted` names those the save took off: another
 * device may have put them back since.
 */
export function mergeList(base: Uint8Array | null, server: Uint8Array, local: Uint8Array, sent: Uint8Array | null = null): { bytes: Buffer; conflicts: string[]; doubted: string[] } | null {
  const [s, l] = [parse(server), parse(local)];
  if (!isObject(s) || !isObject(l)) return null;
  let b = base === null ? {} : parse(base);
  // one side was rebuilt on a device the book's own had not reached (fs-store.ts): of that one only what was changed since counts
  const mark = isObject(s.rebuilt) ? s.rebuilt : l.rebuilt;
  if (base === null && isObject(mark) && !(s.rebuilt && l.rebuilt)) b = { ...mark, rebuilt: mark };
  let doubted: string[] = [];
  const [inS, inL, inSent] = [idsOf(s), idsOf(l), sent && idsOf(parse(sent))];
  if (inSent && isObject(b)) {
    const inB = idsOf(b);
    b = { ...b, chapterOrder: [
      ...inB.filter((c) => inSent.includes(c) || !inL.includes(c) || inS.includes(c)),
      ...inSent.filter((c) => !inB.includes(c) && !inL.includes(c)),
    ] };
    doubted = inS.filter((c) => !inL.includes(c) && inB.includes(c) && !inSent.includes(c));
  }
  const { value, conflicts } = mergeBook(b, s, l);
  return { bytes: JSON.stringify(value) === JSON.stringify(s) ? Buffer.from(server) : bytesOf(value), conflicts, doubted };
}

/**
 * The server's Darlings or comments with this device's changes since `base` put in, those added here
 * on top (`newestFirst`) or at the end, as the window puts them. `sent` as for `mergeList`: an entry
 * it added that has gone here since goes, one it took out that is back here stays, and one it
 * changed is merged from what it wrote. Null when a copy does not read as a list.
 */
function mergeEntries(base: Uint8Array | null, server: Uint8Array, local: Uint8Array, sent: Uint8Array | null, newestFirst: boolean): { bytes: Buffer; conflicts: string[] } | null {
  const [s, l, b, was] = [entriesOf(server), entriesOf(local), (base && entriesOf(base)) ?? new Map<string, Json>(), sent && entriesOf(sent)];
  if (!s || !l) return null;
  if (was) {
    for (const [k, e] of was) if (!b.has(k) && !l.has(k)) b.set(k, e);
    for (const k of [...b.keys()]) if (!was.has(k) && l.has(k) && !s.has(k)) b.delete(k);
  }
  // a window that meets a mark before its comment makes an empty one for it (app/footnotes.js
  // reconcileMarks): it says nothing of its own, so the other side's stands
  for (const [k, e] of s) if (!b.has(k) && l.has(k)) { const empty = [e, l.get(k)!].find((x) => isObject(x) && x.text === ''); if (empty) b.set(k, empty); }
  if (was) for (const [k, e] of was) if (s.has(k)) b.set(k, landed(b.get(k), s.get(k)!, e));
  const { value, conflicts } = mergeJson(Object.fromEntries(b), Object.fromEntries(s), Object.fromEntries(l));
  const all = Object.entries(value as Record<string, Json>);
  const added = ([k]: [string, Json]) => !s.has(k) && !b.has(k);
  const list = (newestFirst ? [...all.filter(added), ...all.filter((e) => !added(e))] : all).map(([, e]) => e);
  return { bytes: JSON.stringify(list) === JSON.stringify(parse(server)) ? Buffer.from(server) : bytesOf(list), conflicts };
}
/** What an entry's change here starts from after a save with no answer: a value the server holds as it was `sent` is that save's, not another device's. */
function landed(base: Json | undefined, server: Json, sent: Json): Json {
  if (JSON.stringify(server) === JSON.stringify(sent)) return sent;
  if (!isObject(server) || !isObject(sent)) return base ?? null;
  const from = isObject(base ?? null) ? base as Record<string, Json> : {};
  const keys = [...new Set([...Object.keys(from), ...Object.keys(sent)])];
  return Object.fromEntries(keys.map((f) => [f, JSON.stringify(server[f]) === JSON.stringify(sent[f]) ? sent[f] : from[f]]).filter(([, v]) => v !== undefined));
}
/** A list's entries by their id, or by what they hold; a repeat gets a key of its own. */
function entriesOf(bytes: Uint8Array): Map<string, Json> | null {
  const list = parse(bytes);
  if (!Array.isArray(list)) return null;
  const out = new Map<string, Json>();
  for (const e of list) {
    const key = isObject(e) && typeof e.id === 'string' ? `id ${e.id}` : `entry ${JSON.stringify(e)}`;
    let k = key;
    for (let n = 2; out.has(k); n += 1) k = `${key} ${n}`;
    out.set(k, e);
  }
  return out;
}

/** Two sides' changes to one list file since `base`; where both changed one value `first`'s stands. */
export function mergeBook(base: Json, first: Json, second: Json): Merged {
  const { value, conflicts } = mergeJson(base, first, second);
  // one side may have taken a chapter off while the other put it back: what the list names is in the book
  if (isObject(value) && Array.isArray(value.removedChapters)) {
    const listed = idsOf(value);
    const left = value.removedChapters.filter((c) => !listed.includes(c as string));
    if (left.length) value.removedChapters = left; else delete value.removedChapters;
  }
  // a place in the book is one value: half of one and half of the other is nowhere
  if (isObject(value) && isObject(first) && isObject(second) && first.lastPosition && second.lastPosition) {
    const was = JSON.stringify(isObject(base) ? base.lastPosition : undefined);
    value.lastPosition = was === JSON.stringify(first.lastPosition) ? second.lastPosition : first.lastPosition;
  }
  return { value, conflicts: conflicts.filter((c) => !VOLATILE.test(c)) };
}

/** The chapters a book.json lists, and those it names as taken out. */
export function chaptersOf(book: Uint8Array): { ids: string[]; removed: string[] } { const b = parse(book); return { ids: idsOf(b), removed: idsOf(b, 'removedChapters') }; }
const idsOf = (v: Json, key = 'chapterOrder'): string[] => { const list = isObject(v) ? v[key] : null; return Array.isArray(list) ? list.filter((c): c is string => typeof c === 'string') : []; };

/** The book.json that lists a chapter file, and the chapter's id; null for any other path. */
export function listedIn(p: string): { list: string; id: string } | null {
  const m = CHAPTER.exec(p);
  return m && { list: `${m[1]}/book.json`, id: m[2] };
}

/** book.json with `ids` at the end of its chapters, sorted, so two devices that add the same ones write the same bytes; null when all are listed already or there is no list to put them in. */
export function withChapters(book: Uint8Array, ids: string[]): Buffer | null {
  const b = parse(book);
  if (!isObject(b) || !Array.isArray(b.chapterOrder)) return null;
  const { chapterOrder, removedChapters } = b;
  const add = ids.filter((id) => !chapterOrder.includes(id)).sort();
  if (!add.length) return null;
  const out: Record<string, Json> = { ...b, chapterOrder: [...chapterOrder, ...add] };
  // the app leaves out a chapter this list names (app/saving.js), so they must not stay there
  if (Array.isArray(removedChapters)) {
    const left = removedChapters.filter((c) => !add.includes(c as string));
    if (left.length) out.removedChapters = left; else delete out.removedChapters;
  }
  return bytesOf(out);
}
