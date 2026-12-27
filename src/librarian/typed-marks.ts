// Suggestions typed in an ordinary HTML note as CriticMarkup: the marks of a Markdown note
// (marks.ts, whose grammar this keeps) after the note became HTML. A converted note holds
// them as text, with the links and formatting inside them as real tags and `~>`, `>>` and
// `<<` escaped; the app's own editor leaves `>` raw. This reads them out of the file's
// bytes, says where the words of each stand on the lines a reader sees, and settles one.
//
// Settling changes no byte outside the mark, but for a block that is the mark's own: a
// paragraph or an item declined goes with its line and one blank line beside it, and a
// paragraph that adds a list item (`{++- New item++}`) goes into the list right before it.
// A mark that cuts through a tag, so that the note's tags would no longer pair up, is
// refused, and so is one that is no longer where it was read. Offsets are into the file's
// text, unless they are called a line's. Pure.
import { decode, markup, noteBlocks, textOf, type Markup } from './html-note.ts';
import { marksInWords, paragraphBreaks, type Mark, type MarkKind } from './marks.ts';

export type Span = readonly [from: number, to: number];
export type TypedKind = Exclude<MarkKind, 'ai'>;
export type Verdict = 'accept' | 'decline';

export interface TypedMark {
  kind: TypedKind;
  /** The whole mark in the file, signs included, and its bytes as read. */
  start: number;
  end: number;
  raw: string;
  /** As the mark gives them; '' when it does not. */
  author: string;
  date: string;
  /** The words that stand and would go, or are highlighted. */
  was: Span | null;
  /** The words the mark asks for. */
  now: Span | null;
  /** A comment's words. */
  note: Span | null;
  /** What the mark adds, drops or changes: a whole block of its own, or words within one. */
  of: 'words' | 'paragraph' | 'item' | 'heading';
}

/** Why a mark was not settled: it is not where it was read, or is there more than once, or the note's formatting or lists would not pair up. */
export type Unsettled = 'stale' | 'several' | 'formatting' | 'list';
export type Settled = { html: string } | { why: Unsettled };

/** A run of a mark's text on one line (noteBlocks) of the note, placed by the text the line shows. */
export interface TypedPiece {
  /** The mark's place in the list given. */
  mark: number;
  line: number;
  off: number;
  len: number;
  text: string;
  /** Its signs and attributes, the words that stand, the words asked for, highlighted words, or a comment. */
  part: 'sign' | 'was' | 'now' | 'mark' | 'note';
}

// ---- reading -----------------------------------------------------------------------------

