// The bare #todo tags a writer typed in a note or a chapter, each with the words it asks to
// be done and the bytes that go when it is taken out again. A tag that heads a list asks for
// the list's unticked items. Code, comments, attributes, the head and the words of a pending
// suggestion are not the writer asking. Works on the file's text, with offsets into it. Pure.
import { type Markup, type Open, markup, nest, unitsOf } from '../html-note.ts';
import { type TypedMark, typedMarks } from '../typed-marks.ts';
import { type Item, parseNote, walk } from '../tasks/parse.ts';

type Span = readonly [from: number, to: number];

/**
 * The bytes that go with a tag: the tag and the space before it, or else the one behind.
 * `other` is the space behind when there are both, else `bare`, the tag alone.
 */
export interface Cut { from: number; to: number; other: Span; bare: Span }

/** A task to be made, and those that hang under it. */
export interface Node { words: string; subs: Node[] }

/** One tag that is swept, with any in the list it heads, and the tasks they ask for. */
export interface Group { tags: Cut[]; tasks: Node[] }

export interface Found { groups: Group[]; /** tags with no words and no list */ bare: number }

const TAG = /(?<![^\s("'“‘])#todo(?![\p{L}\p{N}_/-]|\.[\p{L}\p{N}])/gu;
/** A paragraph longer than this gives the one sentence that holds its tag. */
const LONG = 120;

// ---- the note's lines -----------------------------------------------------------------------

/** The words between two block tags or breaks: each unit with where its bytes are. */
interface Line {
  text: string;
  from: number[];
  to: number[];
  code: boolean[];
  /** The block it is in. */
  kind: string;
  /** Which piece of markup ended it. */
  ender: number;
}

const blank = (): Line => ({ text: '', from: [], to: [], code: [], kind: '', ender: 0 });

function take(line: Line, html: string, from: number, to: number, code: boolean): void {
  const units = unitsOf(html.slice(from, to));
  line.text += units.text;
  for (const at of units.start) line.from.push(from + at);
  for (const at of units.end) line.to.push(from + at);
  for (let i = 0; i < units.text.length; i++) line.code.push(code);
}

const CODE = new Set(['code', 'pre']);
const KIND = /^(?:p|h[1-6]|li|td|th|div|blockquote|pre)$/;

/** Whether the piece of markup ends a line; a comment does not. */
const ends = (m: Markup): boolean => !!m.tag && (m.block || m.tag === 'br');

function linesOf(html: string, pieces: readonly Markup[]): Line[] {
  let lines: Line[] = [];
  let line = blank();
  let [at, code] = [0, 0];
  const stack: Open[] = [];
  const flush = (ender: number) => {
    if (line.text.trim()) lines.push({ ...line, ender, kind: stack.findLast((o) => KIND.test(o.tag))?.tag ?? 'p' });
    line = blank();
  };
  pieces.forEach((m, i) => {
    take(line, html, at, m.at, code > 0);
    at = m.end;
    if (ends(m)) flush(i);
    nest(stack, m);
    if (CODE.has(m.tag)) code = Math.max(0, code + (m.closes ? -1 : 1));
    // all before the body is the head, whose words are not the note's
    if (m.tag === 'body' && !m.closes) lines = [];
  });
  take(line, html, at, html.length, code > 0);
  flush(pieces.length);
  return lines;
}

// ---- the tags of a line ---------------------------------------------------------------------

interface Hit { i: number; live: boolean }

/** What a line holds once the suggestions in it are read past, and its tags. */
interface Read {
  line: Line;
  /** The units a reader has: none of a suggestion that is not yet taken. */
  seen: boolean[];
  /** The tags in those words, code left alone; live ones are asked for. */
  hits: Hit[];
}

const inside = (at: number, [from, to]: readonly [number, number]) => at >= from && at < to;

function readLine(line: Line, marks: readonly TypedMark[]): Read {
  const markAt = (at: number) => marks.find((m) => at >= m.start && at < m.end);
  const seen = line.from.map((at) => {
    const mark = markAt(at);
    return !mark || (!!mark.was && inside(at, mark.was));
  });
  const hits = [...line.text.matchAll(TAG)].map((m) => m.index)
    .filter((i) => !line.code.slice(i, i + '#todo'.length).some(Boolean))
    .map((i) => {
      const kind = markAt(line.from[i]!)?.kind;
      return { i, live: kind === undefined || kind === 'highlight' };
    });
  return { line, seen, hits };
}

const liveOf = (read: Read): Hit[] => read.hits.filter((h) => h.live);

const isSpace = (unit: string | undefined): boolean => unit === ' ' || unit === '\t' || unit === '\u00a0';

/** The tag at `i` of a line, with the space before it, or else the one behind it. */
function cutAt({ text, from, to }: Line, i: number): Cut {
  const end = i + '#todo'.length;
  const bare = [from[i]!, to[end - 1]!] as const;
  const before = isSpace(text[i - 1]) && to[i - 1] === bare[0] && text.slice(0, i - 1).trim() !== '';
  const behind = isSpace(text[end]) && from[end] === bare[1] && text.slice(end + 1).trim() !== '';
  const after: Span = [bare[0], behind ? to[end]! : bare[1]];
  const [start, stop] = before ? [from[i - 1]!, bare[1]] : after;
  return { from: start, to: stop, other: before && behind ? after : bare, bare };
}

// ---- the words ------------------------------------------------------------------------------

const HAS_WORDS = /[\p{L}\p{N}]/u;

/** A stretch of a line as a reader has it, each tag left out; `keep` leaves the tags in. */
function visible({ line, seen, hits }: Read, keep = false): string {
  const gone = new Set<number>();
  for (const { i } of keep ? [] : hits) {
    for (let k = i; k < i + '#todo'.length; k++) gone.add(k);
    // no space is left hanging before a stop
    if (/^[.,:;!?)]?$/.test(line.text[i + '#todo'.length] ?? '')) {
      for (let k = i - 1; isSpace(line.text[k]); k--) gone.add(k);
    }
  }
  let out = '';
  for (let i = 0; i < line.text.length; i++) if (seen[i] && !gone.has(i)) out += line.text[i];
  return out;
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Words with each tag taken out and the stop that parted it from them. */
function without(text: string): string {
  const leads = /^\s*#todo(?![\p{L}\p{N}_/-])/u.test(text);
  const words = oneLine(text.replace(TAG, ''));
  const out = leads ? words.replace(/^[\s:;,.\-–—]+/, '') : words;
  return HAS_WORDS.test(out) ? out : '';
}

const SENTENCES = new Intl.Segmenter('en', { granularity: 'sentence' });

/** The sentence of a long paragraph that holds its tag; the one beside it when the tag is all it holds. */
function sentence(read: Read): string {
  const text = visible(read, true);
  // a `#` starts no sentence, so a capital of the same length stands in while they are parted
  const parts = [...SENTENCES.segment(text.replace(TAG, 'Xtodo'))].map((s) => text.slice(s.index, s.index + s.segment.length));
  const at = parts.findIndex((p) => p.search(TAG) !== -1);
  const near = [parts[at], parts[at - 1], parts[at + 1]].map((p) => without(p ?? ''));
  return near.find(Boolean) ?? '';
}

function wordsOf(read: Read): string {
  const all = without(visible(read, true));
  return all.length > LONG ? sentence(read) : all;
}

// ---- lists ----------------------------------------------------------------------------------

const LISTS = new Set(['ul', 'ol']);

/** Whether the piece may stand between a line and the list it heads; `own` is the end tag of the line's block, not yet met. */
function passes(m: Markup, own: string): boolean {
  return !m.tag || m.tag === 'br' || (m.closes && (!m.block || m.tag === own));
}

/** The piece that opens a list straight behind the line, or -1. */
function listBehind(html: string, pieces: readonly Markup[], line: Line): number {
  let own = line.kind === 'li' ? '' : line.kind;
  let last = pieces[line.ender]?.at ?? html.length;
  for (let i = line.ender; i < pieces.length; i++) {
    const m = pieces[i]!;
    if (html.slice(last, m.at).trim()) return -1;
    last = m.end;
    if (LISTS.has(m.tag) && !m.closes) return i;
    if (!passes(m, own)) return -1;
    if (m.closes && m.tag === own) own = '';
  }
  return -1;
}

/** Where the list that piece `open` opens ends. */
function endOfList(html: string, pieces: readonly Markup[], open: number): number {
  let depth = 0;
  for (let i = open; i < pieces.length; i++) {
    const m = pieces[i]!;
    if (LISTS.has(m.tag)) depth += m.closes ? -1 : 1;
    if (!depth) return m.end;
  }
  return html.length;
}

const LEAD = /^(?:p|div|h[1-6])$/;

/** The list a line heads: its tag ends a heading or a paragraph, or stands alone, and a list follows. */
function headed(html: string, pieces: readonly Markup[], read: Read): [at: number, end: number] | null {
  const last = liveOf(read).at(-1)!.i + '#todo'.length;
  const rest = read.line.text.slice(last).split('').filter((_, i) => read.seen[last + i]).join('');
  const first = liveOf(read)[0]!.i;
  const leading = !read.line.text.slice(0, first).split('').some((unit, i) => read.seen[i] && unit.trim());
  const ending = LEAD.test(read.line.kind) && (leading || /^[\s:;,.!?\-–—]*$/.test(rest));
  if (!ending && wordsOf(read)) return null;
  const open = listBehind(html, pieces, read.line);
  return open === -1 ? null : [pieces[open]!.at, endOfList(html, pieces, open)];
}

type Walked = readonly (readonly [item: Item, above: readonly Item[]])[];

/** The tasks the unticked items of a list ask for, with those under them. */
function itemsAsked(items: readonly Item[], reads: readonly Read[]): Node[] {
  return items.filter((item) => !item.ticked).flatMap((item) => {
    const own = reads.filter((r) => inside(r.line.from[0]!, [item.openEnd, item.ownEnd]));
    const words = without(own.map((r) => visible(r, true)).join(' '));
    const subs = itemsAsked(item.children, reads);
    // an item with no words of its own hands its sub-items up
    return words ? [{ words, subs }] : subs;
  });
}

/** The items of the list that stands at that place: those under no other item of it. */
const itemsIn = (walked: Walked, list: readonly [number, number]): Item[] =>
  walked.filter(([item, above]) => inside(item.at, list) && !above.some((a) => inside(a.at, list))).map(([item]) => item);

// ---- the note -------------------------------------------------------------------------------

interface Headed { list: readonly [number, number]; group: Group }

export function found(html: string): Found {
  const pieces = [...markup(html)];
  const marks = typedMarks(html);
  const reads = linesOf(html, pieces).map((line) => readLine(line, marks));
  const walked: Walked = [...walk(parseNote(html).items)];
  const ticked = walked.filter(([item]) => item.ticked).map(([item]) => [item.at, item.end] as const);
  const out: Found = { groups: [], bare: 0 };
  const lists: Headed[] = [];
  for (const read of reads) {
    const live = liveOf(read);
    if (!live.length) continue;
    const at = read.line.from[live[0]!.i]!;
    if (ticked.some((span) => inside(at, span))) continue;
    const cuts = live.map((h) => cutAt(read.line, h.i));
    const over = lists.find((l) => inside(at, l.list));
    if (over) {
      over.group.tags.push(...cuts);
      continue;
    }
    const list = headed(html, pieces, read);
    const words = list ? '' : wordsOf(read);
    if (!list && !words) {
      out.bare++;
      continue;
    }
    const group = { tags: cuts, tasks: list ? itemsAsked(itemsIn(walked, list), reads) : [{ words, subs: [] }] };
    if (list) lists.push({ list, group });
    out.groups.push(group);
  }
  out.groups = out.groups.filter((g) => g.tasks.length);
  return out;
}
