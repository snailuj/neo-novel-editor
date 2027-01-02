// One change to a note's file made from outside its editor: a suggestion settled, or put
// back (typed-cards.ts). It is worked out on the text the pane shows and written only while
// the file still is that text. When another device has changed the file meanwhile, the
// change is worked out again on the file as it is now, never merged into it: a merge goes
// by where two texts differ, and two suggestions alike but for a number can lead it to
// words the other device wrote. A change that does not know its place in the new text is
// refused, with nothing written.
import type { Settled, Unsettled } from '../../librarian/typed-marks.ts';
import { difference } from '../wiki/note-merge.ts';

export interface NoteFile<Written> {
  /** The file as it is now; null when it is gone. */
  read(): Promise<string | null>;
  /** Writes `after` while the file is `before`, and says 'stale' when it is not. */
  write(before: string, after: string): Promise<Written>;
}

/** The change written, from one text to the other; or refused by the change itself; or not written, with the file's answer, null when it is gone. */
export type Changed<Written> =
  | { from: string; to: string }
  /** `moved` says that the file was no longer the text shown. */
  | ({ moved: boolean } & ({ refused: Unsettled } | { unwritten: Written | null }));

/** How many texts a change is worked out on before it gives up: a file that changes each time is being written by something else. */
const TRIES = 4;

/** The change made to the note: `change` gives the new text for the one it is handed, the one shown first. */
export async function changeNote<Written extends { ok: boolean; reason?: string }>(
  file: NoteFile<Written>, shown: string, change: (html: string) => Settled,
): Promise<Changed<Written>> {
  let from = shown;
  for (let tries = 1; ; tries++) {
    const next = change(from);
    const moved = tries > 1;
    if ('why' in next) return { moved, refused: next.why };
    const written = await file.write(from, next.html);
    if (written.ok) return { from, to: next.html };
    if (written.reason !== 'stale') return { moved, unwritten: written };
    if (tries === TRIES) return { moved: true, unwritten: written };
    const now = await file.read();
    if (now === null) return { moved: true, unwritten: null };
    from = now;
  }
}

/** The bytes on either side of a change that say where it was made, at the least. */
const AROUND = 16;

const twice = (text: string, part: string) => text.indexOf(part, text.indexOf(part) + 1) !== -1;

/**
 * The note with a change to it taken back. Where the text has changed since, the place is
 * found by the bytes the change left and those around them, as many as tell it from every
 * other place in the note as it was left; they must be there still, and once.
 */
export function takenBack(html: string, was: { before: string; after: string }): Settled {
  const { before, after } = was;
  if (html === after) return { html: before };
  const back = difference(after, before);
  if (!back) return { why: 'stale' };
  let around = '';
  let from = 0;
  for (let room = AROUND; !around || twice(after, around); room *= 2) {
    from = Math.max(0, back.from - room);
    around = after.slice(from, back.to + room);
    if (from === 0 && back.to + room >= after.length) break;
  }
  const at = html.indexOf(around);
  if (at === -1) return { why: 'stale' };
  if (twice(html, around)) return { why: 'several' };
  return { html: html.slice(0, at + back.from - from) + back.insert + html.slice(at + back.to - from) };
}