/** Stands for a tag in the words, so that one inside a sign breaks the sign. */
const TAG_CHAR = '\ufffc';
/** A mark may run on from one list item into the next, and no further than the list. */
const LISTS = new Set(['ul', 'ol', 'li']);
const CODE = new Set(['code', 'pre']);
const ENTITY = /&(?:#x[0-9a-f]+|#\d+|[a-z]+);/gi;

/** The note's words with where each one's bytes start and end, and the offsets no mark crosses. */
interface Words { text: string; from: number[]; to: number[]; breaks: number[] }

function wordsOf(html: string): Words {
  const words: Words = { text: '', from: [], to: [], breaks: [] };
  const put = (chars: string, from: number, to: number) => {
    words.text += chars;
    for (let i = 0; i < chars.length; i++) { words.from.push(from); words.to.push(to); }
  };
  const plain = (from: number, to: number) => { for (let i = from; i < to; i++) put(html[i]!, i, i + 1); };
  const read = (from: number, to: number) => {
    let at = from;
    for (const m of html.slice(from, to).matchAll(ENTITY)) {
      const start = from + m.index;
      plain(at, start);
      at = start + m[0].length;
      put(decode(m[0]), start, at);
    }
    plain(at, to);
  };
  let at = 0;
  for (const m of solid(html)) {
    read(at, m.at);
    if (m.block && !LISTS.has(m.tag)) words.breaks.push(words.text.length);
    put(TAG_CHAR, m.at, m.end);
    at = m.end;
  }
  read(at, html.length);
  words.breaks = [...words.breaks, ...paragraphBreaks(words.text)].sort((a, b) => a - b);
  return words;
}

/** The note's markup with each run of code, tags and words, as one piece. */
function* solid(html: string): Generator<Markup> {
  let code: Markup | null = null;
  for (const m of markup(html)) {
    if (code) {
      if (!m.closes || m.tag !== code.tag) continue;
      yield { ...code, end: m.end };
      code = null;
    } else if (CODE.has(m.tag) && !m.closes) code = m;
    else yield m;
  }
  if (code) yield { ...code, end: html.length };
}

const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
const NOUNS: Record<string, TypedMark['of']> = { p: 'paragraph', blockquote: 'paragraph', li: 'item', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading' };

/** What a mark is the whole of, or whose items it runs into. */
function nounFor(html: string, tags: readonly Markup[], mark: Pick<TypedMark, 'start' | 'end' | 'kind' | 'now' | 'was'>): TypedMark['of'] {
  if (mark.kind === 'highlight' || mark.kind === 'comment') return 'words';
  const box = blocksAround(html, tags, mark.start, mark.end)[0];
  const words = html.slice(...(mark.now ?? mark.was)!);
  if (mark.kind === 'insertion' && box?.tag === 'p' && ITEM.test(words)) return 'item';
  if (mark.kind !== 'substitution' && /<li\b/i.test(words)) return 'item';
  return (box && NOUNS[box.tag]) ?? 'words';
}

/** Every mark typed in the note, in order. */
export function typedMarks(html: string): TypedMark[] {
  if (!html.includes('{')) return [];
  const words = wordsOf(html);
  const found = marksInWords(words.text, words.breaks);
  if (!found.length) return [];
  const tags = [...markup(html)];
  const span = (s: Mark['authorSpan']): Span | null => s && [words.from[s[0]]!, words.from[s[1]]!];
  return found.map((m) => {
    const [start, end] = [words.from[m.start]!, words.to[m.end - 1]!];
    const kind = m.kind === 'ai' ? 'insertion' : m.kind;
    const mark = { kind, start, end, was: span(m.authorSpan), now: span(m.proposedSpan), note: span(m.commentSpan) };
    return {
      ...mark, raw: html.slice(start, end), of: nounFor(html, tags, mark),
      author: m.attrs['author'] ?? '', date: m.attrs['date'] ?? '',
    };
  });
}

// ---- drawing -----------------------------------------------------------------------------

/** The mark's bytes in order, each stretch as what it is. */
export function partsOf(html: string, mark: TypedMark): { part: TypedPiece['part']; span: Span }[] {
  const out: { part: TypedPiece['part']; span: Span }[] = [];
  let at = mark.start;
  const add = (part: TypedPiece['part'], span: Span | null) => {
    if (!span) return;
    // the `- ` of a paragraph that adds a list item is a sign too: the item has a bullet of its own
    const bullet = mark.of === 'item' && part === 'now' ? ITEM.exec(html.slice(...span))?.[0].length ?? 0 : 0;
    out.push({ part: 'sign', span: [at, span[0] + bullet] }, { part, span: [span[0] + bullet, span[1]] });
    at = span[1];
  };
  add(mark.kind === 'highlight' ? 'mark' : 'was', mark.was);
  add('now', mark.now);
  add('note', mark.note);
  out.push({ part: 'sign', span: [at, mark.end] });
  return out;
}

/** Reads a fragment's text. The window has a better one than textOf: its own parser knows every entity. */
export type ReadText = (html: string) => string;

/** The words of a mark as a reader sees them: those that stand, those asked for and a comment's; '' for none. */
export function typedWords(html: string, mark: TypedMark, read: ReadText = textOf): { was: string; now: string; note: string } {
  const said = { was: '', now: '', note: '' };
  for (const { part, span } of partsOf(html, mark)) {
    if (part !== 'sign') said[part === 'mark' ? 'was' : part] = read(html.slice(...span)).trim();
  }
  return said;
}

/** Where each mark's signs and words stand on the note's lines, in order; the marks are in order too. */
export function typedPieces(html: string, marks: readonly TypedMark[], read: ReadText = textOf): TypedPiece[] {
  const pieces: TypedPiece[] = [];
  const parts = marks.flatMap((mark, n) => partsOf(html, mark).map((p) => ({ ...p, mark: n })));
  let next = 0;
  for (const [line, { start, end }] of noteBlocks(html).entries()) {
    // the line's text is read up to `at`, and comes to `off` characters
    let [at, off] = [start, 0];
    for (; next < parts.length; next++) {
      const { mark, part, span } = parts[next]!;
      const [from, to] = [Math.max(span[0], start), Math.min(span[1], end)];
      if (from < to) {
        off += read(html.slice(at, from)).length;
        const text = read(html.slice(from, to));
        if (text) pieces.push({ mark, line, off, len: text.length, text, part });
        off += text.length;
        at = to;
      }
      // the rest of this one is on a later line
      if (span[1] > end) break;
    }
  }
  return pieces;
}

// ---- settling ----------------------------------------------------------------------------

/** Tags that have no end tag. */
const VOID = new Set(['br', 'img', 'hr', 'wbr', 'input', 'col', 'area', 'base', 'embed', 'link', 'meta', 'source', 'track']);
/** Blocks that go when nothing is left in them; a table's cell and the note's own frame stay. */
const REMOVABLE = new Set(['p', 'li', 'ul', 'ol', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dt', 'dd', 'dl']);

/** Whether the tags pair up, or, when `swap` allows it, end what was open and open the same again (`</li><li>`). */
function even(tags: readonly Markup[], swap = false): boolean {
  const ended: string[] = [];
  const open: string[] = [];
  for (const { tag, closes, silent } of tags) {
    if (!tag || silent || VOID.has(tag)) continue;
    if (!closes) open.push(tag);
    else if (open.at(-1) === tag) open.pop();
    else if (open.length) return false;
    else ended.push(tag);
  }
  return swap ? ended.length === open.length && ended.every((tag, i) => tag === open.at(-1 - i)) : !ended.length && !open.length;
}

/** Whether the words between each block tag and the next have their inline tags paired. */
function evenWords(html: string): boolean {
  const run: Markup[] = [];
  for (const m of markup(html)) {
    if (!m.block) run.push(m);
    else if (!even(run.splice(0))) return false;
  }
  return even(run);
}

/** How many of the note's tags have no partner; one that crosses another counts too. */
function unpaired(html: string): number {
  let count = 0;
  const open: string[] = [];
  for (const { tag, closes, silent } of markup(html)) {
    if (!tag || silent || VOID.has(tag)) continue;
    if (!closes) { open.push(tag); continue; }
    const at = open.lastIndexOf(tag);
    count += at === -1 ? 1 : open.length - 1 - at;
    if (at !== -1) open.length = at;
  }
  return count + open.length;
}

/** The place of the first of the tags that is so, when every one after it is so too; their number for none. */
function firstWhere(tags: readonly Markup[], so: (tag: Markup) => boolean): number {
  let [from, to] = [0, tags.length];
  while (from < to) {
    const mid = (from + to) >> 1;
    if (so(tags[mid]!)) to = mid;
    else from = mid + 1;
  }
  return from;
}

interface Box { tag: string; from: number; to: number }

/** The blocks that hold the span and nothing else, the innermost first. */
function blocksAround(html: string, tags: readonly Markup[], start: number, end: number): Box[] {
  const found: Box[] = [];
  let [from, to] = [start, end];
  let i = firstWhere(tags, (t) => t.end > start) - 1;
  let j = firstWhere(tags, (t) => t.at >= end);
  for (; i >= 0 && j < tags.length; i--, j++) {
    const [open, close] = [tags[i]!, tags[j]!];
    const pair = !open.closes && close.closes && open.tag === close.tag && (!open.block || REMOVABLE.has(open.tag));
    if (!pair || html.slice(open.end, from).trim() || html.slice(to, close.at).trim()) break;
    [from, to] = [open.at, close.end];
    if (open.block) found.push({ tag: open.tag, from, to });
  }
  return found;
}

/** The box with the rest of its line, when it has lines of its own, and one blank line beside it. */
function withItsLine(html: string, box: Box): Span {
  const lead = /(?:^|\n)([ \t]*)$/.exec(html.slice(0, box.from));
  const tail = /^[ \t]*(?:\r?\n|$)/.exec(html.slice(box.to));
  if (!lead || !tail) return [box.from, box.to];
  const [from, to] = [box.from - lead[1]!.length, box.to + tail[0].length];
  const after = /^[ \t]*\r?\n/.exec(html.slice(to));
  if (after) return [from, to + after[0].length];
  const before = /\n([ \t]*\r?\n)$/.exec(html.slice(0, from));
  return [from - (before?.[1]!.length ?? 0), to];
}

const cut = (html: string, [from, to]: Span) => html.slice(0, from) + html.slice(to);

/** Words that add list items, each as an item. */
const itemsIn = (words: string) => words.split(/\r?\n(?=[ \t]*(?:[-*+]|\d+[.)])[ \t])/).map((item) => `<li>${item.replace(ITEM, '').trimEnd()}</li>`);

/** The items put at the end of the list right before the paragraph, or in a list in its place. */
function withItems(html: string, tags: readonly Markup[], box: Box, list: 'ul' | 'ol', items: readonly string[]): string {
  const eol = html.includes('\r\n') ? '\r\n' : '\n';
  const last = tags.findLast((t) => t.end <= box.from);
  if (!last?.closes || last.tag !== list || html.slice(last.end, box.from).trim()) {
    return html.slice(0, box.from) + [`<${list}>`, ...items, `</${list}>`].join(eol) + html.slice(box.to);
  }
  // on lines of their own where the list's end has one, so no line there changes
  const lead = /\n([ \t]*)$/.exec(html.slice(0, last.at));
  const added = lead ? items.map((item) => item + eol).join('') : items.join('');
  const at = last.at - (lead?.[1]!.length ?? 0);
  const [from, to] = withItsLine(html, box);
  return html.slice(0, at) + added + html.slice(at, from) + html.slice(to);
}

/** The run of words the mark is in, from the block tag before it to the one after, with `words` in its place. */
function runWith(html: string, tags: readonly Markup[], mark: TypedMark, words: string): string {
  const before = tags.findLast((t) => t.block && t.end <= mark.start)?.end ?? 0;
  const after = tags.find((t) => t.block && t.at >= mark.end)?.at ?? html.length;
  return html.slice(before, mark.start) + words + html.slice(mark.end, after);
}

/** The words the verdict keeps; a highlight or a comment is dismissed by either. */
function kept(mark: TypedMark, verdict: Verdict): Span | null {
  if (mark.kind === 'highlight') return mark.was;
  if (mark.kind === 'comment') return null;
  return verdict === 'accept' ? mark.now : mark.was;
}

/** The note with the mark gone and the words kept in its place, as an item of a list when they are to be one; null when their formatting is uneven. */
function replaced(html: string, mark: TypedMark, keep: Span | null, accepted: boolean): string | null {
  const words = keep ? html.slice(...keep) : '';
  const tags = [...markup(html)];
  const boxes = blocksAround(html, tags, mark.start, mark.end);
  if (!words.trim() && boxes.length) return cut(html, withItsLine(html, boxes.at(-1)!));
  const items = accepted && mark.kind === 'insertion' && mark.of === 'item' && boxes[0]?.tag === 'p' ? itemsIn(words) : null;
  if (!evenWords(runWith(html, tags, mark, items?.join('') ?? words))) return null;
  if (items) return withItems(html, tags, boxes[0]!, /^\s*\d/.test(words) ? 'ol' : 'ul', items);
  return html.slice(0, mark.start) + words + html.slice(mark.end);
}

/**
 * The note with one mark settled: accepted, or declined, which leave a highlight's words
 * and take a comment away alike. The mark is as typedMarks read it; when the note no
 * longer holds it there, nothing is settled.
 */
export function settleTyped(html: string, mark: TypedMark, verdict: Verdict): Settled {
  const found = typedMarks(html).find((m) => m.start === mark.start && m.raw === mark.raw);
  if (!found) return { why: 'stale' };
  const keep = kept(found, verdict);
  const gone = [found.was, found.now, found.note].filter((span): span is Span => !!span && span !== keep);
  if (!gone.every((span) => even([...markup(html.slice(...span))].filter((m) => m.block), true))) return { why: 'list' };
  const next = replaced(html, found, keep, verdict === 'accept');
  // a tag that opens in the mark may be ended blocks away, out of the run of words judged above
  return next === null || unpaired(next) > unpaired(html) ? { why: 'formatting' } : { html: next };
}

/**
 * A mark of one text of the note settled in a later one. It is known there by its bytes, so
 * it is refused when they are there no more, or were in either text more than once: the one
 * left may not be the one meant.
 */
export function settleInLater(html: string, mark: TypedMark, marks: readonly TypedMark[], verdict: Verdict): Settled {
  const same = (m: TypedMark) => m.raw === mark.raw;
  const now = typedMarks(html).filter(same);
  if (!now.length) return { why: 'stale' };
  if (now.length > 1 || marks.filter(same).length > 1) return { why: 'several' };
  return settleTyped(html, now[0]!, verdict);
}
