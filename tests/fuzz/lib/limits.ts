// The doublings that will not be fixed, and the words each accounts for. A window that splits a
// chapter, or runs it into the one above, while the other device's writing in it is not on the
// window's page, leaves the chapter's words standing twice; so does the other device when it
// writes in the chapter after that, not having heard of it. The step records the first as it
// acts, and the write the second; the oracle excuses the words the chapter had when it was split
// or merged, up to the next settle, and no others. A settle does not make every window look, so
// one that still has the whole chapter before it can double it later. No word lost is ever excused.
// A split taken back is a merge of the chapter it made. A twin, the other device's version kept as
// a chapter of its own, is a copy of what the other device goes on writing after.
import { readText } from './books.ts';
import type { Gone } from './gone.ts';
import { wordsIn, type Ledger } from './oracle.ts';

const LIMITS = [
  // the other device had written in the chapter by the time it was split or merged
  'Split-Of-A-Changed-Chapter-Doubles', 'Merge-Of-A-Changed-Chapter-Doubles',
  // it wrote after that, and could not see it yet
  'Late-Write-In-A-Split-Chapter-Doubles', 'Late-Write-In-A-Merged-Chapter-Doubles',
  'Undone-Split-Of-A-Changed-Chapter-Doubles', 'Late-Write-In-An-Undone-Split-Doubles',
  // both devices typed in one chapter at once, and the other wrote on in it after the version of its that was kept as a chapter
  'Twin-Chapter-Doubles-What-Is-Written-On',
] as const;
export type LimitName = (typeof LIMITS)[number];
/** The limits taken back: a doubling under one named here fails its history again. */
const TAKEN_BACK: ReadonlySet<LimitName> = new Set<LimitName>([]);
/** What a split or a merge is called when the write that doubles it came later. */
const LATE = { 'Split-Of-A-Changed-Chapter-Doubles': 'Late-Write-In-A-Split-Chapter-Doubles', 'Merge-Of-A-Changed-Chapter-Doubles': 'Late-Write-In-A-Merged-Chapter-Doubles', 'Undone-Split-Of-A-Changed-Chapter-Doubles': 'Late-Write-In-An-Undone-Split-Doubles', 'Twin-Chapter-Doubles-What-Is-Written-On': 'Twin-Chapter-Doubles-What-Is-Written-On' } as const;
const byName = <T>(of: (name: LimitName) => T) => Object.fromEntries(LIMITS.map((name) => [name, of(name)])) as Record<LimitName, T>;

/** One action of a window that the limit covers. */
export interface Limited { name: LimitName; words: string[]; was: Map<string, Limited | undefined> }

export interface Limits {
  /** The words covered since the last settle, each by the last action on it. */
  marks: Map<string, Limited>;
  /** Each split or merge that was not taken back. */
  acts: Act[];
  /** The words found doubled under a limit, by which action, and how many times too many they stood then. */
  held: Map<string, { action: Limited; excess: number }>;
  /** Every word that was ever found so. */
  found: Record<LimitName, Set<string>>;
}

/** A book as someone has it before them: its list, and the text of each chapter. */
export interface Copy { order: string[]; text(id: string): string | null }

/** One split or merge of the chapter `p`, whose page was `page`; or one twin made of it, whose text that is. */
export interface Act {
  name: keyof typeof LATE; p: string; page: string; step: number;
  /** How many chapters had been written by then. */
  writes: number;
  /** The other devices, and whether a copy of the book shows this was done. */
  others: string[]; shows(copy: Copy): boolean;
  /** What the limit has covered of it: once at most between two settles, and `covered` while it does. */
  covers: Limited[]; covered?: boolean;
  /** Every copy has met since: only a window that has not looked can still lack it. */
  met?: true;
  /** The chapter came back into the window's own list, which doubles it whoever wrote in it. */
  relisted?: true;
}

export const newLimits = (): Limits => ({
  marks: new Map(), acts: [], held: new Map(),
  found: byName(() => new Set<string>()),
});

/** When a window read a page: how many chapters had been written, and who had written in this one with not every copy the same since. */
export interface ReadAt { writes: number; apart: ReadonlySet<string> }
export const readNow = (gone: Gone, p: string): ReadAt => ({ writes: gone.writes, apart: new Set(gone.writers.get(p)) });

/** A page as the window of `by` holds it. */
export interface Held { p: string; page: string; readAt?: ReadAt; by: string }
/** The other device: its name, and its own file of the chapter. */
export interface Other { name: string; file: string }

