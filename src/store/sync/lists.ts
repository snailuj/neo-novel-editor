import type { Json } from '../types.ts';
import { mergeJson } from './merge-json.ts';

// library.json and each book.json name the library's books and a book's chapters. A chapter
// file no list names is out of the writer's sight, so when the server refuses one of these as
// stale the two sides' lists are merged here instead of one replacing the other.

const BOOK_JSON = /^[^/]+\/book\.json$/;
const CHAPTER = /^([^/]+)\/chapters\/([^/]+)\.html$/;
/** Written on every save and holding no words: the server's value stands, and that is no clash. */
const VOLATILE = /^(modified|lastPosition|wordCount|dailyCounts)\b/;

export const isList = (p: string) => p === 'library.json' || BOOK_JSON.test(p);

const parse = (bytes: Uint8Array): Json => { try { return JSON.parse(Buffer.from(bytes).toString('utf8')) as Json; } catch { return null; } };
const isObject = (v: Json): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v);
const bytesOf = (v: Json) => Buffer.from(JSON.stringify(v, null, 2)); // as json.ts writes them

/**
 * The server's copy with this device's changes since `base` put in. Where both changed one value
 * the server's stands and `conflicts` names the place. With no `base` nothing counts as removed.
 * Null when a copy does not read as an object.
 */
export function mergeList(base: Uint8Array | null, server: Uint8Array, local: Uint8Array): { bytes: Buffer; conflicts: string[] } | null {
  const [s, l] = [parse(server), parse(local)];
  if (!isObject(s) || !isObject(l)) return null;
  const { value, conflicts } = mergeJson(base === null ? {} : parse(base), s, l);
  return { bytes: JSON.stringify(value) === JSON.stringify(s) ? Buffer.from(server) : bytesOf(value), conflicts: conflicts.filter((c) => !VOLATILE.test(c)) };
}

/** The book.json that lists a chapter file, and the chapter's id; null for any other path. */
export function listedIn(p: string): { list: string; id: string } | null {
  const m = CHAPTER.exec(p);
  return m && { list: `${m[1]}/book.json`, id: m[2] };
}

/** book.json with `id` at the end of its chapters; null when it is listed already or there is no list to put it in. */
export function withChapter(book: Uint8Array, id: string): Buffer | null {
  const b = parse(book);
  if (!isObject(b) || !Array.isArray(b.chapterOrder) || b.chapterOrder.includes(id)) return null;
  const out: Record<string, Json> = { ...b, chapterOrder: [...b.chapterOrder, id] };
  // the app leaves out a chapter this list names (app/saving.js), so it must not stay there
  if (Array.isArray(b.removedChapters)) {
    const left = b.removedChapters.filter((c) => c !== id);
    if (left.length) out.removedChapters = left; else delete out.removedChapters;
  }
  return bytesOf(out);
}
