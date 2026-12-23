// The writer's decisions on suggestions in a chapter, from the cards of the Comments
// section: Accept puts the words in as the writer's own typing, one Ctrl+Z away, and
// Reject closes the card. The flow is the Wiki pane's own (flow.ts). A chapter is always
// the writer's, so the librarian reviews nothing here.
//
// A suggestion of a chapter that was merged or deleted is accepted where its words are
// now, and closed in the marks file it was made in.
import type { startMarks } from '../marks/window.ts';
import { reviewFlow } from './flow.ts';

type Marks = Pick<ReturnType<typeof startMarks>, 'where' | 'marksOf' | 'placeOf' | 'settle' | 'relist' | 'tell' | 'warn' | 'extend'>;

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

export function reviewChapters(neo: Pick<NeoApiV4, 'invoke' | 'replace' | 'chapter'>, marks: Marks) {
  // The chapter a suggestion's words are in now: its own, unless that one is gone.
  const chapterOf = (home: string, markId: string) => marks.placeOf(markId)?.chId ?? home;

  const flow = reviewFlow(neo, () => ({ get: () => 'any' }), {
    bookId: () => marks.where()?.bookId ?? null,
    paragraphs: (home, mark) => neo.chapter(mark ? chapterOf(home, mark.id) : home)?.paragraphs ?? null,
    marksOf: (home) => marks.marksOf(home),
    isLibrarians: () => false,
    applyAsLibrarian: async () => 'a chapter is the writer\'s',
    applyAsWriter: async (home, place, expected, text, mark) => {
      if (/[\r\n]/.test(text)) return 'its words run over more than one line, so copy them from the card';
      const change = narrow(place.off, expected, text);
      if (change.before === change.after) return null;
      const result = await neo.replace({ chId: chapterOf(home, mark.id), pIdx: place.pIdx, off: change.off, len: change.before.length }, change.before, change.after);
      return result.ok ? null : REFUSED[result.reason];
    },
    settle: (home, answer) => marks.settle(home, answer),
    tell: (text) => marks.tell(text),
    warn: (text) => marks.warn(text),
    relist: () => { marks.relist(); },
  });

  marks.extend({ cardActions: flow.cardActions });
  return flow;
}
