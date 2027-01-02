// The card that takes a swept tag out, for the writer to accept or decline: a deletion typed
// into a web-page note (typed-marks.ts), or for a chapter, which holds no typed marks, the
// place of a comment card (marks/anchor.ts). A place where the app would not settle the mark
// gets none. Pure.
import { paragraphTexts, pieces, textOf } from '../../hoard/html.ts';
import { type Anchor, anchorAt } from '../../hoard/marks/anchor.ts';
import { settleTyped, typedMarks } from '../typed-marks.ts';
import type { Cut } from './find.ts';

type Span = readonly [from: number, to: number];

/** Who a typed suggestion of the librarian's is signed by. */
const AUTHOR = 'Crispus';

const marked = (html: string, [from, to]: Span, date: string): string =>
  `${html.slice(0, from)}{author="${AUTHOR}" date="${date}"--${html.slice(from, to)}--}${html.slice(to)}`;

/** Whether the app finds the deletion, declines it to the very note and can accept it. */
function settles(html: string, span: Span, date: string): boolean {
  const out = marked(html, span, date);
  const mine = typedMarks(out).find((m) => m.start === span[0] && m.kind === 'deletion' && m.was![1] - m.was![0] === span[1] - span[0]);
  if (!mine) return false;
  const declined = settleTyped(out, mine, 'decline');
  return 'html' in declined && declined.html === html && 'html' in settleTyped(out, mine, 'accept');
}

/** The bytes each card takes: where another card has a tag's space, the other one beside it, or none. */
function spansOf(cuts: readonly Cut[]): (readonly [Cut, Span])[] {
  let taken = 0;
  return cuts.toSorted((a, b) => a.from - b.from).map((cut) => {
    const span = ([[cut.from, cut.to], cut.other, cut.bare] as const).find(([from]) => from >= taken) ?? cut.bare;
    taken = span[1];
    return [cut, span] as const;
  });
}

/** The note with a card round each tag that can have one, and the tags that cannot. */
export function typedCards(html: string, cuts: readonly Cut[], date: string): { html: string; refused: Cut[] } {
  const judged = spansOf(cuts).map(([cut, span]) => ({ cut, span, able: settles(html, span, date) }));
  // from the end of the file, so that the places still to be written stay where they were
  const out = judged.filter((j) => j.able).toReversed().reduce((text, { span }) => marked(text, span, date), html);
  return { html: out, refused: judged.filter((j) => !j.able).map((j) => j.cut) };
}

/** Where a chapter's card stands, or null for a tag the chapter's paragraphs cannot quote. */
export function chapterAnchor(html: string, { from, to }: Pick<Cut, 'from' | 'to'>): Anchor | null {
  const all = pieces(html);
  const pIdx = all.findIndex((p) => p.start <= from && to <= p.end);
  if (pIdx === -1 || html.slice(from, to).includes('<')) return null;
  const off = textOf(html.slice(all[pIdx]!.start, from)).length;
  return anchorAt(paragraphTexts(html), { pIdx, off, len: textOf(html.slice(from, to)).length });
}
