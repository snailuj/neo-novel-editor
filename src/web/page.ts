// What the open app holds that the server may not have (app/core.js, saving.js and cards.js).
import type { Entry } from './unsent.ts';
import type { PageState } from './writes.ts';

export interface AppHeld {
  book: { id: string; chapterOrder: string[]; removedChapters?: string[] } | null;
  chapterHTML: Record<string, string>;
  savedHTML: Record<string, string>;
  /** Chapter saves on their way. */
  writing: Record<string, number>;
  chapterUnloaded(bookId: string, chId: string): boolean;
  /** Notes pages waiting to be saved, and what each was last read or saved as, by book/page. */
  auxPending: Record<string, { bookId: string; kind: string; html: string }>;
  auxBase: Record<string, string>;
  /** The book/page of a notes page typed on and not yet taken for saving. */
  openAux: string | null;
  sidecarPending: Record<string, { bookId: string; name: string; data: unknown }>;
  sidecarBase: Record<string, string>;
  libraryWritesPending: number;
}

function chapterState(app: AppHeld, bookId: string, chId: string) {
  const { book } = app;
  // a chapter that could not be read shows as empty: that is not its words
  if (book?.id !== bookId || !book.chapterOrder.includes(chId) || app.chapterUnloaded(bookId, chId)) return null;
  const words = app.chapterHTML[chId];
  if (words === undefined) return null;
  const onItsWay = (app.writing[chId] ?? 0) > 0;
  // savedHTML is set as a save is asked for, before it is sent: it names the words that save holds
  return { busy: onItsWay || words !== app.savedHTML[chId], words, sending: onItsWay ? app.savedHTML[chId] : undefined };
}

export function pageState(held: () => AppHeld | null): PageState {
  return (entry) => {
    const app = held();
    if (!app) return null;
    if (entry.path === 'library.json') return app.libraryWritesPending > 0 ? { busy: true } : null;
    const [bookId, second, file] = entry.path.split('/');
    if (entry.kind === 'chapter') return chapterState(app, bookId, file.replace(/\.html$/, ''));
    const key = `${bookId}/${second.replace(/\.(html|json)$/, '')}`;
    return { busy: entry.kind === 'aux' ? key in app.auxPending || app.openAux === key : key in app.sidecarPending };
  };
}

/**
 * Whether the open book had let go of this chapter and has it in its list again, as an undo or a
 * restored snapshot leaves it until its list is saved. One the page never let go of, because it held
 * unsaved words, is taken off `removedChapters` (app/saving.js refreshFromDisk).
 */
export function puttingBack(held: () => AppHeld | null): (path: string) => boolean {
  return (path) => {
    const book = held()?.book;
    const [bookId, , file = ''] = path.split('/');
    const id = file.replace(/\.html$/, '');
    return book?.id === bookId && book.chapterOrder.includes(id) && (book.removedChapters ?? []).includes(id);
  };
}

export function unsavedPages(app: AppHeld | null): Pick<Entry, 'kind' | 'path' | 'words' | 'base'>[] {
  if (!app) return [];
  return [
    ...Object.entries(app.auxPending).map(([key, job]) => ({ kind: 'aux' as const, path: `${job.bookId}/${job.kind}.html`, words: job.html, base: app.auxBase[key] ?? null })),
    ...Object.entries(app.sidecarPending).map(([key, job]) => ({ kind: 'json' as const, path: `${job.bookId}/${job.name}.json`, words: JSON.stringify(job.data), base: app.sidecarBase[key] ?? null })),
  ];
}
