import type { Json } from '../types.ts';
import { noteBeside } from './notes.ts';

// A device that already has files connects for the first time. An empty server gets them all.
// Any other gets none that it lacks: those stay here until the writer has them uploaded, so an
// old copy of a library never fills the server's with what was deleted or moved there long ago.
// What stays is kept as names: a book the server has nothing of is `book-x` and a slash, which
// holds everything in it, now and later; a note holds its comments; any other file is itself.

const BOOK = /^(?:\.neo\/)?(book-[^/]*)\//;
const bookOf = (p: string): string | null => BOOK.exec(p)?.[1] ?? null;
/** It names the books and holds no words, and the shelf passes over a book it has no file of, so it always goes. */
const SHELF = 'library.json';

/** What the writer would call the thing `p` belongs to: its book's folder, its note, or the file; `.neo` for the app's own records. */
export const entryOf = (p: string): string => bookOf(p) ?? noteBeside(p) ?? (p.startsWith('.neo/') ? '.neo' : p);

/** The names that would hold `p`. */
export function holders(p: string): string[] {
  const [book, note] = [bookOf(p), noteBeside(p)];
  return [p, ...(book ? [`${book}/`] : []), ...(note ? [note] : [])];
}

/** The names for those of the files `here` that a server with the files `there` lacks. `key`: how the disk tells two paths apart. */
export function staysOf(here: string[], there: Iterable<string>, key: (p: string) => string): string[] {
  const theirs = new Set([...there].flatMap((p) => [key(p), ...(bookOf(p) ? [key(`${bookOf(p)}/`)] : [])]));
  const mine = new Set(here);
  const out = new Set<string>();
  for (const p of here) {
    if (p === SHELF || theirs.has(key(p))) continue;
    out.add(holders(p).slice(1).find((h) => !theirs.has(key(h)) && (h.endsWith('/') || mine.has(h))) ?? p);
  }
  return [...out];
}

/** Whether a server with these files has nothing of the writer's: none, or the empty shelf of a new library. `shelf` reads that one. */
export async function isEmpty(there: ReadonlySet<string>, shelf: () => Promise<Uint8Array | undefined>): Promise<boolean> {
  if ([...there].some((p) => p !== SHELF)) return false;
  return there.size === 0 || !namesBooks(await shelf());
}
function namesBooks(shelf: Uint8Array | undefined): boolean {
  let lib: Json;
  try { lib = JSON.parse(Buffer.from(shelf ?? []).toString('utf8')) as Json; } catch { return shelf !== undefined; }
  const shelves = (lib as { shelves?: unknown } | null)?.shelves;
  return Array.isArray(shelves) && shelves.some((s: { bookIds?: unknown[] } | null) => (s?.bookIds?.length ?? 0) > 0);
}
