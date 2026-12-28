// Where a mark sits in a chapter. A mark keeps its exact quote, which lies inside one
// paragraph, and up to CONTEXT units of the chapter's text either side of it, with the
// paragraphs joined by a newline. Finding it again looks for the quote in every
// paragraph and takes the copy whose surroundings still match best; the place it was
// made only breaks a full tie. There is no fuzzy match: a quote that is gone is gone,
// and the mark is stale until it comes back. Offsets are UTF-16 units of a paragraph's
// text, as the plugin host's places count them.
//
// A link typed [[Name|words]] shows its words alone. A mark made on what a reader sees is
// looked for there and never in such a name, and its surroundings are compared as seen too,
// so it stays on its words when a link in or beside them comes to lead elsewhere.

import type { MarkAnchor } from '../../generated/hoard-marks-v1.js';
import { WIKILINK } from '../../librarian/links.ts';

export const CONTEXT = 32;

export type Anchor = MarkAnchor;

export interface Span {
  pIdx: number;
  off: number;
  len: number;
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

// The context before and after [start, end) of the joined text, never half a pair.
function context(joined: string, start: number, end: number): { prefix: string; suffix: string } {
  let prefix = joined.slice(Math.max(0, start - CONTEXT), start);
  if (prefix && start - CONTEXT > 0 && isLow(prefix.charCodeAt(0))) prefix = prefix.slice(1);
  let suffix = joined.slice(end, end + CONTEXT);
  if (suffix && end + CONTEXT < joined.length && isHigh(suffix.charCodeAt(suffix.length - 1))) suffix = suffix.slice(0, -1);
  return { prefix, suffix };
}

function starts(paragraphs: readonly string[]): number[] {
  const out: number[] = [];
  let at = 0;
  for (const p of paragraphs) {
    out.push(at);
    at += p.length + 1;
  }
  return out;
}

// A place with no length stands for its whole paragraph.
export function anchorAt(paragraphs: readonly string[], place: Span, commit: string | null = null): Anchor {
  const text = paragraphs[place.pIdx];
  if (text === undefined) throw new RangeError(`no paragraph ${place.pIdx}`);
  const whole = place.len === 0;
  const off = whole ? 0 : place.off;
  const len = whole ? text.length : place.len;
  if (off < 0 || off + len > text.length) throw new RangeError(`place ${place.off}+${place.len} is outside paragraph ${place.pIdx}`);
  const joined = paragraphs.join('\n');
  const start = starts(paragraphs)[place.pIdx] + off;
  return { exact: text.slice(off, off + len), ...context(joined, start, start + len), pIdx: place.pIdx, off, commit };
}

// An insertion's anchor: a point between two units, with an empty quote.
export function anchorPoint(paragraphs: readonly string[], point: { pIdx: number; off: number }, commit: string | null = null): Anchor {
  const text = paragraphs[point.pIdx];
  if (text === undefined) throw new RangeError(`no paragraph ${point.pIdx}`);
  if (point.off < 0 || point.off > text.length) throw new RangeError(`point ${point.off} is outside paragraph ${point.pIdx}`);
  const start = starts(paragraphs)[point.pIdx] + point.off;
  return { exact: '', ...context(paragraphs.join('\n'), start, start), pIdx: point.pIdx, off: point.off, commit };
}

function sharedEnd(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function sharedStart(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

// ---- as a reader sees it -------------------------------------------------------------------
/** What a typed link does not show: `lead` when its words come after it. */
interface Unseen { from: number; to: number; lead: boolean }

/** What the links typed in one paragraph do not show: the name before the words, a pipe with none after it, and the space beside either. */
function unseenIn(text: string): Unseen[] {
  if (!text.includes('[[')) return [];
  // a break in a line is a space to a link, and of two "[[" before a "]]" the first is just text
  const line = text.replace(/[\t\r\n\f]/g, ' ').replace(/\[\[(?=(?:(?!\]\]).)*?\[\[)/g, '  ');
  return [...line.matchAll(WIKILINK)].flatMap((m) => {
    if (m.groups!['embed']) return [];
    const [start, close] = [m.index + 2, m.index + m[0].length - 2];
    const display = m.groups!['display'] ?? '';
    const words = display.replace(/^\\?\|/, '');
    const [from, to] = words.trim() ? [close - words.length, close] : [start, close - display.length];
    const shown = line.slice(from, to);
    const cuts = [{ from: start, to: to - shown.trimStart().length, lead: true }, { from: from + shown.trimEnd().length, to: close, lead: false }];
    return cuts.filter((cut) => cut.from < cut.to);
  });
}

/** Text with what no reader sees of it, what they do see, and where each unit of that is in the text as written. */
interface Seen { raw: string; unseen: Unseen[]; text: string; at: number[] }

function seen(raw: string, unseen: Unseen[]): Seen {
  const at: number[] = [];
  let text = '';
  let from = 0;
  for (const cut of [...unseen, { from: raw.length, to: raw.length }]) {
    text += raw.slice(from, cut.from);
    for (let i = from; i < cut.from; i++) at.push(i);
    from = cut.to;
  }
  return { raw, unseen, text, at };
}

interface Page extends Seen { starts: number[] }

// the marks of a page are placed one after another in the same paragraphs
const pages = new WeakMap<readonly string[], Page>();
function pageOf(paragraphs: readonly string[]): Page {
  let page = pages.get(paragraphs);
  if (!page) {
    const at = starts(paragraphs);
    const unseen = paragraphs.flatMap((p, i) => unseenIn(p).map((cut) => ({ ...cut, from: cut.from + at[i]!, to: cut.to + at[i]! })));
    pages.set(paragraphs, page = { ...seen(paragraphs.join('\n'), unseen), starts: at });
  }
  return page;
}

/** The first seen unit at or after a place in the text as written. */
function seenFrom({ at }: Seen, place: number): number {
  let [low, high] = [0, at.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at[middle]! < place) low = middle + 1;
    else high = middle;
  }
  return low;
}

type Words = Pick<Anchor, 'prefix' | 'exact' | 'suffix'>;

interface Quote extends Words {
  /** The words before and after a point that it can be found by: all of them, or those without a link cut in two, which may be cut in the name it hides. */
  before: string[];
  after: string[];
  /** Its point was where readers see nothing. */
  hidden: boolean;
}

/** Fewer letters than this are found anywhere. */
const FEW = 8;

/** An anchor as its readers saw it. */
function quoteOf({ prefix, exact, suffix }: Words): Quote {
  const all = prefix + exact + suffix;
  // a link that the ends of the surroundings cut in two is still a link
  const [open, close] = [all.indexOf('[['), all.indexOf(']]')];
  const head = prefix.length >= CONTEXT - 1 && close !== -1 && (open === -1 || close < open) ? '[[' : '';
  const tail = suffix.length >= CONTEXT - 1 && all.lastIndexOf('[[') > all.lastIndexOf(']]') ? ']]' : '';
  const whole = head + all + tail;
  const quote = seen(whole, unseenIn(whole));
  const [a, b, c, d] = [0, prefix.length, prefix.length + exact.length, all.length].map((n) => seenFrom(quote, head.length + n)) as [number, number, number, number];
  const [near, far] = [quote.text.slice(a, b), quote.text.slice(c, d)];
  const enough = (text: string) => (text.length < FEW ? [] : [text]);
  return {
    prefix: near, exact: quote.text.slice(b, c), suffix: far,
    before: [near, ...(head ? enough(near.slice(near.indexOf(']]') + 2)) : [])],
    after: [far, ...(tail ? enough(far.slice(0, Math.max(0, far.lastIndexOf('[[')))) : [])],
    hidden: isHidden(quote, head.length + prefix.length),
  };
}

/** Whether words put at a place would be where no reader sees them. */
const isHidden = ({ unseen }: Seen, place: number): boolean => unseen.some((cut) => place < cut.to && (cut.lead ? place >= cut.from : place > cut.from));

/** Every place where `part` begins in `text`. */
function* placesOf(text: string, part: string): Generator<number> {
  for (let i = part ? text.indexOf(part) : -1; i !== -1; i = text.indexOf(part, i + 1)) yield i;
}

// ---- finding a mark ------------------------------------------------------------------------
/** How much of what stood around it is around [start, end) of a text, in units. */
function likeness(text: string, start: number, end: number, { prefix, suffix }: Words): number {
  const found = context(text, start, end);
  return sharedEnd(found.prefix, prefix) + sharedStart(found.suffix, suffix);
}

/** Of the places [start, end) of the page, the one whose surroundings match best, as written or as seen; the nearest to where the mark was made among equals. */
function best(page: Page, anchor: Anchor, quote: Words, places: Iterable<[start: number, end: number]>): Span | null {
  let found: { span: Span; rank: number[] } | null = null;
  for (const [start, end] of places) {
    const pIdx = page.starts.findLastIndex((at) => at <= start);
    const off = start - page.starts[pIdx]!;
    const like = Math.max(
      likeness(page.raw, start, end, anchor),
      page.unseen.length || quote.prefix !== anchor.prefix || quote.suffix !== anchor.suffix ? likeness(page.text, seenFrom(page, start), seenFrom(page, end), quote) : 0,
    );
    const rank = [-like, Math.abs(pIdx - anchor.pIdx), Math.abs(off - anchor.off)];
    const differs = found ? rank.findIndex((n, i) => n !== found!.rank[i]) : 0;
    if (!found || (differs !== -1 && rank[differs]! < found.rank[differs]!)) found = { span: { pIdx, off, len: end - start }, rank };
  }
  return found && found.span;
}

/** Whether the page still reads the same around [start, end) as when the mark was made. */
const isAsItWas = ({ raw }: Page, start: number, end: number, { prefix, suffix }: Words) => start >= prefix.length && raw.startsWith(prefix, start - prefix.length) && raw.startsWith(suffix, end);

// An insertion point is where the whole of its prefix ends or the whole of its suffix
// starts; of those, the one whose other side matches more wins, then the nearest.
function* pointsLike(paragraphs: readonly string[], page: Page, anchor: Anchor, quote: Quote): Generator<[number, number]> {
  const points = new Set<number>();
  if (!anchor.prefix && !anchor.suffix) points.add(0);
  for (const i of placesOf(page.raw, anchor.prefix)) points.add(i + anchor.prefix.length);
  for (const i of placesOf(page.raw, anchor.suffix)) points.add(i);
  if (!quote.hidden) {
    for (const point of points) if (isHidden(page, point)) points.delete(point);
    const written = (i: number) => {
      const after = i === 0 ? 0 : page.at[i - 1]! + 1;
      return page.unseen.some((cut) => cut.lead && cut.from === after) ? page.at[i] ?? after : after;
    };
    for (const words of quote.before) for (const i of placesOf(page.text, words)) points.add(written(i + words.length));
    for (const words of quote.after) for (const i of placesOf(page.text, words)) points.add(written(i));
  }
  // not on the newline between two paragraphs, nor past the last
  for (const point of [...points].sort((a, b) => a - b)) {
    const pIdx = page.starts.findLastIndex((at) => at <= point);
    if (pIdx !== -1 && point - page.starts[pIdx]! <= paragraphs[pIdx]!.length) yield [point, point];
  }
}

function* copiesOf(page: Page, anchor: Anchor, quote: Words): Generator<[number, number]> {
  for (const start of placesOf(page.raw, anchor.exact)) {
    const end = start + anchor.exact.length;
    const shown = page.text.slice(seenFrom(page, start), seenFrom(page, end));
    if (!quote.exact || shown === quote.exact || (shown && isAsItWas(page, start, end, anchor))) yield [start, end];
  }
  for (const i of placesOf(page.text, quote.exact)) yield [page.at[i]!, page.at[i + quote.exact.length - 1]! + 1];
}

export function locate(paragraphs: readonly string[], anchor: Anchor): Span | null {
  const { exact } = anchor;
  if (exact.includes('\n') || !paragraphs.length) return null;
  const page = pageOf(paragraphs);
  const quote = quoteOf(anchor);
  return best(page, anchor, quote, exact ? copiesOf(page, anchor, quote) : pointsLike(paragraphs, page, anchor, quote));
}

/** The chapter's text on either side of a span, as an anchor made there would hold it. */
export function surroundings(paragraphs: readonly string[], span: Span): { prefix: string; suffix: string } {
  const start = starts(paragraphs)[span.pIdx] + span.off;
  return context(paragraphs.join('\n'), start, start + span.len);
}

/** How much of an anchor, in letters, still reads the same around a span it was found at. */
export function agreement(paragraphs: readonly string[], anchor: Anchor, span: Span): number {
  const found = surroundings(paragraphs, span);
  return span.len + sharedEnd(found.prefix, anchor.prefix) + sharedStart(found.suffix, anchor.suffix);
}
