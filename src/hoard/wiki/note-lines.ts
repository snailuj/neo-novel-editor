// A note's text cut into lines, cells and sentences, and where each of them stands in another
// text of the same note. Pure.

const CLOSED = '<\\/(?:p|li|h[1-6]|tr|div|blockquote|dt|dd|pre|caption|figcaption)\\s*>|<[bh]r\\b[^>]*>';
// a row is one line however many it is written over; a picture in it can be millions of letters
const ROW = '<tr\\b(?:[^<]+|<(?!\\/?(?:tr|table|thead|tbody|tfoot)\\b))*(?:<\\/tr\\s*>)?';
const LINE = new RegExp(`(?:${ROW}|[^\\n]*?(?:${CLOSED}|\\n|(?=<tr\\b)|$))\\s*`, 'gi');
const CELL = /[\s\S]*?(?:<\/t[dh]\s*>\s*|$)/gi;
const SENTENCE = /[\s\S]*?(?:[.!?…]["'’”)\]]*\s+|$)/g;

const cut = (by: RegExp) => (html: string) => (html.match(by) ?? []).filter(Boolean);

/** A note's lines: its rows, paragraphs, items and headings, each with the space after it. */
export const lines = cut(LINE);
export const cells = cut(CELL);
export const sentences = cut(SENTENCE);

/** A stretch of two lists: `a` up to `b` of the first, `c` up to `d` of the second. */
type Stretch = [a: number, b: number, c: number, d: number];
type Pair = [i: number, k: number];

/** Where a part stands, by its text, when it stands there once; -1 when more often. */
function onlyAt(parts: readonly string[], from: number, to: number): Map<string, number> {
  const at = new Map<string, number>();
  for (let i = from; i < to; i++) at.set(parts[i]!, at.has(parts[i]!) ? -1 : i);
  return at;
}

/** The parts that stand once in each of the two stretches. */
function onceInBoth(was: readonly string[], now: readonly string[], [a, b, c, d]: Stretch): Pair[] {
  const there = onlyAt(now, c, d);
  return [...onlyAt(was, a, b)].flatMap(([text, i]): Pair[] => {
    const k = there.get(text) ?? -1;
    return i < 0 || k < 0 ? [] : [[i, k]];
  });
}

/** Of pairs in the order of the first list, those that no other has been moved across. */
function unmoved(pairs: Pair[]): Pair[] {
  const lowest = pairs.map(([, k]) => k);
  for (let n = lowest.length - 2; n >= 0; n--) lowest[n] = Math.min(lowest[n]!, lowest[n + 1]!);
  let highest = -1;
  return pairs.filter(([, k], n) => {
    const held = highest < k && lowest[n] === k;
    highest = Math.max(highest, k);
    return held;
  });
}

/** The stretches between pairs that hold their place. */
function between([a, b, c, d]: Stretch, held: Pair[]): Stretch[] {
  const ends: Pair[] = [[a - 1, c - 1], ...held, [b, d]];
  return ends.slice(1).map(([i, k], n): Stretch => [ends[n]![0] + 1, i, ends[n]![1] + 1, k]);
}

/**
 * Where each part of `was` stands in `now`; undefined for one that is gone, or that cannot be
 * told from another like it. A part that stands once in both is found wherever it was moved to.
 * One changed is found when nothing else is different between its neighbours.
 */
export function places(was: readonly string[], now: readonly string[]): Array<number | undefined> {
  const [x, y] = [was.map((part) => part.trim()), now.map((part) => part.trim())];
  const at = new Array<number | undefined>(x.length).fill(undefined);
  const taken = new Set<number>();
  const put = (i: number, k: number) => {
    if (at[i] !== undefined || taken.has(k)) return;
    at[i] = k;
    taken.add(k);
  };
  const left: Stretch[] = [[0, x.length, 0, y.length]];
  while (left.length) {
    const stretch = left.pop()!;
    const pairs = onceInBoth(x, y, stretch);
    for (const [i, k] of pairs) put(i, k);
    const held = unmoved(pairs);
    if (held.length) left.push(...between(stretch, held));
    else sameBut(x, y, stretch, put);
  }
  return at;
}

/** Two stretches of one length where one part differs, or none: each part is found at its own place. */
function sameBut(x: readonly string[], y: readonly string[], [a, b, c, d]: Stretch, put: (i: number, k: number) => void) {
  if (b - a !== d - c) return;
  let differ = 0;
  for (let n = 0; n < b - a; n++) if (x[a + n] !== y[c + n]) differ++;
  if (differ < 2) for (let n = 0; n < b - a; n++) put(a + n, c + n);
}

/** The stretches where two lists differ, in order. */
export function changes(was: readonly string[], now: readonly string[], [a, b, c, d]: Stretch = [0, was.length, 0, now.length]): Stretch[] {
  while (a < b && c < d && was[a] === now[c]) { a++; c++; }
  while (a < b && c < d && was[b - 1] === now[d - 1]) { b--; d--; }
  if (a === b && c === d) return [];
  const held = a === b || c === d ? [] : unmoved(onceInBoth(was, now, [a, b, c, d]));
  if (!held.length) return [[a, b, c, d]];
  return between([a, b, c, d], held).flatMap((stretch) => changes(was, now, stretch));
}

/** Where a place in a text is after a change: in its own line, wherever that now stands; null when that line was changed, is gone, or cannot be told. */
export function followed(offset: number, was: string, now: string): number | null {
  const [before, after] = [lines(was), lines(now)];
  let i = 0;
  let from = 0;
  while (i < before.length - 1 && from + before[i]!.length <= offset) from += before[i++]!.length;
  const k = places(before, after)[i];
  if (k === undefined || before[i]!.trimEnd() !== after[k]!.trimEnd()) return null;
  const start = after.slice(0, k).join('').length;
  return start + Math.min(offset - from, after[k]!.length);
}
