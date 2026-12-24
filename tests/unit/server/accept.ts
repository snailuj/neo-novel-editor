import { paragraphHtml, letters } from '../../../src/hoard/html.ts';
import { aim, swapped, type SwapMark } from '../../../src/hoard/marks/swap.ts';

export const lettersOf = (html: string) => paragraphHtml(html).map(letters);

/**
 * The page's paragraphs after the writer accepts these suggestions in this order, as the app
 * does it. `left` holds those whose paragraphs are not on the page as the card shows them.
 */
export function acceptAll<T extends SwapMark>(paragraphs: readonly string[], cards: readonly T[]): { paragraphs: string[]; left: T[] } {
  let page = [...paragraphs];
  const left: T[] = [];
  for (const card of cards) {
    const at = aim(page, card);
    if (at?.how === 'same') page = swapped(page, at, card.swap.card.map(letters)); else if (at?.how !== 'done') left.push(card);
  }
  return { paragraphs: page, left };
}
