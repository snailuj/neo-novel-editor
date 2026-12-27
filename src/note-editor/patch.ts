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

/** Lines of two texts to compare at most, one against the other. */
const MOST = 1_000_000;
const lines = (text: string): string[] => text.split(/(?<=\n)/);

/** Lines of one text that stand in place of lines of another. */
interface Swap {
  gone: Range;
  come: Range;
}

/** The lines two lists have in common, in pairs and in order. Of lines that repeat, the first are taken for the same. */
function inBoth(a: readonly string[], b: readonly string[]): [number, number][] {
  // how many lines the rest of each has in common, from each pair of lines on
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

/** Where two lists of lines differ, in order. */
function swaps(a: readonly string[], b: readonly string[]): Swap[] {
  const out: Swap[] = [];
  let [i, j] = [0, 0];
  for (const [nextI, nextJ] of [...inBoth(a, b), [a.length, b.length] as const]) {
    if (nextI > i || nextJ > j) out.push({ gone: { from: i, to: nextI }, come: { from: j, to: nextJ } });
    [i, j] = [nextI + 1, nextJ + 1];
  }
  return out;
}

/** The same, but the last of lines that repeat are taken for the same. */
function lastSwaps(a: readonly string[], b: readonly string[]): Swap[] {
  const back = ({ from, to }: Range, { length }: readonly string[]): Range => ({ from: length - to, to: length - from });
  return swaps(a.toReversed(), b.toReversed()).map(({ gone, come }) => ({ gone: back(gone, a), come: back(come, b) })).reverse();
}

/**
 * Where two texts differ, a run of lines at a time, so that whatever stands unchanged between
 * two changes is left alone: what is drawn of it, the caret in it, and what undo knows of it.
 * Of the places that give the same text each change has the last, or the first when `early`.
 */
export function differences(was: string, now: string, early = false): Change[] {
  const whole = difference(was, now, early);
  if (!whole) return [];
  // asked to look from before the start, lastIndexOf looks at the first letter
  const start = whole.from && was.lastIndexOf("\n", whole.from - 1) + 1;
  const tail = was.length - (was.indexOf("\n", whole.to) + 1 || was.length);
  const [a, b] = [lines(was.slice(start, was.length - tail)), lines(now.slice(start, now.length - tail))];
  if (a.length * b.length > MOST) return [whole];
  const text = (list: readonly string[], { from, to }: Range) => list.slice(from, to).join("");
  return (early ? lastSwaps : swaps)(a, b).flatMap(({ gone, come }) => {
    const at = start + text(a, { from: 0, to: gone.from }).length;
    const change = difference(text(a, gone), text(b, come), early);
    return change ? [{ from: at + change.from, to: at + change.to, insert: change.insert }] : [];
  });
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
