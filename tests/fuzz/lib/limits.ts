// The doublings that will not be fixed, and the words each accounts for. A window that splits a
// chapter, or runs it into the one above, while the other device's writing in it is not on the
// window's page, leaves the chapter's words standing twice. The step itself records that as it
// acts; the oracle excuses the words named there, up to the next settle, and no others.
import { readText } from './books.ts';
import type { Gone } from './gone.ts';
import { wordsIn, type Ledger } from './oracle.ts';

export type LimitName = 'Split-Of-A-Changed-Chapter-Doubles' | 'Merge-Of-A-Changed-Chapter-Doubles';

/** One action of a window that the limit covers. */
export interface Limited { name: LimitName; words: string[]; was: Map<string, Limited | undefined> }

export interface Limits {
  /** The words covered since the last settle, each by the last action on it. */
  marks: Map<string, Limited>;
  /** The words found doubled under a limit, by which action, and how many times too many they stood then. */
  held: Map<string, { action: Limited; excess: number }>;
  /** Every word that was ever found so. */
  found: Record<LimitName, Set<string>>;
}

export const newLimits = (): Limits => ({
  marks: new Map(), held: new Map(),
  found: { 'Split-Of-A-Changed-Chapter-Doubles': new Set(), 'Merge-Of-A-Changed-Chapter-Doubles': new Set() },
});

/** A page as a window holds it: read when `readAt` chapters had been written. */
export interface Held { p: string; page: string; readAt: number; by: string }
/** The other device: its name, and its own file of the chapter. */
export interface Other { name: string; file: string }

/**
 * Whether the other device has written in the chapter and the page held lacks it: it wrote after
 * the page was read, or before that, unheard on this device, and the words show it.
 */
export function changedByOther(gone: Gone, ledger: Ledger, held: Held, other: Other): boolean {
  if ((gone.edits.get(held.p)?.get(other.name) ?? 0) > held.readAt) return true;
  const theirs = readText(other.file);
  if (!gone.writers.get(held.p)?.has(other.name) || theirs === null) return false;
  const [here, there] = [new Set(wordsIn(held.page)), new Set(wordsIn(theirs))];
  const tookOut = (word: string, who: string) => ledger.removedBy.get(word)?.has(who) ?? false;
  return [...there].some((w) => w.startsWith(`w${other.name}`) && !here.has(w) && !tookOut(w, held.by))
    || [...here].some((w) => !there.has(w) && tookOut(w, other.name));
}

/** The action covers these words from now to the next settle. */
export function cover(limits: Limits, name: LimitName, page: string): Limited {
  const words = [...new Set(wordsIn(page))];
  const action: Limited = { name, words, was: new Map(words.map((w) => [w, limits.marks.get(w)])) };
  for (const w of words) limits.marks.set(w, action);
  return action;
}

/** The action was taken back, so what stands twice from now on is none of its doing. */
export function uncover(limits: Limits, action: Limited): void {
  for (const w of action.words) {
    if (limits.held.get(w)?.action === action) limits.held.delete(w);
    if (limits.marks.get(w) !== action) continue;
    const was = action.was.get(w);
    if (was) limits.marks.set(w, was); else limits.marks.delete(w);
  }
}

/** Whether a limit accounts for a word standing `excess` times too many. One it accounted for before may not stand more often since. */
export function accounts(limits: Limits, word: string, excess: number): boolean {
  const action = limits.marks.get(word);
  if (!action) return excess <= (limits.held.get(word)?.excess ?? 0);
  limits.held.set(word, { action, excess });
  limits.found[action.name].add(word);
  return true;
}

/** A settle is over: every copy has met, so no action before it can double anything more. `doubled` are the words that still stand twice. */
export function settled(limits: Limits, doubled: ReadonlySet<string>): void {
  limits.marks.clear();
  for (const word of limits.held.keys()) if (!doubled.has(word)) limits.held.delete(word);
}

export interface LimitReport { count: number; words: Record<LimitName, string[]> }
export const limitReport = ({ found }: Limits): LimitReport => ({
  count: new Set(Object.values(found).flatMap((words) => [...words])).size,
  words: { 'Split-Of-A-Changed-Chapter-Doubles': [...found['Split-Of-A-Changed-Chapter-Doubles']], 'Merge-Of-A-Changed-Chapter-Doubles': [...found['Merge-Of-A-Changed-Chapter-Doubles']] },
});
