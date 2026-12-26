// A writer who does not pause gives the app no moment to save, and a phone may end the page at any
// time. So what a chapter shows goes into the browser's storage every two seconds while it is typed in.
import type { AppHeld } from './page.ts';
import type { Writes } from './writes.ts';

const EVERY = 2000;

export interface TypingOptions {
  held(): AppHeld | null;
  writes: Pick<Writes, 'snapshot' | 'unsnap'>;
  later?(act: () => void, ms: number): void;
}

/** The answer is to be called at every change to a chapter; it costs nothing until the time is up. */
export function keepTyping({ held, writes, later = setTimeout }: TypingOptions): () => void {
  /** Chapters kept since their last save was done, in the book `keptOf`. */
  let kept = new Set<string>();
  let keptOf: string | undefined;
  let waiting = false;

  function wait(): void {
    if (waiting) return;
    waiting = true;
    later(look, EVERY);
  }

  function look(): void {
    waiting = false;
    const app = held();
    const book = app?.book;
    if (keptOf !== book?.id) kept = new Set(); // a book that is left has its words kept by the app
    keptOf = book?.id;
    if (!app || !book) return;
    for (const chId of book.chapterOrder) {
      const words = app.chapterHTML[chId];
      if (words === undefined || app.chapterUnloaded(book.id, chId)) continue;
      // `savedHTML` names what a save was asked for: behind one that hangs, only the page has the words
      if (words !== app.savedHTML[chId] || (app.writing[chId] ?? 0) > 0) {
        writes.snapshot(book.id, chId, words);
        kept.add(chId);
      } else if (kept.delete(chId)) writes.unsnap(book.id, chId, words);
    }
    if (kept.size) wait(); // until a save or an undo settles them
  }

  return wait;
}
