// The doublings that will not be fixed, and the words each accounts for. A window that splits a
// chapter, or runs it into the one above, while the other device's writing in it is not on the
// window's page, leaves the chapter's words standing twice; so does the other device when it writes
// in the chapter after that, or puts it back, not having heard of it. The step records the first as
// it acts, and the write the second; the oracle excuses the words the chapter had when it was split
// or merged, up to the next settle, and no others. A settle does not make every window look, so
// one that still has the whole chapter before it can double it later. No word lost is ever excused.
// A split taken back is a merge of the chapter it made. A twin, the other device's version kept as
// a chapter of its own, is a copy of what the other device goes on writing after. Two devices that
// run one chapter into the one above, neither having heard of the other, have its words in both.
// A clash is a limit narrower than those: it speaks only where none of them does, for the words of
// the one chapter that both devices had, each of which may stand once too many and no more, and
// only when no save of either act was refused by a disk.
import { chapterIn } from './books.ts';
import type { Gone } from './gone.ts';
import { hadHeard, type Knew } from './heard.ts';
import type { LetGo } from './old-copy.ts';
import { wordsIn } from './oracle.ts';

const LIMITS = [
  // the other device had written in the chapter by the time it was split or merged
  'Split-Of-A-Changed-Chapter-Doubles', 'Merge-Of-A-Changed-Chapter-Doubles',
  // it wrote after that, and could not see it yet
  'Late-Write-In-A-Split-Chapter-Doubles', 'Late-Write-In-A-Merged-Chapter-Doubles',
  'Undone-Split-Of-A-Changed-Chapter-Doubles', 'Late-Write-In-An-Undone-Split-Doubles',
  // both devices typed in one chapter at once, and the other wrote on in it after the version of its that was kept as a chapter
  'Twin-Chapter-Doubles-What-Is-Written-On',
  // both devices ran one chapter into the one above, neither having heard of the other, and one of them may have taken that back
  'Both-Act-On-One-Chapter-Doubles',
  // a clash: one device took a split back, and the other, neither having heard of the other, ran the chapter it had made into the one above
  'Undone-Split-Against-A-Merge',
  // a clash: one split a chapter the server then refused, and deleted it, and the other, which had let the whole of it go unheard, sent its old copy again (old-copy.ts)
  'Old-Copy-Outlives-A-Split-And-Delete',
] as const;
export type LimitName = (typeof LIMITS)[number];
/** The limits taken back: a doubling under one named here fails its history again. */
const TAKEN_BACK: ReadonlySet<LimitName> = new Set<LimitName>([]);
const TWIN = 'Twin-Chapter-Doubles-What-Is-Written-On';
const BOTH = 'Both-Act-On-One-Chapter-Doubles';
const [UNDONE, MERGE] = ['Undone-Split-Of-A-Changed-Chapter-Doubles', 'Merge-Of-A-Changed-Chapter-Doubles'] as const;
/** What a split or a merge is called when the write that doubles it came later. */
const LATE = { 'Split-Of-A-Changed-Chapter-Doubles': 'Late-Write-In-A-Split-Chapter-Doubles', 'Merge-Of-A-Changed-Chapter-Doubles': 'Late-Write-In-A-Merged-Chapter-Doubles', 'Undone-Split-Of-A-Changed-Chapter-Doubles': 'Late-Write-In-An-Undone-Split-Doubles', 'Twin-Chapter-Doubles-What-Is-Written-On': 'Twin-Chapter-Doubles-What-Is-Written-On' } as const;
const byName = <T>(of: (name: LimitName) => T) => Object.fromEntries(LIMITS.map((name) => [name, of(name)])) as Record<LimitName, T>;

/** One action of a window that the limit covers. */
export interface Limited { name: LimitName; words: string[]; was: Map<string, Limited | undefined> }

