// The writer's decisions on suggestions in a chapter, from the cards of the Comments
// section, by the flow the Wiki pane has too (flow.ts). Accept puts the change on the page
// through the editor, as the writer's own typing, so their undo takes it back whole. A
// chapter is always the writer's, so the librarian reviews nothing here.
//
// A suggestion of a chapter that was merged or deleted is accepted where its paragraphs are
// now, and closed in the marks file it was made in.
import type { Mark } from '../../generated/hoard-marks-v1.js';
import { locate } from '../marks/anchor.ts';
import { aim, isSwap, type SwapMark } from '../marks/swap.ts';
import { isIn } from '../marks/view.ts';
import type { startMarks } from '../marks/window.ts';
import { reviewFlow } from './flow.ts';

type Marks = Pick<ReturnType<typeof startMarks>, 'where' | 'marksOf' | 'textOf' | 'settle' | 'look' | 'relist' | 'tell' | 'warn' | 'extend'>;

const REFUSED: Record<NeoReplaceRefusal, string> = {
  busy: 'a word is still being typed',
  hidden: 'the manuscript is not showing',
  missing: 'its paragraph is not on the page, or a heading now stands inside it',
  stale: 'the words there changed meanwhile',
  blocked: 'the chapter cannot be typed in just now',
};
const NOWHERE = 'its words are not on the page';

export function reviewChapters(neo: Pick<NeoApiV6, 'invoke' | 'replace' | 'replaceParagraphs' | 'paragraphHTML' | 'saveChapter' | 'book'>, marks: Marks) {
  // The chapter a suggestion's words are in now: its own, unless that one is gone. Then it is the first that has them.
  const chapterOf = (home: string, mark: Mark): string | null => {
    const order = neo.book()?.chapterOrder ?? [];
    if (order.includes(home)) return home;
    return order.find((chId) => isIn(mark, marks.textOf(chId))) ?? null;
  };
  /** The paragraphs a card of a clash means, in the chapter they are in. */
  const swapAt = (home: string, mark: Mark & SwapMark) => {
    const chId = chapterOf(home, mark);
    const found = chId === null ? null : aim(marks.textOf(chId).letters(), mark);
    return found && { how: found.how, at: { chId: chId!, pIdx: found.at, count: found.count } };
  };
  /** The words any other suggestion means. */
  const wordsAt = (home: string, mark: Mark): NeoPlace | null => {
    const chId = chapterOf(home, mark);
    const span = chId === null ? null : locate(marks.textOf(chId).paragraphs(), mark.anchor);
    return span && { chId: chId!, pIdx: span.pIdx, off: span.off, len: span.len };
  };
  const refusal = (result: NeoReplaceResult) => (result.ok ? null : REFUSED[result.reason]);

  const flow = reviewFlow(neo, () => ({ get: () => 'any' }), {
    bookId: () => marks.where()?.bookId ?? null,
    paragraphs: (home) => [...marks.textOf(home).paragraphs()],
    letters: () => (neo.book()?.chapterOrder ?? []).flatMap((chId) => marks.textOf(chId).letters().exact),
    marksOf: (home) => marks.marksOf(home),
    isLibrarians: () => false,
    applyAsLibrarian: async () => 'a chapter is the writer\'s',
    stands: (home, mark) => (isSwap(mark) ? swapAt(home, mark)?.how ?? null : wordsAt(home, mark) && 'same'),
    standsOn: (home, mark) => chapterOf(home, mark) ?? home,
    // All of them, for the change may have gone into another chapter than the card's; one with nothing to write costs nothing.
    saved: async () => { await Promise.all((neo.book()?.chapterOrder ?? []).map((chId) => neo.saveChapter(chId))); },
    addsAt: 'after the paragraph your caret is in',
    applyAsWriter: async (home, mark) => {
      if (isSwap(mark)) {
        const found = swapAt(home, mark);
        if (found?.how !== 'same') return NOWHERE;
        const { chId, pIdx, count } = found.at;
        return refusal(await neo.replaceParagraphs(found.at, neo.paragraphHTML(chId)?.slice(pIdx, pIdx + count) ?? [], mark.swap.card));
      }
      const place = wordsAt(home, mark);
      if (!place) return NOWHERE;
      const proposed = mark.proposed ?? '';
      if (/[\r\n]/.test(proposed)) return 'its words run over more than one line, so copy them from the card';
      return refusal(await neo.replace(place, mark.anchor.exact, proposed));
    },
    add: async (_home, mark) => {
      const here = marks.where();
      if (!here || !neo.paragraphHTML(here.chId)?.[here.pIdx]) return 'there is no caret on the page; put it in the paragraph these words should follow';
      return refusal(await neo.replaceParagraphs({ chId: here.chId, pIdx: here.pIdx + 1, count: 0 }, [], mark.swap!.card));
    },
    fresh: () => marks.look(),
    settle: (home, answer) => marks.settle(home, answer),
    tell: (text) => marks.tell(text),
    warn: (text) => marks.warn(text),
    relist: () => { marks.relist(); },
  });

  marks.extend({ cardActions: flow.cardActions, cardNote: flow.cardNote });
  return flow;
}
