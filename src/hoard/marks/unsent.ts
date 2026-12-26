// Words half written about a page: a comment or a suggested change, kept with that page, and an
// answer on a comment's card, kept with its mark. Each is kept as it is typed, on this computer and
// past a restart, and is back in its box when that is next drawn. It goes once it is sent, cancelled
// or emptied.
import { keptWords } from '../wiki/note-edit.ts';
import type { Anchor } from './anchor.ts';

export interface Unsent {
  kind: 'comment' | 'suggestion';
  anchor: Omit<Anchor, 'commit'>;
  /** What it is about, as its box says. */
  quote: string;
  /** What each box held. */
  typed: string[];
}

/** What a box holds beyond the words that went from it. */
export const since = (now: string, sent: string) => (now.startsWith(sent) ? now.slice(sent.length) : now);

/** `now`: the page shown and what is being written about it, if anything is. */
export function unsentWords(vault: string, boxes: readonly HTMLTextAreaElement[], now: () => (Omit<Unsent, 'typed'> & { page: string }) | null) {
  const kept = keptWords<Unsent>('hoard-unsent', vault);
  const keep = (): string[] => {
    const at = now();
    const typed = boxes.map((box) => box.value);
    if (!at) return typed;
    const { page, ...about } = at;
    if (typed.some((words) => words.trim())) kept.keep(page, { ...about, typed });
    else kept.drop(page);
    return typed;
  };
  for (const box of boxes) box.addEventListener('input', keep);
  return {
    drop: kept.drop,
    /** What the boxes hold, kept as it is. */
    keep,
    /**
     * What was sent about a page goes from its boxes, and what was typed there meanwhile stays: beside a
     * comment that is the start of another, and a suggestion changed since is another whole. Whether the
     * boxes shown are done with. What was cancelled meanwhile, or begun in its place, is left as it is.
     */
    sent(page: string, anchor: Unsent['anchor'], typed: string[]): boolean {
      const at = now();
      const shown = at?.page === page && at.anchor === anchor;
      const waiting = shown ? { ...at, typed: boxes.map((box) => box.value) } : kept.get(page);
      if (!waiting || waiting.anchor !== anchor) return false;
      const same = waiting.typed.every((words, i) => words === typed[i]);
      const left = waiting.typed.map((words, i) => (same || waiting.kind === 'comment' ? since(words, typed[i]!) : words));
      if (!left.some((words) => words.trim())) {
        kept.drop(page);
        return shown;
      }
      const { kind, quote } = waiting;
      kept.keep(page, { kind, anchor, quote, typed: left });
      if (shown) boxes.forEach((box, i) => { if (box.value !== left[i]) box.value = left[i]!; });
      return false;
    },
    /** What waits for a page, put back in its boxes. */
    pickUp(page: string): Unsent | null {
      const waiting = kept.get(page) ?? null;
      if (waiting) boxes.forEach((box, i) => { box.value = waiting.typed[i] ?? ''; });
      return waiting;
    },
    renamed(from: string, to: string) {
      const waiting = kept.get(from);
      if (!waiting) return;
      kept.drop(from);
      kept.keep(to, waiting);
    },
  };
}

/** The answer in each card's box, by its mark's id, which a page renamed keeps. */
export function unsentReplies(vault: string) {
  const kept = keptWords<string>('hoard-unsent-replies', vault);
  return {
    get: (mark: string) => kept.get(mark) ?? '',
    keep(mark: string, words: string) {
      if (words) kept.keep(mark, words);
      else kept.drop(mark);
    },
  };
}
