// A chapter whose list came before its file is closed for writing, as "Not here yet". That may not
// last: once the file is on the disk the next look opens it, and once pulls have found no file for
// ten minutes it is blank and open.
import { chapterPath, parseBook, readText } from './books.ts';
import { fileOf, type Run } from './run.ts';
import { isLate, look, pathOf, type Win } from './window.ts';
import type { Device } from './world.ts';

const has = (d: Device, p: string): boolean => readText(fileOf(d, p)) !== null;

/** The chapters a list names on each device that have no file there: its pulls find none from here on. */
export function awaited(run: Run, books: readonly string[]): Set<string> {
  return new Set(run.world.all.flatMap((d) => books.flatMap((book) =>
    (parseBook(readText(fileOf(d, `${book}/book.json`)))?.chapterOrder ?? []).map((id) => chapterPath(book, id)).filter((p) => !has(d, p)).map((p) => `${d.name} ${p}`))));
}

/** One that has left the window's list since is shown nowhere, so it is not closed to anybody: its file and its words are for the checks of lists. */
const lateIn = (w: Win): string[] => [...w.late].filter((id) => isLate(w, id) && w.meta.chapterOrder.includes(id));

const windowsOf = (run: Run, of: readonly Device[]): Win[] => [...run.windows.values()].filter(({ d }) => of.includes(d));

/** The app looks at the disk twice a minute: so does each window that still has such a chapter. True when one did. */
export async function looksForLate(run: Run, of: readonly Device[] = run.world.all): Promise<boolean> {
  const waiting = windowsOf(run, of).filter((w) => lateIn(w).length > 0);
  for (const w of waiting) await look(w);
  return waiting.length > 0;
}

/** The chapters still closed after that, though the file is on this disk, or though `waited` names them and the ten minutes are over. Each is told of once. */
export function stuckNotHere(run: Run, waited: ReadonlySet<string>, of: readonly Device[] = run.world.all): string[] {
  const step = run.steps.length;
  return windowsOf(run, of).flatMap((w) => lateIn(w).flatMap((id) => {
    const [p, here] = [pathOf(w, id), has(w.d, pathOf(w, id))];
    const key = `${w.d.name} ${p}`;
    if (run.found.stuck.has(key) || (!here && !waited.has(key))) return [];
    run.found.stuck.add(key);
    return [`Stuck-Not-Here step ${step}: ${w.d.name}'s window keeps ${p} closed, ${here ? 'and its file is on the disk' : 'and pulls have found no file for more than ten minutes'}`];
  }));
}
