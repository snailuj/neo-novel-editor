// What the window draws for one chapter's marks: where each is found now, the places to
// highlight under each name, and which are stale. Pure, so it is tested without a page.
// Only open and flagged marks are drawn; resolved, accepted and rejected ones stay in
// the list but not on the page. An open or flagged mark whose quote is gone is stale:
// listed, not drawn. A closed one is not, since an accepted change takes its words away.
// An insertion has no words, so it is drawn on the letter after its point, or the one
// before at a paragraph's end. One that swaps whole paragraphs is drawn on all of those.
import type { Mark } from '../../generated/hoard-marks-v1.js';
import { lettersAndNotes } from '../html.ts';
import { agreement, locate, type Span } from './anchor.ts';
import { isSuggestion } from './model.ts';
import { aim, isSwap, type PageLetters, type SwapMark } from './swap.ts';

export const NAMES = ['comment', 'highlight', 'suggestion', 'insertion', 'flagged'] as const;
export type DrawName = (typeof NAMES)[number];

export interface Place { chId: string; pIdx: number; off: number; len: number }

export interface Drawn {
  /** Every mark's span now; null when its quote is gone. */
  found: Map<string, Span | null>;
  places: Record<DrawName, Place[]>;
  /** The mark each place is of. */
  whose: Map<Place, string>;
  stale: string[];
}

/** A page's paragraphs in both ways marks are placed by, each read when it is first asked for. */
export interface PageText {
  /** Each one's textContent. */
  paragraphs(): readonly string[];
  /** The same, as a card of a clash is held against them. */
  letters(): PageLetters;
}

const drawnUnder = (mark: Mark): DrawName | null => {
  if (mark.state === 'flagged') return 'flagged';
  if (mark.state !== 'open') return null;
  if (mark.kind === 'insertion') return 'insertion';
  if (isSuggestion(mark.kind)) return 'suggestion';
  return mark.kind === 'highlight' ? 'highlight' : 'comment';
};

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

// The letter beside an insertion's point, whole even when it is a surrogate pair.
function letterBeside(text: string, off: number): { off: number; len: number } | null {
  if (off < text.length) return { off, len: isHigh(text.charCodeAt(off)) && isLow(text.charCodeAt(off + 1)) ? 2 : 1 };
  if (off === 0) return null;
  const pair = off >= 2 && isLow(text.charCodeAt(off - 1)) && isHigh(text.charCodeAt(off - 2));
  return pair ? { off: off - 2, len: 2 } : { off: off - 1, len: 1 };
}

// The paragraphs a swap changes, or has changed, each a span over the whole of it, and for one that only puts some in the point they go after.
function spansOf(mark: SwapMark, text: PageText): Span[] {
  const [found, paragraphs] = [aim(text.letters(), mark), text.paragraphs()];
  if (!found) return [];
  if (found.count > 0) return paragraphs.slice(found.at, found.at + found.count).map((p, i) => ({ pIdx: found.at + i, off: 0, len: p.length }));
  const pIdx = Math.max(0, found.at - 1);
  return [{ pIdx, off: found.at === 0 ? 0 : (paragraphs[pIdx] ?? '').length, len: 0 }];
}

export function drawChapter(chId: string, marks: readonly Mark[], text: PageText): Drawn {
  const paragraphs = text.paragraphs();
  const drawn: Drawn = { found: new Map(), places: { comment: [], highlight: [], suggestion: [], insertion: [], flagged: [] }, whose: new Map(), stale: [] };
  for (const mark of marks) {
    const spans = isSwap(mark) ? spansOf(mark, text) : [locate(paragraphs, mark.anchor)].filter((s) => s !== null);
    drawn.found.set(mark.id, spans[0] ?? null);
    const name = drawnUnder(mark);
    if (name && spans.length === 0) drawn.stale.push(mark.id);
    if (!name) continue;
    for (const span of spans) {
      const at = span.len > 0 ? span : letterBeside(paragraphs[span.pIdx] ?? '', span.off);
      if (!at) continue;
      const place = { chId, pIdx: span.pIdx, off: at.off, len: at.len };
      drawn.places[name].push(place);
      drawn.whose.set(place, mark.id);
    }
  }
  return drawn;
}

/**
 * The marks still waiting in the files of chapters the book no longer lists, and any of
 * those files' in `also`; none while no book is open. A chapter that is listed but not
 * loaded is not gone.
 */
export function straysOf(marks: Readonly<Record<string, readonly Mark[]>>, chapterOrder: readonly string[] | null, also: ReadonlySet<string> = new Set()): Mark[] {
  if (!chapterOrder) return [];
  const listed = new Set(chapterOrder);
  return Object.keys(marks).filter((chId) => !listed.has(chId)).flatMap((chId) => marks[chId].filter((m) => drawnUnder(m) !== null || also.has(m.id)));
}

/** Letters of a mark's quote and surroundings that must read the same in another chapter to say its words are there now. */
const SURE = 20;

/** Whether these paragraphs, of another chapter than the mark's own, hold the words it was made on. */
export function isIn(mark: Mark, text: PageText): boolean {
  const paragraphs = text.paragraphs();
  if (isSwap(mark)) return spansOf(mark, text).reduce((n, span) => n + span.len, 0) >= SURE;
  const span = locate(paragraphs, mark.anchor);
  return span !== null && agreement(paragraphs, mark.anchor, span) >= SURE;
}

// In page order; a stale mark sits where it was made.
export function orderForList(marks: readonly Mark[], drawn: Drawn): Mark[] {
  const key = (m: Mark) => drawn.found.get(m.id) ?? m.anchor;
  return [...marks].sort((a, b) => key(a).pIdx - key(b).pIdx || key(a).off - key(b).off);
}

const clip = (text: string, n = 140) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const quoted = (text: string) => `“${text}”`;

// What a card says its mark is about: a note's words, or the change a suggestion asks. A
// suggestion is given whole, since the writer accepts or rejects it on what the card says.
export function label(mark: Mark): string {
  const whole = (list: readonly string[]) => list.map(lettersAndNotes).join('\n');
  const [was, proposed] = isSwap(mark) ? [whole(mark.swap.page), whole(mark.swap.card)] : [mark.anchor.exact, mark.proposed ?? ''];
  switch (mark.kind) {
    case 'insertion': return `Insert ${quoted(proposed)}`;
    case 'deletion': return `Delete ${quoted(was)}`;
    case 'substitution': return `Replace ${quoted(was)}${isSwap(mark) ? '\n' : ' '}with ${quoted(proposed)}`;
    default: return quoted(clip(mark.anchor.exact));
  }
}

// The drawn mark around a caret or selection start, the smallest when they nest.
export function markAt(drawn: Drawn, marks: readonly Mark[], place: Place): string | null {
  let best: { id: string; len: number } | null = null;
  for (const mark of marks) {
    if (drawnUnder(mark) === null) continue;
    const span = drawn.found.get(mark.id);
    if (!span || span.pIdx !== place.pIdx || place.off < span.off || place.off > span.off + span.len) continue;
    if (best === null || span.len < best.len) best = { id: mark.id, len: span.len };
  }
  return best?.id ?? null;
}
