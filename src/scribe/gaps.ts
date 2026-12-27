// Where a transcript may be missing words or repeating them, for the person to check
// against the recording. Every time is in milliseconds.
import type { Span } from './audio.ts';
import type { Segment } from './whisper.ts';

const QUIET = 20_000;
const REPEATS = 4;
const LONGEST_PHRASE = 40;
// a run shorter than both of these is ordinary speech, such as "no, no, no, no"
const MANY_WORDS = 8;
const LONG_RUN = 10_000;
const NOTES = /\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g;

/** Whisper marks blank audio and noises in brackets or stars, which are not words. */
export const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text.replace(NOTES, ''));

export function quietStretches(segments: readonly Segment[], length: number): Span[] {
  const quiet: Span[] = [];
  let heard = 0;
  const until = (from: number) => {
    if (from - heard >= QUIET) quiet.push({ from: heard, to: from });
  };
  for (const { from, to } of segments.filter((s) => hasWords(s.text)).sort((a, b) => a.from - b.from)) {
    until(from);
    heard = Math.max(heard, to);
  }
  until(length);
  return quiet;
}

/** A word as it is compared, the segment it came from, and when it was said. */
interface Word extends Span { word: string; segment: number }
/** The first and last of a stretch, both included. */
type Range = [first: number, last: number];

/** Whisper times only segments, so each word is taken to have an equal share of its segment's time. */
function wordsOf(segments: readonly Segment[]): Word[] {
  return segments.flatMap(({ from, to, text }, segment) => {
    const words = text.replace(NOTES, ' ').split(/\s+/)
      .map((word) => word.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, ''))
      .filter((word) => word !== '');
    const after = (n: number) => from + ((to - from) * n) / words.length;
    return words.map((word, n) => ({ word, segment, from: after(n), to: after(n + 1) }));
  });
}

/** The stretches of words in which a phrase of `size` words comes 4 or more times in a row. */
function repeatsOf(words: readonly Word[], size: number): Range[] {
  const found: Range[] = [];
  // how many words on end are the same as the one `size` before
  let same = 0;
  for (let i = size; i <= words.length; i += 1) {
    if (i < words.length && words[i].word === words[i - size].word) {
      same += 1;
      continue;
    }
    if (same >= (REPEATS - 1) * size) found.push([i - same - size, i - 1]);
    same = 0;
  }
  return found;
}

/** Stretches of segments that share one are one place for the person to check. */
function merged(ranges: readonly Range[]): Range[] {
  const apart: Range[] = [];
  for (const [first, last] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const open = apart.at(-1);
    if (open && first <= open[1]) open[1] = Math.max(open[1], last);
    else apart.push([first, last]);
  }
  return apart;
}

/** Runs of a phrase said over and over, which is Whisper's known fault, wherever its segments break. */
export function stuckRuns(segments: readonly Segment[]): Span[] {
  const words = wordsOf(segments);
  const found: Range[] = [];
  for (let size = 1; size <= LONGEST_PHRASE; size += 1) {
    for (const [first, last] of repeatsOf(words, size)) {
      if (last - first + 1 >= MANY_WORDS || words[last].to - words[first].from >= LONG_RUN) {
        found.push([words[first].segment, words[last].segment]);
      }
    }
  }
  return merged(found).map(([first, last]) => ({ from: segments[first].from, to: segments[last].to }));
}