export interface Limits {
  /** The words covered since the last settle, each by the last action on it. */
  marks: Map<string, Limited>;
  /** The words of each clash since the last settle, and the chapter it was over. */
  clashes: Map<string, { action: Limited; p: string }>;
  /** Each device's last delete of a chapter, unless it has written there since. By the next settle all have heard of it. */
  letGo: Map<string, Map<string, LetGo>>;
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
  /** Who did it, and how many changes of chapters there had been by then. */
  by: string; writes: number;
  /** The other devices, and whether a copy of the book shows this was done. */
  others: string[]; shows(copy: Copy): boolean;
  /** The words a split or a merge took to another chapter; none are named for a split taken back, or a twin. */
  went?: readonly string[];
  /** The chapter a split made. */
  made?: string;
  /** The server refused what the split left of the chapter. */
  refused?: true;
  /** What the limit has covered of it: once at most between two settles, and `covered` while it does. */
  covers: Limited[]; covered?: boolean;
  /** Every copy has met since: only a window that has not looked can still lack it. */
  met?: true;
  /** The chapter came back into the window's own list, which doubles it whoever wrote in it. */
  relisted?: true;
  /** The disk refused a save of it, so it was done by half: no clash is over that. */
  stopped?: true;
}

export const newLimits = (): Limits => ({
  marks: new Map(), clashes: new Map(), letGo: new Map(), acts: [], held: new Map(),
  found: byName(() => new Set<string>()),
});

/** A page as a window read it: the chapter, and what its device knew of that then. */
export interface Held { p: string; knew: Knew }

/** Whether another device wrote in the chapter, and the one that holds the page had not heard of it: the last it had of the chapter was from before that. */
export const changedByOther = (gone: Gone, { p, knew }: Held, other: string): boolean => !hadHeard(knew, other, gone.edits.get(p)?.get(other) ?? 0);

const wordsUnder = ({ marks }: Limits, name: LimitName): string[] => [...marks].filter(([, action]) => action.name === name).map(([word]) => word);

/** The action covers these words from now to the next settle, but for the ones in `spared`, which another covers. */
function cover(limits: Limits, name: LimitName, page: string, spared: ReadonlySet<string> = new Set()): Limited {
  const words = [...new Set(wordsIn(page))].filter((w) => !spared.has(w));
  const action: Limited = { name, words, was: new Map(words.map((w) => [w, limits.marks.get(w)])) };
  for (const w of words) limits.marks.set(w, action);
  return action;
}

function coverAct(limits: Limits, act: Act, name: LimitName, spared?: ReadonlySet<string>): void {
  if (act.covered) return;
  act.covered = true;
  act.covers.push(cover(limits, name, act.page, spared));
}

/** A window split or merged a chapter; `changed`: with writing of the other device's in it that its page lacks. */
export function acted(limits: Limits, act: Act, changed: boolean): Act {
  limits.acts.push(act);
  if (changed) coverAct(limits, act, act.name);
  return act;
}

/** Of the merges of this chapter that stand, is one another device's that the holder had not heard of? */
export const mergedByOther = ({ acts }: Limits, { p, knew }: Held, who: string): boolean =>
  acts.some((act) => act.name === MERGE && act.p === p && act.by !== who && !hadHeard(knew, act.by, act.writes + 1));

/** Two devices each ran the chapter into the one above, and this is the second, which had not heard of the first. It holds if either takes its own back: that undoes one of two. */
export function bothActed(limits: Limits, page: string): void {
  cover(limits, BOTH, page);
}

/** The words of a chapter that a clash has stand once too many, from now to the next settle. */
export function clash(limits: Limits, name: LimitName, p: string, words: string[]): void {
  const action: Limited = { name, words, was: new Map() };
  for (const w of words) limits.clashes.set(w, { action, p });
}

/**
 * A device runs the chapter into the one above, or takes back the split that made it, and another device has done the
 * other of the two unheard. `knew` is what the device has heard by now, its window or not: its own acts are among
 * that, and after a settle everyone's. The words that both had in the chapter stand in both places.
 */
export function clashesOver(limits: Limits, name: Act['name'], { p, knew }: Held, page: string): void {
  const other = name === UNDONE ? MERGE : name === MERGE ? UNDONE : null;
  const act = limits.acts.find((a) => a.name === other && a.p === p && !a.stopped && !hadHeard(knew, a.by, a.writes + 1));
  if (act) clash(limits, 'Undone-Split-Against-A-Merge', p, wordsIn(act.page).filter((x) => wordsIn(page).includes(x)));
}

