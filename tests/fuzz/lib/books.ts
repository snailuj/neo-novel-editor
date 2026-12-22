// A book's list of chapters as the app keeps it. Every chapter a history creates, deletes or
// puts back goes through here, so a file and its list only come apart on the way between devices.
import fs from 'node:fs';
import path from 'node:path';
import { jsonText } from './content.ts';
import type { Rng } from './rng.ts';

export const BOOKS = ['book-a', 'book-b'] as const;
const CHAPTER = /^([^/]+)\/chapters\/([^/]+)\.html$/;
const BOOK_JSON = /^[^/]+\/book\.json$/;

export interface Book { id?: string; title?: string; chapterOrder: string[]; removedChapters?: string[]; [key: string]: unknown }

export const isBookJson = (p: string) => BOOK_JSON.test(p);
export const chapterPath = (book: string, id: string) => `${book}/chapters/${id}.html`;
/** The book and id of a chapter's path; null for any other file. */
export function chapterIn(p: string): { book: string; id: string } | null {
  const m = CHAPTER.exec(p);
  return m && { book: m[1], id: m[2] };
}

/** The books a library starts with, as the store writes a new one. */
export const newBook = (id: string, chapterOrder: string[] = []): Book => ({ id, title: `Book ${id.slice(-1).toUpperCase()}`, chapterOrder });
export const startingBooks = (): Record<string, string> => Object.fromEntries(BOOKS.map((id) => [`${id}/book.json`, jsonText(newBook(id))]));

export function readText(file: string): string | null {
  try { return fs.readFileSync(file, 'utf8'); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Swaps the file in by rename, as the store writes; null deletes it. */
export function writeText(file: string, text: string | null): void {
  if (text === null) { fs.rmSync(file); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, text);
  fs.renameSync(`${file}.tmp`, file);
}

/** A book.json's text as a book; null when it does not read as one. */
export function parseBook(text: string | null): Book | null {
  try {
    const book = JSON.parse(text ?? '') as Book | null;
    return Array.isArray(book?.chapterOrder) ? book : null;
  } catch { return null; }
}

/** A lost book.json made again from the chapters in its folder, as the store does. */
export function rebuiltBook(file: string): string {
  const dir = path.join(path.dirname(file), 'chapters');
  const order = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5)).sort() : [];
  return jsonText(newBook(path.basename(path.dirname(file)), order));
}

/** Rewrites the book.json at `file`; one that is damaged is left as it is, as the oracle reports it. */
function updateBook(file: string, plan: (book: Book) => Book): void {
  const text = readText(file);
  const book = parseBook(text ?? rebuiltBook(file));
  if (!book) return;
  const after = jsonText(plan(book));
  if (after !== text) writeText(file, after);
}

const without = (ids: string[], id: string) => ids.filter((x) => x !== id);

/** The book with `id` in its list, at a place `at` (0 to 1) of the way down, and off the list of removed ones. */
export function listed(book: Book, id: string, at = 1): Book {
  const { removedChapters = [], ...rest } = book;
  const removed = without(removedChapters, id);
  const order = [...book.chapterOrder];
  if (!order.includes(id)) order.splice(Math.round(at * order.length), 0, id);
  return { ...rest, chapterOrder: order, ...(removed.length ? { removedChapters: removed } : {}) };
}

function unlisted(book: Book, id: string): Book {
  return { ...book, chapterOrder: without(book.chapterOrder, id), removedChapters: [...without(book.removedChapters ?? [], id), id] };
}

/**
 * The writes that make the file at `file` hold `text` (null: gone), one for each the app makes.
 * A new chapter's page goes down before the list names it; a deleted one leaves the list before
 * its file goes. `back`: a chapter put back, which the list must name even if its file never went.
 */
export function writesFor(rng: Rng, file: string, p: string, text: string | null, back = false): (() => void)[] {
  const page = () => writeText(file, text);
  const chapter = chapterIn(p);
  const isNew = !fs.existsSync(file) || back;
  if (!chapter || (text !== null && !isNew)) return [page];
  const list = path.join(path.dirname(path.dirname(file)), 'book.json');
  if (text === null) return [() => updateBook(list, (b) => unlisted(b, chapter.id)), page];
  const at = rng.chance(0.5) ? 1 : rng.int(5) / 4;
  return [page, () => updateBook(list, (b) => listed(b, chapter.id, at))];
}
