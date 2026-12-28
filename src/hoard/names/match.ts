// The note matcher, run in the window at every key press: which names hold what was typed,
// which fits best, and which of its letters to underline. Pure, and it takes in nothing
// that reads the disk.
//
// Letters are compared as search compares them (case, accents and curly quotes set aside).
// Every name is given a level first; ranges are worked out only for the rows that are kept,
// since a short query puts most of a library in some level.
//
// Every place and length here counts UTF-16 units, as a string's own do; a name is only
// ever gone through a whole letter at a time, so no range parts one of two units.
import { fold, foldQuery, originalSpan, type Folded } from '../search/fold.ts';
import { isStarted, type NameRow } from './types.ts';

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
  /** An order of the caller's own, by each row and its level. */
  compare?(a: Fit, b: Fit): number;
}

/** How well a name holds what was typed, the best first: it is all of the name, its start, starts of its words, letters together, letters in order. */
export const LEVELS = [0, 1, 2, 3, 4] as const;
const [EXACT, STARTS, WORDS, CONTAINS, IN_ORDER] = LEVELS;
export interface Fit { row: NameRow; level: number }

const LIMIT = 50;
/** What a letter is worth where ranges are chosen: at a word's start, and next to the one before. */
const AT_START = 8;
const RUN = 5;

interface Name extends Folded {
  raw: string;
  alias: string | null;
  /** Where its words start. */
  starts: number[];
  /** Where it begins once a leading the, a or an is passed over. */
  main: number;
}

interface Query {
  text: string;
  /** Longest first: a short word then takes whatever word the long ones left. */
  words: string[];
  letters: string[];
}

interface Hit extends Fit { name: Name }

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const WORD = /[\p{L}\p{N}]/u;
const ARTICLE = /^(?:the|an?) (?=.)/;
/** Punctuation, and the signs typed as such; an emoji is a letter to find. */
const OUTER = /^[\p{P}\p{Sm}\p{Sc}\p{Sk}]+|[\p{P}\p{Sm}\p{Sc}\p{Sk}]+$/gu;

/** Where each word of a folded name starts. An apostrophe inside a word does not part it: the s of keeper's starts nothing. */
function wordStarts(text: string): number[] {
  const starts: number[] = [];
  let i = 0;
  let [inWord, wasInWord, before] = [false, false, ''];
  for (const letter of text) {
    const now = WORD.test(letter);
    if (now && !inWord && !(before === "'" && wasInWord)) starts.push(i);
    [wasInWord, inWord, before] = [inWord, now, letter];
    i += letter.length;
  }
  return starts;
}

// rows are asked for once and matched at many key presses
const prepared = new WeakMap<NameRow, Name[]>();

function namesOf(row: NameRow): Name[] {
  let names = prepared.get(row);
  if (!names) {
    names = [null, ...row.aliases].map((alias) => {
      const raw = alias ?? row.title;
      const { text, at } = fold(raw);
      return { raw, alias, text, at, starts: wordStarts(text), main: ARTICLE.exec(text)?.[0].length ?? 0 };
    });
    prepared.set(row, names);
  }
  return names;
}

/** Where a name is taken to begin for this query: at its first letter, or past a leading the, a or an. */
const beginning = (name: Name, q: Query) => (name.text.startsWith(q.text) ? 0 : name.main);

/** Where each query word starts a word of its own, no letter in two of them, or null when one finds none. */
function wordSpans(name: Name, words: readonly string[]): [number, number][] | null {
  const spans: [number, number][] = [];
  for (const word of words) {
    const at = name.starts.find((i) => name.text.startsWith(word, i) && !spans.some(([a, b]) => i < b && i + word.length > a));
    if (at === undefined) return null;
    spans.push([at, at + word.length]);
  }
  return spans;
}

function inOrder(text: string, letters: readonly string[]): boolean {
  let from = 0;
  for (const letter of letters) {
    const at = text.indexOf(letter, from);
    if (at === -1) return false;
    from = at + letter.length;
  }
  return true;
}

function levelOf(name: Name, q: Query): number | null {
  if (name.text === q.text) return EXACT;
  if (name.text.startsWith(q.text, beginning(name, q))) return STARTS;
  if (wordSpans(name, q.words)) return WORDS;
  if (name.text.includes(q.text)) return CONTAINS;
  return inOrder(name.text, q.letters) ? IN_ORDER : null;
}

/** A name's letters, each with where it stands; the scores below go by the letter, not by the unit. */
interface Letters { list: string[]; at: number[]; starts: boolean[] }

