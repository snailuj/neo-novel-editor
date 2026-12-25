// The note matcher, run in the window at every key press: which names hold what was typed,
// which fits best, and which of its letters to underline. Pure, and it takes in nothing
// that reads the disk.
//
// Letters are compared as search compares them (case, accents and curly quotes set aside).
// Every name is given a level first; ranges are worked out only for the rows that are kept,
// since a short query puts most of a library in some level.
import { fold, foldQuery, originalSpan, type Folded } from '../search/fold.ts';
import type { NameRow } from './types.ts';

export interface Match {
  row: NameRow;
  /** The old name that matched; null when it was the title. */
  alias: string | null;
  /** [from, to) pairs to underline, in the matched name as written. */
  ranges: [number, number][];
}

export interface MatchOptions {
  /** Ids of the notes opened lately, the latest first. */
  recent?: readonly string[];
  limit?: number;
}

const LIMIT = 50;
const [EXACT, STARTS, WORDS, CONTAINS, IN_ORDER] = [0, 1, 2, 3, 4];
/** What a letter is worth where ranges are chosen: at a word's start, and next to the one before. */
const AT_START = 8;
const RUN = 5;

interface Name extends Folded {
  raw: string;
  alias: string | null;
  starts: number[];
}

interface Query {
  text: string;
  /** Longest first: a short word then takes whatever word the long ones left. */
  words: string[];
  letters: string;
}

interface Hit { row: NameRow; name: Name; level: number }

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const WORD = /[\p{L}\p{N}]/u;
const inWord = (ch: string | undefined) => ch !== undefined && WORD.test(ch);

// an apostrophe inside a word does not part it: the s of keeper's starts nothing
const startsWord = (text: string, i: number) =>
  inWord(text[i]) && !inWord(text[i - 1]) && !(text[i - 1] === "'" && inWord(text[i - 2]));

// rows are asked for once and matched at many key presses
const prepared = new WeakMap<NameRow, Name[]>();

function namesOf(row: NameRow): Name[] {
  let names = prepared.get(row);
  if (!names) {
    names = [null, ...row.aliases].map((alias) => {
      const raw = alias ?? row.title;
      const { text, at } = fold(raw);
      return { raw, alias, text, at, starts: [...text].flatMap((_, i) => (startsWord(text, i) ? [i] : [])) };
    });
    prepared.set(row, names);
  }
  return names;
}

/** Where each query word starts a word of its own, or null when one finds none. */
function wordSpans(name: Name, words: readonly string[]): [number, number][] | null {
  const taken = new Set<number>();
  const spans: [number, number][] = [];
  for (const word of words) {
    const at = name.starts.find((i) => !taken.has(i) && name.text.startsWith(word, i));
    if (at === undefined) return null;
    taken.add(at);
    spans.push([at, at + word.length]);
  }
  return spans;
}

function inOrder(text: string, letters: string): boolean {
  let from = 0;
  for (let i = 0; i < letters.length; i++) {
    from = text.indexOf(letters[i]!, from) + 1;
    if (!from) return false;
  }
  return true;
}

function levelOf(name: Name, q: Query): number | null {
  if (name.text === q.text) return EXACT;
  if (name.text.startsWith(q.text)) return STARTS;
  if (wordSpans(name, q.words)) return WORDS;
  if (name.text.includes(q.text)) return CONTAINS;
  return inOrder(name.text, q.letters) ? IN_ORDER : null;
}

/** For one letter, the best score of ending it at each place, given the letter before; and where that came from. */
function step(name: Name, letter: string, before: number[], starts: ReadonlySet<number>): { score: number[]; from: number[] } {
  const score = before.map(() => -Infinity);
  const from = before.map(() => -1);
  let far = -Infinity;
  let farAt = -1;
  for (let j = 1; j < before.length; j++) {
    if (j > 1 && before[j - 2]! > far) [far, farAt] = [before[j - 2]!, j - 2];
    if (name.text[j] !== letter) continue;
    const run = before[j - 1]! + RUN;
    const [best, at] = run >= far ? [run, j - 1] : [far, farAt];
    if (best === -Infinity) continue;
    score[j] = best + (starts.has(j) ? AT_START : 0);
    from[j] = at;
  }
  return { score, from };
}

