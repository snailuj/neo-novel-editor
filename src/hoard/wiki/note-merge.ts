// Two changes to one note, brought together: what the writer typed, and what another device
// or the librarian wrote to the file meanwhile. Each line typed in is looked for in the file
// as it now is; a line changed on both sides is brought together cell by cell, sentence by
// sentence and then letter by letter. Where a place cannot be told, nothing is guessed. Pure.
import { cells, changes, lines, places, sentences } from './note-lines.ts';

interface Span { from: number; to: number; insert: string }

/** The one stretch where two texts differ, or null when they do not. */
export function difference(was: string, now: string): Span | null {
  if (was === now) return null;
  const most = Math.min(was.length, now.length);
  let from = 0;
  while (from < most && was[from] === now[from]) from++;
  let tail = 0;
  while (tail < most - from && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  return { from, to: was.length - tail, insert: now.slice(from, now.length - tail) };
}

const PARTS = [lines, cells, sentences];

/**
 * Both changes made to `base`, or null when they touch the same place, or when the place typed
 * in cannot be told from another like it.
 */
export function merge(base: string, mine: string, theirs: string): string | null {
  return mergeBy(0, base, mine, theirs);
}

function mergeBy(level: number, base: string, mine: string, theirs: string): string | null {
  if (mine === theirs || base === theirs) return mine;
  if (base === mine) return theirs;
  const split = PARTS[level];
  if (!split) return mergeLetters(base, mine, theirs);
  const [was, typed, now] = [split(base), split(mine), split(theirs)];
  const at = places(was, now);
  const before = now.map(() => '').concat('');
  const text = [...now];
  for (const [from, to, start, end] of changes(was, typed)) {
    const put = typed.slice(start, end).join('');
    const k = from === to ? gap(at, from, now.length) : run(at.slice(from, to));
    if (k === undefined) return null;
    if (from === to) {
      before[k] = put;
      continue;
    }
    const [old, there] = [was.slice(from, to).join(''), now.slice(k, k + to - from).join('')];
    const both = level === 0 && isAnotherRow(old, there) ? null : mergeBy(level + 1, old, put, there);
    if (both === null) return null;
    text.fill('', k, k + to - from)[k] = both;
  }
  return before.map((put, k) => put + (text[k] ?? '')).join('');
}

/** Where what was added before part `i` goes: between the same two parts, with nothing new between them. */
function gap(at: Array<number | undefined>, i: number, end: number): number | undefined {
  const left = i === 0 ? -1 : at[i - 1];
  const right = i === at.length ? end : at[i];
  return left !== undefined && right === left + 1 ? right : undefined;
}

/** The first of the places of parts that still follow each other. */
function run(at: Array<number | undefined>): number | undefined {
  const [first] = at;
  return first !== undefined && at.every((k, n) => k === first + n) ? first : undefined;
}

/** Whether a table's row has had another put in its place: nothing is left of the first words in it. */
function isAnotherRow(was: string, now: string): boolean {
  if (!/^\s*<tr\b/i.test(was)) return false;
  const words = (html: string) => split(html).filter(isWord);
  const name = cells(was).map(words).find((cell) => cell.length) ?? [];
  const there = new Set(words(now));
  return name.length > 0 && !name.some((word) => there.has(word));
}

/** Each change as one stretch of letters. Null when they meet, or when either could as well stand where they would. */
function mergeLetters(base: string, mine: string, theirs: string): string | null {
  const a = difference(base, mine)!;
  const b = difference(base, theirs)!;
  const [first, second] = a.from <= b.from ? [a, b] : [b, a];
  // two that touch are the same place: there is no telling which words come first
  if (first.to >= earliest(base, second === a ? mine : theirs, second)) return null;
  return base.slice(0, first.from) + first.insert + base.slice(first.to, second.from) + second.insert + base.slice(second.to);
}

/** The first place a change could stand and give the same text: one more "open" after "open" could be before it. */
function earliest(was: string, now: string, { from }: Span): number {
  const most = Math.min(was.length, now.length);
  let tail = 0;
  while (tail < most && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  return Math.min(from, most - tail);
}

/** The change from `base` to `sent`: in the file, out of it, or not to be told from what the file has. */
export type Standing = 'in' | 'out' | 'unsure';

/**
 * What became of a save that was sent and never answered, whatever else changed in the file
 * since. In: the lines it changed read as it left them, or the words it added are there beside
 * the word they were typed after or before. Out: those lines read as they did before it, and
 * none of its words have turned up elsewhere.
 */
export function standing(base: string, sent: string, file: string): Standing {
  const words = wordsAdded(base, sent);
  if (!words || linesHold(base, sent, file) || wordsHold(words, file)) return 'in';
  // a paragraph the change added may be the file's extra one, reworded there
  const extra = noteLines(sent).length > noteLines(base).length && noteLines(file).length > noteLines(base).length;
  return linesHold(sent, base, file) && !extra && !partsHold(words, file) ? 'out' : 'unsure';
}

/** Whether each line the change added is in `file`, and each it took out is not. */
export function linesHold(base: string, sent: string, file: string): boolean {
  if (file === sent) return true;
  const was = countLines(base);
  const put = countLines(sent);
  const now = countLines(file);
  const count = (lines: Map<string, number>, line: string) => lines.get(line) ?? 0;
  const changed = [...new Set([...was.keys(), ...put.keys()])].filter((line) => count(was, line) !== count(put, line));
  return changed.length > 0 && changed.every((line) => (count(put, line) > count(was, line) ? count(now, line) >= count(put, line) : count(now, line) <= count(put, line)));
}

/** A note's lines, blank ones aside. */
export const noteLines = (html: string) => lines(html).map((line) => line.trimEnd()).filter(Boolean);

/** How often each line stands in a note, blank ones aside. A paragraph is a line though nothing breaks after it. */
function countLines(html: string): Map<string, number> {
  const lines = new Map<string, number>();
  for (const line of noteLines(html)) lines.set(line, (lines.get(line) ?? 0) + 1);
  return lines;
}

/** The lines of `now` that `was` has fewer of. */
export function linesAdded(was: string, now: string): string[] {
  const had = countLines(was);
  return noteLines(now).filter((line) => {
    const left = had.get(line) ?? 0;
    had.set(line, left - 1);
    return left < 1;
  });
}

// ---- the words a change added -----------------------------------------------------------
interface Words { base: string[]; sent: string[]; added: string[]; before: string | undefined; after: string | undefined }

/** A note's words and tags, in order: space between them is not a change of words. */
const split = (html: string) => html.match(/<[^>]*>|[^\s<]+/g) ?? [];
const isWord = (part: string | undefined) => part !== undefined && !part.startsWith('<');

/** The one run of words where the texts differ, with the word or tag on each side; null when only space does. */
function wordsAdded(baseHtml: string, sentHtml: string): Words | null {
  const base = split(baseHtml);
  const sent = split(sentHtml);
  const most = Math.min(base.length, sent.length);
  let from = 0;
  while (from < most && base[from] === sent[from]) from++;
  if (from === base.length && from === sent.length) return null;
  let tail = 0;
  while (tail < most - from && base[base.length - 1 - tail] === sent[sent.length - 1 - tail]) tail++;
  const to = sent.length - tail;
  return { base, sent, added: sent.slice(from, to), before: sent[from - 1], after: sent[to] };
}

/** How often a run of words stands in a text. */
function countRun(text: readonly string[], run: readonly string[]): number {
  let n = 0;
  for (let i = 0; i + run.length <= text.length; i++) if (run.every((part, k) => text[i + k] === part)) n++;
  return n;
}

function wordsHold({ base, sent, added, before, after }: Words, fileHtml: string): boolean {
  if (!added.some(isWord)) return false;
  const file = split(fileHtml);
  const runs = [isWord(before) ? [before!, ...added] : null, isWord(after) ? [...added, after!] : null];
  return runs.some((run) => run && countRun(sent, run) > countRun(base, run) && countRun(file, run) >= countRun(sent, run));
}

/** Whether any word of those added is in the file more often than before. */
function partsHold({ base, added }: Words, fileHtml: string): boolean {
  const file = split(fileHtml);
  return added.some((word) => isWord(word) && countRun(file, [word]) > countRun(base, [word]));
}

/** Words kept for a note as NEO closed: typed from `base`, and of them `sent` was sent to be saved with no answer. */
export interface Unanswered { base: string; sent: string; typed: string }

/** The text to show for a note. `ask`: it puts back words that had gone, so the writer is to say so. `beside`: lines typed that it may lack. */
export interface PickedUp { text: string; ask: boolean; beside: string[] }

/**
 * A note's kept words brought to what its file reads now. Words the file has are not added again,
 * and nothing written elsewhere is taken out; where that cannot be had, the file's text stands
 * and the lines typed go beside it.
 */
export function pickUp({ base, sent, typed }: Unanswered, file: string): PickedUp {
  const where = standing(base, sent, file);
  const from = where === 'in' ? sent : base;
  if (typed === file || typed === from) return { text: file, ask: false, beside: [] };
  const both = where === 'unsure' ? null : merge(from, typed, file);
  if (both === null) return { text: file, ask: false, beside: linesAdded(from, typed) };
  return { text: both, ask: where === 'out', beside: [] };
}