function lettersOf(name: Name): Letters {
  const list = Array.from(name.text);
  const starts = new Set(name.starts);
  let i = 0;
  const at = list.map((letter) => (i += letter.length) - letter.length);
  return { list, at, starts: at.map((place) => starts.has(place)) };
}

/** For one letter, the best score of ending it at each place, given the letter before; and where that came from. */
function step(name: Letters, letter: string, before: number[]): { score: number[]; from: number[] } {
  const score = before.map(() => -Infinity);
  const from = before.map(() => -1);
  let far = -Infinity;
  let farAt = -1;
  for (let j = 1; j < before.length; j++) {
    if (j > 1 && before[j - 2]! > far) [far, farAt] = [before[j - 2]!, j - 2];
    if (name.list[j] !== letter) continue;
    const run = before[j - 1]! + RUN;
    const [best, at] = run >= far ? [run, j - 1] : [far, farAt];
    if (best === -Infinity) continue;
    score[j] = best + (name.starts[j] ? AT_START : 0);
    from[j] = at;
  }
  return { score, from };
}

/** The letters in order, placed to sit on word starts and in runs; the earliest of equal places. */
function scattered(name: Name, letters: readonly string[]): [number, number][] {
  const held = lettersOf(name);
  let score = held.list.map((letter, j) => (letter === letters[0] ? (held.starts[j] ? AT_START : 0) : -Infinity));
  const back: number[][] = [];
  for (const letter of letters.slice(1)) {
    const next = step(held, letter, score);
    score = next.score;
    back.push(next.from);
  }
  let last = 0;
  score.forEach((s, j) => { if (s > score[last]!) last = j; });
  const spanAt = (j: number): [number, number] => [held.at[j]!, held.at[j]! + held.list[j]!.length];
  const spans = [spanAt(last)];
  for (const from of back.reverse()) {
    last = from[last]!;
    spans.push(spanAt(last));
  }
  return spans;
}

function spansOf({ name, level }: Hit, q: Query): [number, number][] {
  if (level <= STARTS) {
    const from = beginning(name, q);
    return [[from, from + q.text.length]];
  }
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
    to += /^\p{M}*/u.exec(name.raw.slice(to))![0].length;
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

function queryOf(typed: string): Query {
  // half a letter of two units is in no name, but would be found inside one
  const text = foldQuery(typed.toWellFormed());
  const all = text.split(' ');
  const words = all.map((word) => word.replace(OUTER, '')).filter(Boolean);
  return { text, words: (words.length ? words : all).sort((a, b) => b.length - a.length), letters: Array.from(text.replaceAll(' ', '')) };
}

export function match(rows: readonly NameRow[], query: string, options: MatchOptions = {}): Match[] {
  const { recent = [], limit = LIMIT } = options;
  // reversed, so the first place of an id given twice is the one that stays
  const ranks = new Map(recent.map((id, i): [string, number] => [id, i]).reverse());
  const rank = (row: NameRow) => ranks.get(row.id) ?? recent.length;
  const q = queryOf(query);
  const alphabet = (name: Name) => name.text.slice(beginning(name, q));
  const byRow = (a: NameRow, b: NameRow) => byText(a.title, b.title) || byText(a.id, b.id);
  const titleOf = (row: NameRow) => namesOf(row)[0]!;
  if (!q.text) {
    return [...rows].sort((a, b) => rank(a) - rank(b) || b.mtime - a.mtime || byText(alphabet(titleOf(a)), alphabet(titleOf(b))) || byRow(a, b))
      .slice(0, limit).map((row) => ({ row, alias: null, ranges: [] }));
  }
  const aliased = (a: Hit, b: Hit) => isAlias(a.name) - isAlias(b.name);
  const bare = ({ text, main }: Name) => text.slice(main);
  /** Of names that are the query or start with it. */
  const near = (a: Hit, b: Hit) => (a.level === EXACT ? aliased(a, b) : 0) || Number(isStarted(a.row)) - Number(isStarted(b.row))
    || byText(bare(titleOf(a.row)), bare(titleOf(b.row)));
  const other = (a: Hit, b: Hit) => rank(a.row) - rank(b.row) || aliased(a, b)
    || a.name.raw.length - b.name.raw.length || byText(alphabet(a.name), alphabet(b.name));
  const hits = rows.flatMap((row) => bestOf(row, q) ?? []);
  hits.sort(options.compare ?? ((a, b) => a.level - b.level || (a.level <= STARTS ? near(a, b) : other(a, b)) || byRow(a.row, b.row)));
  return hits.slice(0, limit).map((hit) => ({ row: hit.row, alias: hit.name.alias, ranges: written(hit.name, spansOf(hit, q)) }));
}
