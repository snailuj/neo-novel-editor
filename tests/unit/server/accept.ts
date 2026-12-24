import { locate } from '../../../src/hoard/marks/anchor.ts';
import { cutsWord } from '../../../src/hoard/review/place.ts';
import type { MarkAnchor } from '../../../src/generated/hoard-marks-v1.js';

export interface Proposal { kind: string; anchor: MarkAnchor; proposed?: string }

/**
 * The page's paragraphs after the writer accepts these suggestions in this order, as
 * neo.replace does it: each is found again in the page as it then stands, and its quote gives
 * way to the proposed text. `stranded` holds those that found no place.
 */
export function acceptAll(paragraphs: readonly string[], suggestions: readonly Proposal[]): { paragraphs: string[]; stranded: Proposal[] } {
  const page = [...paragraphs];
  const stranded: Proposal[] = [];
  for (const s of suggestions) {
    const at = locate(page, s.anchor);
    if (at === null || cutsWord(s.anchor, page[at.pIdx], at)) { stranded.push(s); continue; }
    page[at.pIdx] = page[at.pIdx].slice(0, at.off) + (s.proposed ?? '') + page[at.pIdx].slice(at.off + s.anchor.exact.length);
  }
  return { paragraphs: page, stranded };
}
