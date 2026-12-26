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

/** `now`: the page shown and what is being written about it, if anything is. */
export function unsentWords(vault: string, boxes: readonly HTMLTextAreaElement[], now: () => (Omit<Unsent, 'typed'> & { page: string }) | null) {
  const kept = keptWords<Unsent>('hoard-unsent', vault);
  const keep = () => {
    const at = now();
    if (!at) return;
    const { page, ...about } = at;
    const typed = boxes.map((box) => box.value);
    if (typed.some((words) => words.trim())) kept.keep(page, { ...about, typed });
    else kept.drop(page);
  };
  for (const box of boxes) box.addEventListener('input', keep);
  return {
    drop: kept.drop,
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
