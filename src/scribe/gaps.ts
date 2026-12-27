// Where a transcript may be missing words or repeating them, for the person to check
// against the recording. Every time is in milliseconds.
import type { Span } from './audio.ts';
import type { Segment } from './whisper.ts';

const QUIET = 20_000;
const REPEATS = 4;

/** Whisper marks blank audio and noises in brackets or stars, which are not words. */
export const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ''));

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

/** Runs of one line said over and over, which is Whisper's known fault. */
export function stuckRuns(segments: readonly Segment[]): Span[] {
  const stuck: Span[] = [];
  let first = 0;
  for (let i = 1; i <= segments.length; i += 1) {
    if (i < segments.length && segments[i].text === segments[first].text) continue;
    if (i - first >= REPEATS && hasWords(segments[first].text)) stuck.push({ from: segments[first].from, to: segments[i - 1].to });
    first = i;
  }
  return stuck;
}
