// Where the change of a suggestion the writer accepts goes, or that the page has it already.
//
// To draw a mark, the best match of its words will do (anchor.ts). To change the page it will
// not: a short line such as "Yes." stands in many places, and with its own paragraph gone the
// best match is somebody else's. So the words around it must read as they did, on one side at
// least, where a neighbour that took a suggestion of its own counts as it read before that too.
import type { Mark } from '../../generated/hoard-marks-v1.js';
import { CONTEXT, locate, surroundings, type Anchor, type Span } from '../marks/anchor.ts';
import { isSuggestion } from '../marks/model.ts';

export type PlaceFor = { there: true } | { there: false; place: Span };

/** Letters that must read the same on one side of a place, and with its own words in all. */
const ONE_SIDE = 8;
const IN_ALL = 20;
/** A quote this long, that stands once, needs nothing around it. */
const ALONE = 64;

// A context shorter than CONTEXT, but for half a character, ends where the chapter does, and is only like one that ends there too.
const EDGE = '\u0002';
const edged = (side: string) => (side.length < CONTEXT - 1 ? `${side}${EDGE}` : side);
const reversed = (side: string) => side.split('').reverse().join('');
const alike = (a: string, b: string) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n += 1; return n; };

/** Whether a word runs on over the end of one text into the next. */
const runsOn = (a: string, b: string) => /[\p{L}\p{M}\p{N}]['\u2019]?$/u.test(a) && /^['\u2019]?[\p{L}\p{M}\p{N}]/u.test(b);

/** Whether a place cuts a word in two that the mark did not: the quote is then part of some longer word there. */
export function cutsWord({ exact, prefix, suffix }: Anchor, text: string, { off, len }: Span): boolean {
  if (exact === '') return runsOn(text.slice(0, off), text.slice(off)) && !runsOn(prefix, suffix);
  return (runsOn(text.slice(0, off), exact) && !runsOn(prefix, exact)) || (runsOn(exact, text.slice(off + len)) && !runsOn(exact, suffix));
}

/** How much around a place reads as it did where the mark was made, or null when too little does. */
function agrees(anchor: Anchor, place: Span, pages: readonly (readonly string[])[]): number | null {
  const [was, wasNext] = [edged(reversed(anchor.prefix)), edged(anchor.suffix)];
  let [before, after] = [0, 0];
  for (const page of pages) {
    const { prefix, suffix } = surroundings(page, place);
    before = Math.max(before, alike(edged(reversed(prefix)), was));
    after = Math.max(after, alike(edged(suffix), wasNext));
  }
  const oneSide = before >= Math.min(ONE_SIDE, was.length) || after >= Math.min(ONE_SIDE, wasNext.length);
  const inAll = anchor.exact.length + before + after >= Math.min(IN_ALL, anchor.exact.length + was.length + wasNext.length);
  const alone = anchor.exact.length >= ALONE && pages[0].join('\n').split(anchor.exact).length === 2;
  return (oneSide && inAll) || alone ? before + after : null;
}

/** `marks` are those of the mark's own file; null when the words it changes are not on the page. */
export function placeFor(mark: Mark, paragraphs: readonly string[], marks: readonly Mark[]): PlaceFor | null {
  const taken = marks.filter((m) => isSuggestion(m.kind) && m.state === 'accepted' && m.id !== mark.id && m.proposed);
  const far = (m: Mark, i: number) => Math.abs(m.anchor.pIdx - i);
  const earlier = paragraphs.map((text, i) => {
    const m = taken.filter((x) => text.includes(x.proposed!)).sort((a, b) => far(a, i) - far(b, i))[0];
    return m ? text.replace(m.proposed!, () => m.anchor.exact) : text;
  });
  const look = (anchor: Anchor): { place: Span; score: number } | null => {
    const place = locate(paragraphs, anchor);
    if (!place || cutsWord(anchor, paragraphs[place.pIdx], place)) return null;
    const score = agrees(anchor, place, [paragraphs, earlier.map((text, i) => (i === place.pIdx ? paragraphs[i] : text))]);
    return score === null ? null : { place, score };
  };
  const before = look(mark.anchor);
  const after = look({ ...mark.anchor, exact: mark.proposed ?? '' });
  // New words may hold the old ones, and the old the new: what stands around them says which it is.
  if (after && (!before || after.score > before.score)) return { there: true };
  return before && { there: false, place: before.place };
}
