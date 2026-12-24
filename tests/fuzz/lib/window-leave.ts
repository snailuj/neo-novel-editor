// How a window goes: closed by the writer, who may leave words the disk has not taken, or gone
// with the app in a crash, which takes what no save had put down.
import { unreadable } from './device-disk.ts';
import { landed } from './heard.ts';
import { wordsIn } from './oracle.ts';
import { detail, fileOf, readText } from './run.ts';
import { closeWindow, pathOf, savePlace, sigOf, type Win } from './window.ts';
import { parseBook } from './books.ts';
import { SIDES, sidePath } from './window-sides.ts';

function forget(w: Win, id: string): void {
  w.run.gone.deleted.delete(pathOf(w, id));
  w.run.gone.undone.delete(pathOf(w, id));
}

/** What was only in the window goes with it: chapters taken out in a list no save took are in the book still, and nobody took them out. */
function goes(w: Win, how: string): void {
  const { run, d, book } = w;
  if (sigOf(w.meta) !== w.savedSig) {
    const named = parseBook(readText(fileOf(d, `${book}/book.json`)))?.removedChapters ?? [];
    for (const id of w.meta.removedChapters ?? []) if (!named.includes(id)) forget(w, id);
    for (const id of parseBook(readText(fileOf(d, `${book}/book.json`)))?.chapterOrder ?? []) if (!w.meta.chapterOrder.includes(id)) forget(w, id);
  }
  for (const name of SIDES) {
    const onDisk = new Set(wordsIn(readText(fileOf(d, sidePath(book, name))) ?? ''));
    for (const word of wordsIn(JSON.stringify(w.sides[name].now))) if (!onDisk.has(word)) run.unseen.set(word, `it was in ${name} of ${d.name}'s window alone when that ${how} at step ${run.steps.length}`);
  }
  closeWindow(run, d, book);
}

/** app/saving.js, on beforeunload and in backToShelf: everything is flushed, and a page whose words are not on the disk after that is kept in Unsaved/ (keepUnsavedWords). */
export async function closes(w: Win): Promise<void> {
  await savePlace(w);
  const kept: string[] = [];
  for (const id of w.meta.chapterOrder) {
    const html = w.pages.get(id);
    if (html === undefined || w.unloaded.has(id) || html === (w.disk.get(id) ?? '')) continue;
    if (await w.store.keepUnsaved(w.book, id, html) !== null) kept.push(id);
    for (const word of wordsIn(html)) w.fresh.delete(word);
  }
  w.run.events.windowCloses += 1;
  w.run.events.windowKeeps += kept.length;
  detail(w.run, `${w.d.name} closes the book${kept.length ? `, and the words of ${kept.join()} are kept in Unsaved` : ''}`);
  goes(w, 'closed');
}

/** The app is gone. A word typed since the last save was never anywhere else, and nobody can owe it. */
export function dies(w: Win): void {
  for (const word of w.fresh) w.run.ledger.written.delete(word);
  goes(w, 'died');
  // what was on its pages alone is no change any more
  for (const id of w.unsaved) landed(w.run.gone.heard, pathOf(w, id), w.d.name);
  for (const id of w.unloaded) unreadable.delete(fileOf(w.d, pathOf(w, id)));
}
