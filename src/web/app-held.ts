// The app's files are classic scripts sharing one global scope: their `let` and `const` are read by
// name, not from `window`, and only once the file that declares them has run.
import type { AppHeld } from './page.ts';

declare const book: AppHeld['book'];
declare const chapterHTML: AppHeld['chapterHTML'];
declare const savedHTML: AppHeld['savedHTML'];
declare const writing: AppHeld['writing'];
declare const chapterUnloaded: AppHeld['chapterUnloaded'];
declare const auxPending: AppHeld['auxPending'];
declare const auxBase: AppHeld['auxBase'];
declare const auxDirty: boolean;
declare const sidecarPending: AppHeld['sidecarPending'];
declare const sidecarBase: AppHeld['sidecarBase'];
declare const libraryWritesPending: number;
/** In the last of the files that the page's own part asks anything of. */
declare const flushAllSaves: unknown;

/** Null until the app has loaded. */
export function appHeld(): AppHeld | null {
  if (typeof libraryWritesPending === 'undefined' || typeof sidecarPending === 'undefined' || typeof chapterUnloaded === 'undefined' || typeof flushAllSaves === 'undefined') return null;
  const notes = document.getElementById('aux-editor');
  const openAux = auxDirty && notes?.dataset.book && notes.dataset.kind ? `${notes.dataset.book}/${notes.dataset.kind}` : null;
  return { book, chapterHTML, savedHTML, writing, chapterUnloaded, auxPending, auxBase, openAux, sidecarPending, sidecarBase, libraryWritesPending };
}
