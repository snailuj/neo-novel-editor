// The cards of a book's chapter: comment cards of the deletion kind, signed by the librarian,
// in the chapter's marks file at .neo/<bookId>/chapters/<chId>.json beside the book's folder,
// as the app keeps them (hoard/marks/store.ts). A file that does not read is left alone.
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { HoardMarksV1, Mark } from '../../generated/hoard-marks-v1.js';
import { validateHoardMarksV1 } from '../../generated/validators.cjs';
import type { Anchor } from '../../hoard/marks/anchor.ts';
import { newMark } from '../../hoard/marks/model.ts';
import { randomId, sidecarPath } from '../../hoard/marks/store.ts';
import { readExact } from '../vault-fs.ts';

/** The marks file of a chapter of the book at `book`, as a path in the library at `root`. */
export function marksFile(root: string, book: string, chapter: string): string {
  const shelf = path.join(root, path.dirname(book));
  return path.relative(root, sidecarPath(shelf, path.basename(book), chapter)).split(path.sep).join('/');
}

/** The marks the file holds; throws for one that does not read as marks. */
export function readMarks(root: string, rel: string): HoardMarksV1 {
  const file = path.join(root, rel);
  if (!existsSync(file)) return { version: 1, marks: [] };
  const data: unknown = JSON.parse(readExact(file));
  if (!validateHoardMarksV1(data)) throw new Error(`${rel} cannot be read as marks`);
  return data;
}

const placeOf = ({ exact, prefix, suffix, pIdx, off }: Anchor): string => JSON.stringify([exact, prefix, suffix, pIdx, off]);

/** A card of the librarian's at that place, answered or not. */
const cardAt = (anchor: Anchor) => (mark: Mark): boolean =>
  mark.kind === 'deletion' && mark.created.who === 'librarian' && placeOf(mark.anchor) === placeOf(anchor);

/** The file's new text with a card at each place that has none, or null when each has one. */
export function withCards(data: HoardMarksV1, anchors: readonly Anchor[], at: string): string | null {
  const made = anchors.filter((anchor) => !data.marks.some(cardAt(anchor)))
    .map((anchor) => newMark({ id: randomId('m'), kind: 'deletion', anchor, who: 'librarian', at }));
  if (!made.length) return null;
  return `${JSON.stringify({ version: 1, marks: [...data.marks, ...made] }, null, 2)}\n`;
}