/** The letters in order, placed to sit on word starts and in runs; the earliest of equal places. */
function scattered(name: Name, letters: string): [number, number][] {
  const starts = new Set(name.starts);
  let score = Array.from(name.text, (ch, j) => (ch === letters[0] ? (starts.has(j) ? AT_START : 0) : -Infinity));
  const back: number[][] = [];
  for (let i = 1; i < letters.length; i++) {
    const next = step(name, letters[i]!, score, starts);
    score = next.score;
    back.push(next.from);
  }
  let at = score.indexOf(Math.max(...score));
  const spans: [number, number][] = [[at, at + 1]];
  for (const from of back.reverse()) {
    at = from[at]!;
    spans.push([at, at + 1]);
  }
  return spans;
}

function spansOf({ name, level }: Hit, q: Query): [number, number][] {
  if (level <= STARTS) return [[0, q.text.length]];
  if (level === WORDS) return wordSpans(name, q.words)!;
  if (level === IN_ORDER) return scattered(name, q.letters);
  const at = name.starts.find((i) => name.text.startsWith(q.text, i)) ?? name.text.indexOf(q.text);
  return [[at, at + q.text.length]];
}

/** Ranges of the folded name as ranges of the name as written, touching ones joined. */
function written(name: Name, spans: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) {
    const { off, len } = originalSpan(name.raw, name.at, a, b);
    let to = off + len;
    // an accent written as a mark of its own stays with its letter
    while (/^\p{M}/u.test(name.raw.slice(to))) to++;
    const last = out.at(-1);
    if (last && off <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([off, to]);
  }
  return out;
}

const isAlias = (name: Name) => (name.alias === null ? 0 : 1);
const sameNote = (a: Hit, b: Hit) => a.level - b.level || isAlias(a.name) - isAlias(b.name)
  || a.name.raw.length - b.name.raw.length || byText(a.name.text, b.name.text);

function bestOf(row: NameRow, q: Query): Hit | null {
  let best: Hit | null = null;
  for (const name of namesOf(row)) {
    const level = levelOf(name, q);
    if (level === null) continue;
    const hit = { row, name, level };
    if (!best || sameNote(hit, best) < 0) best = hit;
  }
  return best;
}

export function match(rows: readonly NameRow[], query: string, options: MatchOptions = {}): Match[] {
  const { recent = [], limit = LIMIT } = options;
  const ranks = new Map(recent.map((id, i) => [id, i]));
  const rank = (row: NameRow) => ranks.get(row.id) ?? ranks.size;
  const text = foldQuery(query);
  if (!text) {
    return [...rows].sort((a, b) => rank(a) - rank(b) || b.mtime - a.mtime || byText(a.title, b.title) || byText(a.id, b.id))
      .slice(0, limit).map((row) => ({ row, alias: null, ranges: [] }));
  }
  const words = text.split(' ').sort((a, b) => b.length - a.length);
  const q = { text, words, letters: text.replaceAll(' ', '') };
  const hits = rows.flatMap((row) => bestOf(row, q) ?? []);
  hits.sort((a, b) => a.level - b.level || isAlias(a.name) - isAlias(b.name) || rank(a.row) - rank(b.row)
    || a.name.raw.length - b.name.raw.length || byText(a.name.text, b.name.text) || byText(a.row.title, b.row.title) || byText(a.row.id, b.row.id));
  return hits.slice(0, limit).map((hit) => ({ row: hit.row, alias: hit.name.alias, ranges: written(hit.name, spansOf(hit, q)) }));
}
