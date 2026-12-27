import { marksOf, parseId, titleOf } from '../../hoard/pages/identity.ts';

// What the sync knows of notes: which files are one, what else is kept for it, and what to call
// a second one of the same name.

/** Whether `p` is a page of one of the note trees. */
export function isNote(p: string): boolean {
  try { parseId(p); return true; } catch { return false; }
}

/** The files that belong to a note: its comments, and what the app keeps about the page. */
export const besideNote = (p: string): string[] => [marksOf(p), `.neo/pages/${p}.json`];

/** The note that `p` is kept for, the other way round; null for a file of its own. */
export function noteBeside(p: string): string | null {
  const note = /^\.neo\/(?:marks|pages)\/(.+)\.json$/.exec(p)?.[1];
  return note !== undefined && isNote(note) && besideNote(note).includes(p) ? note : null;
}

/** Note titles are compared as the app compares them when one is made: without regard to case. */
export const titleKey = (p: string): string => titleOf(p).normalize('NFC').toLowerCase();

/** `lore/New.html` as `lore/New (2).html`, or with the first later number that is not `taken`. */
export function secondName(p: string, taken: (name: string) => boolean): string {
  for (let n = 2; ; n += 1) {
    const name = `${p.slice(0, -'.html'.length)} (${n}).html`;
    if (!taken(name)) return name;
  }
}
