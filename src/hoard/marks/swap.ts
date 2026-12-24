// Where a suggestion that swaps whole paragraphs (a mark with `swap`) stands on the page. The
// paragraphs it would replace count as there only when they are the same letter for letter: no
// paragraph is ever taken for one of them because its words are like theirs.
import type { Mark } from '../../generated/hoard-marks-v1.js';
import { letters } from '../html.ts';
import { CONTEXT } from './anchor.ts';

export type SwapMark = Pick<Mark, 'anchor'> & { swap: NonNullable<Mark['swap']> };
/** Paragraphs [at, at + count) of the page would go, and the card's come there. */
export interface Aim {
  how: /** The page has the paragraphs the card would replace. */ 'same' | /** The page has the card's version there. */ 'done';
  at: number;
  count: number;
}

/** Where the page has these paragraphs in a row. */
function runs(page: readonly string[], list: readonly string[]): number[] {
  const out: number[] = [];
  for (let at = 0; list.length > 0 && at + list.length <= page.length; at += 1) if (list.every((t, k) => page[at + k] === t)) out.push(at);
  return out;
}

function shared(a: string, b: string, fromEnd: boolean): number {
  let n = 0;
  while (n < a.length && n < b.length && (fromEnd ? a[a.length - 1 - n] === b[b.length - 1 - n] : a[n] === b[n])) n += 1;
  return n;
}

/** `page` is each paragraph's letters (html.ts). Null when the page has neither version. */
export function aim(page: readonly string[], { anchor, swap }: SwapMark): Aim | null {
  const [was, card] = [swap.page.map(letters), swap.card.map(letters)];
  // How much of what stood around it still does, as the anchor has it.
  const around = (at: number, count: number) => {
    const before = `${page.slice(Math.max(0, at - CONTEXT), at).join('\n')}${at > 0 && count > 0 ? '\n' : ''}`; // an insertion's anchor is at the end of a paragraph
    const after = `${at + count < page.length ? '\n' : ''}${page.slice(at + count, at + count + CONTEXT).join('\n')}`;
    return [shared(before, letters(anchor.prefix), true), shared(after, letters(anchor.suffix), false)] as const;
  };
  const best = (places: readonly number[], count: number) => {
    const scored = places.map((at) => { const [p, s] = around(at, count); return { at, score: p + s, far: Math.abs(at - anchor.pIdx) }; });
    return scored.sort((a, b) => b.score - a.score || a.far - b.far)[0]?.at;
  };

  if (was.length === 0) {
    const after = swap.after == null ? -1 : best(runs(page, [letters(swap.after)]).map((i) => i + 1), 0);
    if (after === undefined) return null;
    const at = after === -1 ? 0 : after;
    // The same words may have followed when the card was made, and then they are not the card's.
    const next = letters(anchor.suffix).replace(/^\n/, '');
    const others = next !== '' && card.join('\n').slice(0, next.length) === next.slice(0, card.join('\n').length);
    return { how: !others && card.every((t, k) => page[at + k] === t) ? 'done' : 'same', at, count: 0 };
  }
  const same = best(runs(page, was), was.length);
  if (same !== undefined) return { how: 'same', at: same, count: was.length };
  // The card's own words count as in the page only where they were asked for: elsewhere they may be others' words that read the same.
  const there = runs(page, card).filter((at) => {
    const [p, s] = around(at, card.length);
    const [whole, end] = [letters(anchor.prefix), was.length === 1 ? letters(anchor.suffix) : ''];
    return (whole !== '' && p === whole.length) || (end !== '' && s === end.length) || (at === anchor.pIdx && (whole === '' || end === ''));
  });
  const done = best(there, card.length);
  return done === undefined ? null : { how: 'done', at: done, count: card.length };
}

/** The page's paragraphs once the card's stand there. */
export const swapped = <T>(page: readonly T[], { at, count }: Aim, card: readonly T[]): T[] => [...page.slice(0, at), ...card, ...page.slice(at + count)];
