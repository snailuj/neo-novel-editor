// Words half written about a page: a comment or a suggested change, kept with that page, and an
// answer on a comment's card, kept with its mark. Each is kept as it is typed, on this computer and
// past a restart, and is back in its box when that is next drawn. It goes once it is sent, cancelled
// or emptied. NEO may close before the answer to a send comes, so what was sent is kept apart from
// what is in the box: found among the page's marks later, it goes, and what was typed since stays.
import type { Mark } from '../../generated/hoard-marks-v1.js';
import { keptWords } from '../wiki/note-edit.ts';
import type { Anchor } from './anchor.ts';

export interface Unsent {
  kind: 'comment' | 'suggestion';
  anchor: Omit<Anchor, 'commit'>;
  /** What it is about, as its box says. */
  quote: string;
  /** What each box held. */
  typed: string[];
  /** What was sent of it with no answer yet: the boxes then, what was asked for, and the marks the page had. */
  sent?: { typed: string[]; asked: Asking; had: string[] };
}

/** What a new mark is asked for with, beside its place. */
export interface Asking { kind: Mark['kind']; body?: string; proposed?: string }

/** Whether a mark is the one asked for. */
const isAsked = (mark: Mark, anchor: Unsent['anchor'], { kind, body, proposed }: Asking) => mark.created.who === 'author'
  && mark.kind === kind && mark.proposed === proposed && mark.thread[0]?.body === body
  && Object.entries(anchor).every(([key, value]) => mark.anchor[key as keyof typeof mark.anchor] === value);

/** What a box holds beyond the words that went from it. */
export const since = (now: string, sent: string) => (now.startsWith(sent) ? now.slice(sent.length) : now);

/** `now`: the page shown and what is being written about it, if anything is. */
export function unsentWords(vault: string, boxes: readonly HTMLTextAreaElement[], now: () => (Omit<Unsent, 'typed' | 'sent'> & { page: string }) | null) {
  const kept = keptWords<Unsent>('hoard-unsent', vault);
  const keep = (): string[] => {
    const at = now();
    const typed = boxes.map((box) => box.value);
    if (!at) return typed;
    const { page, ...about } = at;
    if (typed.some((words) => words.trim())) {
      const was = kept.get(page);
      kept.keep(page, { ...about, typed, ...(was?.sent && was.anchor === about.anchor ? { sent: was.sent } : {}) });
    } else kept.drop(page);
    return typed;
  };
  for (const box of boxes) box.addEventListener('input', keep);
  const words = {
    drop: kept.drop,
    /** What the boxes hold, kept as it is. */
    keep,
    /** `typed` is on its way to a page that has these marks. */
    sending(page: string, asked: Asking, typed: string[], marks: readonly Mark[]) {
      const waiting = kept.get(page);
      if (waiting) kept.keep(page, { ...waiting, sent: { typed, asked, had: marks.map((m) => m.id) } });
    },
    /** What was sent about a page did not go through. */
    unsent(page: string) {
      const waiting = kept.get(page);
      if (!waiting?.sent) return;
      const { sent: _sent, ...rest } = waiting;
      kept.keep(page, rest);
    },
    /** A page's marks as its file has them: whether the boxes shown are done with, what was sent with no answer being there. */
    found(page: string, marks: readonly Mark[]): boolean {
      const waiting = kept.get(page);
      if (!waiting?.sent) return false;
      const { anchor, sent: { typed, asked, had } } = waiting;
      return marks.some((mark) => !had.includes(mark.id) && isAsked(mark, anchor, asked)) && words.sent(page, anchor, typed);
    },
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
  return words;
}

/** The answer in each card's box, by its mark's id, which a page renamed keeps. */
export function unsentReplies(vault: string) {
  const kept = keptWords<string>('hoard-unsent-replies', vault);
  // the answers sent with no word back yet, with the entries their threads had
  const out = keptWords<{ typed: string; had: string[] }>('hoard-sent-replies', vault);
  const get = (mark: string) => kept.get(mark) ?? '';
  const keep = (mark: string, words: string) => {
    if (words) kept.keep(mark, words);
    else kept.drop(mark);
  };
  /** An answer sent is in its thread, so it goes from the box. */
  const sent = (mark: string, typed: string) => {
    out.drop(mark);
    keep(mark, since(get(mark), typed));
  };
  return {
    get,
    keep,
    sending: (mark: string, typed: string, thread: Mark['thread']) => { out.keep(mark, { typed, had: thread.map((entry) => entry.id) }); },
    sent,
    /** The answer sent on a card did not go through. */
    unsent: (mark: string) => { out.drop(mark); },
    /** A mark as its page's file has it: an answer sent with no word back that is there is done with. */
    found({ id, thread }: Mark) {
      const waiting = out.get(id);
      if (waiting && thread.some((entry) => entry.who === 'author' && entry.body === waiting.typed.trim() && !waiting.had.includes(entry.id))) sent(id, waiting.typed);
    },
  };
}