/**
 * Whether the other device has written in the chapter and the page held lacks it: it wrote after
 * the page was read, or before that, unheard on this device then, and the words show it.
 */
export function changedByOther(gone: Gone, ledger: Ledger, held: Held, other: Other): boolean {
  if ((gone.edits.get(held.p)?.get(other.name) ?? 0) > (held.readAt?.writes ?? 0)) return true;
  const theirs = readText(other.file);
  if (!(held.readAt?.apart ?? gone.writers.get(held.p))?.has(other.name) || theirs === null) return false;
  const [here, there] = [new Set(wordsIn(held.page)), new Set(wordsIn(theirs))];
  const tookOut = (word: string, who: string) => ledger.removedBy.get(word)?.has(who) ?? false;
  return [...there].some((w) => w.startsWith(`w${other.name}`) && !here.has(w) && !tookOut(w, held.by))
    || [...here].some((w) => !there.has(w) && tookOut(w, other.name));
}

/** The action covers these words from now to the next settle. */
function cover(limits: Limits, name: LimitName, page: string): Limited {
  const words = [...new Set(wordsIn(page))];
  const action: Limited = { name, words, was: new Map(words.map((w) => [w, limits.marks.get(w)])) };
  for (const w of words) limits.marks.set(w, action);
  return action;
}

function coverAct(limits: Limits, act: Act, name: LimitName): void {
  if (act.covered) return;
  act.covered = true;
  act.covers.push(cover(limits, name, act.page));
}

/** A window split or merged a chapter; `changed`: with writing of the other device's in it that its page lacks. */
export function acted(limits: Limits, act: Act, changed: boolean): Act {
  limits.acts.push(act);
  if (changed) coverAct(limits, act, act.name);
  return act;
}

/** `who` is about to write in the chapter `p`, with `copy` before them: a split or a merge of it which that does not show is now one of a changed chapter. */
export function writtenIn(limits: Limits, p: string, who: string, copy: Copy, inWindow = false): void {
  for (const act of limits.acts) if (act.p === p && act.others.includes(who) && !act.relisted && (inWindow || !act.met) && !act.shows(copy)) coverAct(limits, act, LATE[act.name]);
}

/** The limit does not cover this one, whoever writes in the chapter. */
export function bar(limits: Limits, act: Act): void {
  act.relisted = true;
  act.covered = false;
  for (const action of act.covers.splice(0)) uncover(limits, action);
}

/** The split or the merge was taken back. */
export function takenBack(limits: Limits, act: Act): void {
  limits.acts = limits.acts.filter((a) => a !== act);
  for (const action of act.covers) uncover(limits, action);
}

/** What stands twice from now on is none of this action's doing. */
function uncover(limits: Limits, action: Limited): void {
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
  if (!action || TAKEN_BACK.has(action.name)) return excess <= (limits.held.get(word)?.excess ?? 0);
  limits.held.set(word, { action, excess });
  limits.found[action.name].add(word);
  return true;
}

const wroteSince = (gone: Gone, p: string, who: string, writes: number): boolean => (gone.edits.get(p)?.get(who) ?? 0) > writes;
/** A hint for whoever traces a word doubled: the chapter it stood in was split or merged first and written in after by the other device, which had heard of it, with no settle between. It excuses nothing. */
export function writtenAfter({ acts }: Limits, gone: Gone, word: string): string | null {
  const act = acts.find(({ p, page, writes, others, covered, met, name }) => !covered && name !== 'Twin-Chapter-Doubles-What-Is-Written-On' && !met && wordsIn(page).includes(word) && others.some((who) => wroteSince(gone, p, who, writes)));
  return act ? `${act.others.filter((who) => wroteSince(gone, act.p, who, act.writes)).join()} wrote in ${act.p} after it was split or merged at step ${act.step}` : null;
}

/** A settle is over: every copy has met, so what no window writes from an older page is doubled by none of the actions before it. `doubled` are the words that still stand twice. */
export function settled(limits: Limits, doubled: ReadonlySet<string>): void {
  limits.marks.clear();
  for (const act of limits.acts) { act.met = true; act.covered = false; }
  for (const word of limits.held.keys()) if (!doubled.has(word)) limits.held.delete(word);
}

export interface LimitReport { count: number; words: Record<LimitName, string[]> }
export const limitReport = ({ found }: Limits): LimitReport => ({
  count: new Set(Object.values(found).flatMap((words) => [...words])).size,
  words: byName((name) => [...found[name]]),
});