/** The disk refused a save by which `who` took the chapter out: what is doubled over it is that refusal's doing. */
export function stopped(limits: Limits, p: string, who: string): void {
  for (const act of limits.acts) if (act.p === p && act.by === who) act.stopped = true;
  for (const [word, over] of limits.clashes) if (over.p === p) limits.clashes.delete(word);
}

/** Someone about to write in a chapter: the book as they have it before them, and what they had heard of the chapter as they last read it. `inWindow`: that is a window, which a settle need not have made look. */
export interface Writer { who: string; copy: Copy; knew: Knew; inWindow?: boolean }

const SPLIT = 'Split-Of-A-Changed-Chapter-Doubles';
/**
 * The writer had not heard of a split or a merge since the last settle, though their list looks as if they had, and what
 * they write doubles it: they took the chapter out themselves and put it back, or their page still has words a split took
 * from it. One that still has a merged chapter below the page its words are on has them twice before writing: that is a fault.
 */
function writesUnheard(act: Act, { copy, knew }: Writer): boolean {
  if (!act.went || act.met || hadHeard(knew, act.by, act.writes + 1)) return false;
  const { id } = chapterIn(act.p)!;
  return !copy.order.includes(id) || (act.name === SPLIT && wordsIn(copy.text(id) ?? '').some((x) => act.went!.includes(x)));
}

/** The chapter `p` is about to be written in: a split or a merge of it which the writer's copy does not show, or which they had not heard of, is now one of a changed chapter. */
export function writtenIn(limits: Limits, p: string, writer: Writer): void {
  const { who, copy, inWindow = false } = writer;
  limits.letGo.get(p)?.delete(who);
  for (const act of limits.acts) {
    if (act.p !== p || !act.others.includes(who) || act.relisted) continue;
    if ((inWindow || !act.met) && !act.shows(copy)) coverAct(limits, act, LATE[act.name]);
    else if (writesUnheard(act, writer)) coverAct(limits, act, LATE[act.name], new Set(wordsUnder(limits, BOTH)));
  }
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
  const action = limits.marks.get(word) ?? (excess <= 1 ? limits.clashes.get(word)?.action : undefined);
  if (!action || TAKEN_BACK.has(action.name)) return excess <= (limits.held.get(word)?.excess ?? 0);
  limits.held.set(word, { action, excess });
  limits.found[action.name].add(word);
  return true;
}

const wroteSince = (gone: Gone, p: string, who: string, writes: number): boolean => (gone.edits.get(p)?.get(who) ?? 0) > writes;
/** A hint for whoever traces a word doubled: the chapter it stood in was split or merged first and written in after by the other device, which had heard of it, with no settle between. It excuses nothing. */
export function writtenAfter({ acts }: Limits, gone: Gone, word: string): string | null {
  const act = acts.find(({ p, page, writes, others, covered, met, name }) => !covered && name !== TWIN && !met && wordsIn(page).includes(word) && others.some((who) => wroteSince(gone, p, who, writes)));
  return act ? `${act.others.filter((who) => wroteSince(gone, act.p, who, act.writes)).join()} wrote in ${act.p} after it was split or merged at step ${act.step}` : null;
}

/** A settle is over: every copy has met, so what no window writes from an older page is doubled by none of the actions before it. `doubled` are the words that still stand twice. */
export function settled(limits: Limits, doubled: ReadonlySet<string>): void {
  limits.marks.clear();
  limits.clashes.clear();
  for (const act of limits.acts) { act.met = true; act.covered = false; }
  for (const word of limits.held.keys()) if (!doubled.has(word)) limits.held.delete(word);
}

export interface LimitReport { count: number; words: Record<LimitName, string[]> }
export const limitReport = ({ found }: Limits): LimitReport => ({
  count: new Set(Object.values(found).flatMap((words) => [...words])).size,
  words: byName((name) => [...found[name]]),
});
