// An edit collected as deletions and insertions against one source. Callers
// never have to reason about offsets moving under them; they are all original.

import type { Range } from './model.ts';

export interface Change {
  from: number;
  to: number;
  insert: string;
}

export function applyChanges(source: string, changes: readonly Change[]): string {
  let out = "";
  let done = 0;
  for (const c of changes) {
    out += source.slice(done, c.from) + c.insert;
    done = c.to;
  }
  return out + source.slice(done);
}

/** How many characters two texts start with alike, up to `most`. */
function sameStart(a: string, b: string, most: number): number {
  let n = 0;
  while (n < most && a[n] === b[n]) n++;
  return n;
}

/** How many characters two texts end with alike, up to `most`. */
function sameEnd(a: string, b: string, most: number): number {
  let n = 0;
  while (n < most && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

/** The one span where two texts differ: of the places that give the same text the last, or the first when `early`. */
export function difference(was: string, now: string, early = false): Change | null {
  if (was === now) return null;
  const most = Math.min(was.length, now.length);
  const lead = early ? 0 : sameStart(was, now, most);
  const tail = sameEnd(was, now, most - lead);
  const from = early ? sameStart(was, now, most - tail) : lead;
  return { from, to: was.length - tail, insert: now.slice(from, now.length - tail) };
}

/** Pieces of two texts to compare at most, each against every other. */
const MOST = 1_000_000;
const lines = (text: string): string[] => text.split(/(?<=\n)/);
/** Tags, words and the characters between them. */
const words = (text: string): string[] => text.match(/<[^<>]*>|&#?\w+;|[\p{L}\p{M}\p{N}_]+|[\s\S]/gu) ?? [];

/** Pieces of one text that stand in place of pieces of another. */
interface Swap {
  gone: Range;
  come: Range;
}

/** Where each piece is that a list has once. */
function onlyOnce(list: readonly string[]): Map<string, number> {
  const at = new Map<string, number>();
  list.forEach((piece, i) => at.set(piece, at.has(piece) ? -1 : i));
  return new Map([...at].filter(([, i]) => i >= 0));
}

/** The piece nearest the middle that two lists each have once, by which both can be cut in two. */
function middle(a: readonly string[], b: readonly string[]): [number, number] | null {
  const inB = onlyOnce(b);
  const off = (i: number) => Math.abs(i - a.length / 2);
  const shared = [...onlyOnce(a)].flatMap(([piece, i]): [number, number][] => (inB.has(piece) ? [[i, inB.get(piece)!]] : []));
  return shared.reduce<[number, number] | null>((best, pair) => (best && off(best[0]) <= off(pair[0]) ? best : pair), null);
}

/** The pieces two lists have in common, in pairs and in order. Of pieces that repeat, the first are taken for the same. */
function inBoth(a: readonly string[], b: readonly string[]): [number, number][] {
  if (a.length * b.length > MOST) {
    const cut = middle(a, b);
    if (!cut) return [];
    const [i, j] = cut;
    return [...inBoth(a.slice(0, i), b.slice(0, j)), cut, ...inBoth(a.slice(i + 1), b.slice(j + 1)).map(([m, n]): [number, number] => [m + i + 1, n + j + 1])];
  }
  // how many pieces the rest of each has in common, from each pair of lines on
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  }
  const pairs: [number, number][] = [];
  for (let [i, j] = [0, 0]; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (common[i + 1]![j]! >= common[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

/** Where two lists differ, in order. */
function swaps(a: readonly string[], b: readonly string[]): Swap[] {
  const out: Swap[] = [];
  let [i, j] = [0, 0];
  for (const [nextI, nextJ] of [...inBoth(a, b), [a.length, b.length] as const]) {
    if (nextI > i || nextJ > j) out.push({ gone: { from: i, to: nextI }, come: { from: j, to: nextJ } });
    [i, j] = [nextI + 1, nextJ + 1];
  }
  return out;
}

/** The same, but the last of pieces that repeat are taken for the same. */
function lastSwaps(a: readonly string[], b: readonly string[]): Swap[] {
  const back = ({ from, to }: Range, { length }: readonly string[]): Range => ({ from: length - to, to: length - from });
  return swaps(a.toReversed(), b.toReversed()).map(({ gone, come }) => ({ gone: back(gone, a), come: back(come, b) })).reverse();
}

/** The changes that make one list of pieces of another, the first starting at `start` in the text. */
function changed(a: readonly string[], b: readonly string[], start: number, early: boolean): Change[] {
  const ends = [start];
  for (const piece of a) ends.push(ends.at(-1)! + piece.length);
  return (early ? lastSwaps : swaps)(a, b).map(({ gone, come }) => ({ from: ends[gone.from]!, to: ends[gone.to]!, insert: b.slice(come.from, come.to).join("") }));
}

/** Spaces and punctuation, with no word or tag among them. */
const BETWEEN = /^(?:&#?\w+;|[^\p{L}\p{M}\p{N}_<>])*$/u;
/** Tags, with no word round or among them. */
const ONLY_TAGS = /^(?:\s*<[^<>]*>)+\s*$/;

/** Changes with only spaces and punctuation between them as one, but for a tag that changes by itself: whoever writes a phrase anew writes those too, and undo is not to take them out from between the new words. */
function joined(was: string, changes: readonly Change[]): Change[] {
  const tags = ({ from, to, insert }: Change) => ONLY_TAGS.test(was.slice(from, to) + insert);
  return changes.reduce<Change[]>((out, change) => {
    const last = out.at(-1);
    const between = last ? was.slice(last.to, change.from) : "";
    if (!last || !BETWEEN.test(between) || tags(last) || tags(change)) return [...out, change];
    return [...out.slice(0, -1), { from: last.from, to: change.to, insert: last.insert + between + change.insert }];
  }, []);
}

/** A change that only puts in or takes out letters of a word, as just those. A word that stands for another is left whole, though they start or end alike, and so is a tag. */
function trimmed(was: string, { from, to, insert }: Change, early: boolean): Change {
  const gone = was.slice(from, to);
  const change = /[<>&]/.test(gone + insert) ? null : difference(gone, insert, early);
  return change && (!change.insert || change.from === change.to) ? { ...change, from: from + change.from, to: from + change.to } : { from, to, insert };
}

/**
 * Where two texts differ, line by line and word by word in those, so that whatever stands unchanged
 * between two changes is left alone: what is drawn of it, the caret in it, and what undo knows of it.
 * Of the places that give the same text each change has the last, or the first when `early`.
 */
export function differences(was: string, now: string, early = false): Change[] {
  const whole = difference(was, now, early);
  if (!whole) return [];
  // asked to look from before the start, lastIndexOf looks at the first letter
  const start = whole.from && was.lastIndexOf("\n", whole.from - 1) + 1;
  const tail = was.length - (was.indexOf("\n", whole.to) + 1 || was.length);
  return changed(lines(was.slice(start, was.length - tail)), lines(now.slice(start, now.length - tail)), start, early)
    .flatMap(({ from, to, insert }) => joined(was, changed(words(was.slice(from, to)), words(insert), from, early)))
    .map((change) => trimmed(was, change, early));
}

/** Where two texts differ on each side of a place at `at` in the first and `to` in the second, each as far from it as can be. */
export function differencesRound(was: string, now: string, at: number, to: number): Change[] {
  const after = differences(was.slice(at), now.slice(to));
  return [...differences(was.slice(0, at), now.slice(0, to), true), ...after.map((c) => ({ ...c, from: c.from + at, to: c.to + at }))];
}

export class Patch {
  private readonly cuts: Range[] = [];
  private readonly adds: { at: number; text: string }[] = [];

  readonly source: string;

  constructor(source: string) {
    this.source = source;
  }

  delete(from: number, to: number): void {
    if (to > from) this.cuts.push({ from, to });
  }

  /** Text goes before the original character at `at`; same-place inserts keep call order. */
  insert(at: number, text: string): void {
    if (text) this.adds.push({ at, text });
  }

  /** The deletions as sorted, disjoint ranges. */
  deleted(): Range[] {
    const out: Range[] = [];
    for (const cut of [...this.cuts].sort((a, b) => a.from - b.from || a.to - b.to)) {
      const last = out.at(-1);
      if (last && cut.from <= last.to) last.to = Math.max(last.to, cut.to);
      else out.push({ ...cut });
    }
    return out;
  }

  /** What would be left of a source range, ignoring insertions. */
  remaining(from: number, to: number): string {
    let out = "";
    let at = from;
    for (const cut of this.deleted()) {
      if (cut.to <= at || cut.from >= to) continue;
      out += this.source.slice(at, Math.max(at, cut.from));
      at = cut.to;
    }
    return out + this.source.slice(at, Math.max(at, to));
  }

  touches(from: number, to: number): boolean {
    return this.cuts.some((c) => c.from < to && c.to > from);
  }

  insertsWithin(from: number, to: number): boolean {
    return this.adds.some((a) => a.at >= from && a.at <= to);
  }

  changes(): Change[] {
    const cuts = this.deleted();
    const at = new Map<number, Change>();
    for (const cut of cuts) at.set(cut.from, { from: cut.from, to: cut.to, insert: "" });
    for (const add of this.adds) {
      // Text aimed inside a deletion lands where the deletion starts.
      const pos = cuts.find((c) => c.from < add.at && add.at < c.to)?.from ?? add.at;
      const change = at.get(pos) ?? { from: pos, to: pos, insert: "" };
      change.insert += add.text;
      at.set(pos, change);
    }
    return [...at.values()].sort((a, b) => a.from - b.from || a.to - b.to);
  }

  /** Where an original position ends up. assoc > 0 puts it after text inserted there. */
  map(pos: number, assoc: -1 | 1 = -1): number {
    let shift = 0;
    for (const c of this.changes()) {
      if (c.from > pos || (c.from === pos && assoc < 0)) break;
      if (c.to > pos) return c.from + shift + (assoc > 0 ? c.insert.length : 0);
      shift += c.insert.length - (c.to - c.from);
    }
    return pos + shift;
  }
}
