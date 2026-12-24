// The writer's decisions on suggestions in a chapter, from the cards of the Comments
// section: Accept puts the words in as the writer's own typing, one Ctrl+Z away, which
// opens the card again (undone.ts), and Reject closes the card. The flow is the Wiki pane's own (flow.ts). A chapter is always
// the writer's, so the librarian reviews nothing here.
//
// A suggestion of a chapter that was merged or deleted is accepted where its words are
// now, and closed in the marks file it was made in.
import type { Mark } from '../../generated/hoard-marks-v1.js';
import type { startMarks } from '../marks/window.ts';
import { hunks } from '../sequence.ts';
import { reviewFlow } from './flow.ts';
import { placeFor } from './place.ts';
import { watchAccepted } from './undone.ts';

type Marks = Pick<ReturnType<typeof startMarks>, 'where' | 'marksOf' | 'placeOf' | 'settle' | 'look' | 'relist' | 'tell' | 'warn' | 'extend'>;

const REFUSED: Record<NeoReplaceRefusal, string> = {
  busy: 'a word is still being typed',
  hidden: 'the manuscript is not showing',
  missing: 'its paragraph is not on the page',
  stale: 'the words there changed meanwhile',
  blocked: 'the chapter cannot be typed in just now',
};

/**
 * The part of a change that differs, so that formatting on the words around it stays. A
 * character made of two UTF-16 units is never cut in half.
 */
export function narrow(off: number, before: string, after: string): { off: number; before: string; after: string } {
  const [a, b] = [[...before], [...after]];
  const most = Math.min(a.length, b.length);
  let head = 0;
  while (head < most && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  return {
    off: off + a.slice(0, head).join('').length,
    before: a.slice(head, a.length - tail).join(''),
    after: b.slice(head, b.length - tail).join(''),
  };
}

export interface Run { off: number; before: string; after: string }

/** Each run of words that differs, from the first to the last, so that formatting on the words between two of them stays too. */
export function runs(before: string, after: string): Run[] {
  const [a, b] = [before, after].map((text) => text.split(/(\s+)/).filter((word) => word !== ''));
  const starts = [0];
  for (const word of a) starts.push(starts[starts.length - 1] + word.length);
  return hunks(a, b, b).map((h) => narrow(starts[h.start], a.slice(h.start, h.end).join(''), h.items.join('')));
}

/** The editor's own undo, as the writer's Ctrl+Z and the Edit menu work it. */
export interface EditorHistory {
  /** Told once the page reads as an undo or a redo left it. */
  heard(fn: (way: 'undo' | 'redo') => void): void;
  again(way: 'undo' | 'redo'): void;
}

const editorHistory: EditorHistory = {
  heard: (fn) => window.addEventListener('input', (e) => {
    const way = ({ historyUndo: 'undo', historyRedo: 'redo' } as const)[(e as InputEvent).inputType as 'historyUndo'];
    if (way) setTimeout(() => fn(way), 0);
  }, true),
  again: (way) => { document.execCommand(way); },
};

export function reviewChapters(neo: Pick<NeoApiV4, 'invoke' | 'replace' | 'chapter' | 'book' | 'on'>, marks: Marks, history = editorHistory) {
  const order = () => neo.book()?.chapterOrder ?? [];
  // The chapter a suggestion's words are in now: its own, unless that one is gone. Then it is
  // where the section finds them, or where its change stands already.
  const chapterOf = (home: string, mark: Mark) => {
    const found = marks.placeOf(mark.id)?.chId;
    if (found || order().includes(home)) return found ?? home;
    return order().find((chId) => placeFor(mark, neo.chapter(chId)?.paragraphs ?? [], [mark])?.there) ?? home;
  };

  const accepted = watchAccepted({
    *texts() { for (const chId of order()) yield* neo.chapter(chId)?.paragraphs ?? []; },
    find: (home, id) => marks.marksOf(home).find((m) => m.id === id),
    stands: (home, id) => {
      const mark = marks.marksOf(home).find((m) => m.id === id);
      const found = mark && placeFor(mark, neo.chapter(chapterOf(home, mark))?.paragraphs ?? [], marks.marksOf(home));
      return found ? (found.there ? 'accepted' : 'open') : undefined;
    },
    write: async (home, markId, state, shown) => {
      const bookId = neo.book()?.id;
      if (!bookId) return;
      const answer = await neo.invoke('marks.state', { bookId, chId: home, markId, state, ...(state === 'accepted' ? { shown } : {}) }) as { marks: Mark[] };
      if (neo.book()?.id === bookId) marks.settle(home, answer);
    },
    again: (way) => history.again(way),
    tell: (text) => marks.tell(text),
    warn: (text) => marks.warn(text),
  });
  history.heard((way) => { accepted.look(way); });
  neo.on('rendered', () => { accepted.look(); });
  neo.on('book-close', () => accepted.close());

  // The parts of the last change made, for taking them off again.
  let last: { id: string; chId: string; pIdx: number; parts: Run[] } | null = null;
  // One after another from the paragraph's end, so that no part moves the next; taken back from its start for the same reason.
  const put = (chId: string, pIdx: number, { off, before, after }: Run) => neo.replace({ chId, pIdx, off, len: before.length }, before, after);
  const back = async (chId: string, pIdx: number, parts: readonly Run[]) => {
    for (const { off, before, after } of parts.toReversed()) if (!(await put(chId, pIdx, { off, before: after, after: before })).ok) return false;
    return true;
  };

  const flow = reviewFlow(neo, () => ({ get: () => 'any' }), {
    bookId: () => marks.where()?.bookId ?? null,
    paragraphs: (home, mark) => neo.chapter(mark ? chapterOf(home, mark) : home)?.paragraphs ?? null,
    marksOf: (home) => marks.marksOf(home),
    isLibrarians: () => false,
    applyAsLibrarian: async () => 'a chapter is the writer\'s',
    applyAsWriter: async (home, { pIdx, off }, expected, text, mark) => {
      if (/[\r\n]/.test(text)) return 'its words run over more than one line, so copy them from the card';
      const parts = runs(expected, text).map((run) => ({ ...run, off: off + run.off })).reverse();
      if (parts.length === 0) return null;
      const chId = chapterOf(home, mark);
      const steps = [neo.chapter(chId)?.paragraphs[pIdx] ?? ''];
      for (const run of parts) steps.push(steps.at(-1)!.slice(0, run.off) + run.after + steps.at(-1)!.slice(run.off + run.before.length));
      const made = accepted.about(home, mark, steps);
      for (const [i, run] of parts.entries()) {
        const result = await put(chId, pIdx, run);
        if (result.ok) continue;
        const whole = await back(chId, pIdx, parts.slice(0, i));
        return whole ? REFUSED[result.reason] : `${REFUSED[result.reason]}, and part of it is on the page: Ctrl+Z takes that back`;
      }
      made();
      last = { id: mark.id, chId, pIdx, parts };
      return null;
    },
    hasAlready: (home, mark) => accepted.had(home, mark),
    takeBack: async (_home, mark) => {
      accepted.forget(mark.id);
      return last?.id === mark.id && back(last.chId, last.pIdx, last.parts);
    },
    answered: (id) => accepted.answered(id),
    fresh: () => marks.look(),
    settle: (home, answer) => marks.settle(home, answer),
    tell: (text) => marks.tell(text),
    warn: (text) => marks.warn(text),
    relist: () => { marks.relist(); },
  });

  marks.extend({ cardActions: flow.cardActions });
  return flow;
}
