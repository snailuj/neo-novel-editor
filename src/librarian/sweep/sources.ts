// The files a sweep reads: every note the librarian serves, and the chapters and notes of
// every book, wherever the book's folder is. Copies, blanks, the task notes and anything named
// with a _ or a dot in front are left out. Each file is named for the tasks it gives (`from:`). Pure.
import { UNREAD_TREES } from '../../hoard/pages/identity.ts';
import type { Layout } from '../scheme.ts';
import { startsWithAny } from '../scheme.ts';
import { isTaskNote } from '../tasks/notes.ts';
import { includeNote, isIndexPage } from '../vault.ts';

export interface Source {
  rel: string;
  /** A book's own file: where the book's folder is. */
  book?: string;
  /** A chapter's ID, for one of a book's chapters. */
  chapter?: string;
}

/** Folders of copies and of blanks (the store's LEFT_AS_THEY_ARE and UNREAD_TREES, and Unsaved). */
const LEFT = new Set<string>(['Conflicts', 'Unsaved', 'Backups', 'Exports', 'node_modules', ...UNREAD_TREES]);

const passedBy = (rel: string): boolean => rel.split('/').some((step, i, all) => /^[._]/.test(step) || (i < all.length - 1 && LEFT.has(step)));

/** The folders named book-* that hold a book.json or chapters. */
function booksIn(files: readonly string[]): string[] {
  const books = files.flatMap((rel) => {
    const m = /^((?:.*\/)?book-[^/]*)\/(?:book\.json$|chapters\/)/.exec(rel);
    return m ? [m[1]!] : [];
  });
  return [...new Set(books)];
}

function sourceIn(rel: string, books: readonly string[], layout: Layout): Source | null {
  const book = books.find((b) => rel.startsWith(`${b}/`));
  if (book !== undefined) {
    if (!rel.endsWith('.html')) return null;
    const chapter = /^chapters\/([^/]+)\.html$/.exec(rel.slice(book.length + 1))?.[1];
    return { rel, book, ...(chapter !== undefined && { chapter }) };
  }
  const served = startsWithAny(rel, layout.librarianDirs) || isIndexPage(rel, layout);
  return served && includeNote(rel, layout) ? { rel } : null;
}

export function sourcesOf(files: readonly string[], layout: Layout): Source[] {
  const kept = files.filter((rel) => !passedBy(rel) && !isTaskNote(rel));
  const books = booksIn(kept);
  return kept.toSorted().flatMap((rel) => sourceIn(rel, books, layout) ?? []);
}

/** A name as `from:` holds it: one word of a-z and 0-9, accents dropped, as the vault's gate reads it. */
export const slugOf = (name: string): string =>
  name.toLowerCase().normalize('NFD').replace(/\p{M}+/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'note';
