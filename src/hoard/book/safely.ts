// What stands between a page and a book that lost some of it. A page is read only where a browser
// reads the same words, and a book is saved only through here: the page is still the one the writer
// chose from, and the draft holds every word picked. What is said of a refusal is window.ts's. Pure.
import type { BookDraft } from '../../store/types.ts';
import { missingWords, type Difference } from './check.ts';
import { readPage, type Page } from './page.ts';
import { misread, type BrowserNode, type Misreading } from './reference.ts';

/** What a page's file holds; `title` is the file's name. */
export interface PageFile { title: string; html: string }

/** The page as a book can be made from it, or where a browser reads it otherwise. `parse` is the browser's own reading. */
export function readSafely(file: PageFile, parse: (html: string) => { title: string; body: BrowserNode }): { page: Page } | { misread: Misreading } {
  const shown = parse(file.html);
  const page = readPage(file.html, shown.title || file.title);
  const wrong = misread(page, shown.body);
  return wrong ? { misread: wrong } : { page };
}

export interface Chosen { page: Page; level: number | null; picked: Iterable<string> }

export type Saved<T> = { made: T } | { changed: true } | { lost: Difference };

/** Saves the draft of what was chosen, unless the page's file, `now`, has changed or a word would be missing: then `save` is never called. */
export async function saveSafely<T>(chosen: Chosen, draft: BookDraft, now: string, save: (draft: BookDraft) => Promise<T>): Promise<Saved<T>> {
  if (now !== chosen.page.html) return { changed: true };
  const lost = missingWords(chosen.page, chosen.level, chosen.picked, draft);
  return lost ? { lost } : { made: await save(draft) };
}
