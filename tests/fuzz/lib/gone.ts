// What the writers made of each chapter: the ones deleted, and the ones the undo of a split or a
// merge took out. None may come back into a list unless somebody wrote in it or put it back, or the
// other device had changed it before it could hear of the delete.
import { chapterIn } from './books.ts';
import { allHeard, landed, newHearing, turned, type Hearing } from './heard.ts';
import { isListed, removedIn, type Files, type ListFault } from './oracle.ts';

export type Wrote = 'edit' | 'delete' | TakenOut;
/** The ways a chapter leaves the book with its words still in it. */
export type TakenOut = 'undone split' | 'merge';
const BACK: Record<TakenOut, { name: string; why: string }> = {
  'undone split': { name: 'Undone-Chapter-Listed', why: 'was taken out by an undo' },
  merge: { name: 'Merged-Chapter-Listed', why: 'was run into the one above it' },
};

export interface Gone {
  /** Who deleted each chapter that nobody has touched since. */
  deleted: Map<string, string>;
  /** The chapters whose split was undone, or that were run into the one above, and that nobody has touched since. */
  undone: Map<string, TakenOut>;
  /** Files a refused save or delete left on the disk after their chapter was taken out here, and which stay marked whoever writes in them: a word nobody deleted that ends in one is Hidden-Words. */
  left: Set<string>;
  /** Who wrote each file since all copies were last the same. */
  writers: Map<string, Set<string>>;
  /** At which count of changes each writer last wrote in each chapter; a delete is no writing in it. */
  edits: Map<string, Map<string, number>>;
  /** How many changes of chapters there were, deletes and all. */
  writes: number;
  /** Who has heard of which. */
  heard: Hearing;
  /** What has been reported. */
  told: Set<string>;
  /** Told of each edit of a chapter just before it is made. */
  onEdit?(p: string, who: string): void;
}

export const newGone = (): Gone => ({ deleted: new Map(), undone: new Map(), left: new Set(), writers: new Map(), edits: new Map(), writes: 0, heard: newHearing(), told: new Set() });

/** `who` wrote, deleted or left behind the file `p`, meaning to. `onPage`: only a window's page has it, until a save lands. */
export function wrote(gone: Gone, p: string, who: string, what: Wrote, onPage = false): void {
  if (!chapterIn(p)) return;
  if (what === 'edit') gone.onEdit?.(p, who);
  const others = [...gone.writers.get(p) ?? []].some((w) => w !== who);
  gone.writers.set(p, new Set([...gone.writers.get(p) ?? [], who]));
  gone.writes += 1;
  turned(gone.heard, p, who, gone.writes);
  if (!onPage) landed(gone.heard, p, who);
  if (what === 'edit') gone.edits.set(p, (gone.edits.get(p) ?? new Map<string, number>()).set(who, gone.writes));
  gone.deleted.delete(p);
  gone.told.delete(p);
  gone.undone.delete(p);
  // the other device has written in it unheard: its words outlive this
  if (others) return;
  if (what === 'delete') gone.deleted.set(p, who);
  else if (what !== 'edit') gone.undone.set(p, what);
}

/** Every copy is the same: whoever deletes a file now has seen all of it. The remote's writer is heard only at a sync. */
export function allAlike(gone: Gone, { origin }: { origin: boolean }): void {
  allHeard(gone.heard);
  for (const [p, who] of gone.writers) {
    if (origin || !who.has('O')) gone.writers.delete(p); else gone.writers.set(p, new Set(['O']));
  }
}

const MERGED = 'O, merged into the server';
/** The server has all the remote holds: what its writer deleted is gone here too. */
export function remoteMerged(gone: Gone): void {
  for (const [p, who] of gone.deleted) if (who === 'O') gone.deleted.set(p, MERGED);
}

/** The faults that are none: a file a refused save or delete left, which its list names as taken out. */
export const owedFaults = (gone: Gone, server: Files, faults: ListFault[]): ListFault[] => faults.filter((f) =>
  !(f.name === 'Unlisted-Chapter' && gone.left.has(`${f.book}/chapters/${f.chapter}.html`) && removedIn(server, f.book).includes(f.chapter)));

/** The chapters that came back into a list by themselves; each is told of once. One the remote's writer deleted went nowhere while the server has not merged that. */
export function cameBack(gone: Gone, step: number, server: Files): string[] {
  const back = [
    ...[...gone.deleted].filter(([, who]) => who !== 'O').map(([p, who]) => ({ p, name: 'Deleted-Chapter-Back', why: `was deleted by ${who}` })),
    ...[...gone.undone].map(([p, what]) => ({ p, ...BACK[what] })),
  ];
  return back.flatMap(({ p, name, why }) => {
    const { book, id } = chapterIn(p)!;
    if (gone.told.has(p) || !isListed(server, book, id)) return [];
    gone.told.add(p);
    return [`${name} step ${step}: ${p} ${why}, nobody has touched it since, and the list names it`];
  });
}
