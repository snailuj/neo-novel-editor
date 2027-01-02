// A page as its merge sees it: its blocks, each with its words. One of NEO's own is cut at its
// top-level blocks, the unit tools/git/neo-lines.js gives git's merge driver. An ordinary HTML
// note has its paragraphs inside a body, lists, quotations and tables, and is cut at its lines.
// The text is latin1, so every byte of a block comes out as it went in.
import { letters, lettersAndNotes, paragraphTexts, textOf } from '../../src/hoard/html.ts';
import { isHtmlNote, markup, nest, noteBlocks, propertyTags, type Open } from '../../src/librarian/html-note.ts';

const TAG = /<(\/?)([a-z][a-z0-9-]*)\b[^>]*>/gi;
const LINED = /^(?:p|div|h[1-6]|blockquote)$/i;
const EMPTY = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
const GAP = /[\t\n\f\r ]*/y;
const BLOCK = /<(?:p|div|h[1-6]|blockquote)\b/iy;

/** Whether a page's latin1 text is an ordinary HTML note; its byte order mark is three letters there. */
export const isNote = (latin1: string): boolean => isHtmlNote(latin1.replace(/^\u00ef\u00bb\u00bf/, ''));

/** A note cut after each line, with the blank ones that follow, but never inside a paragraph, a tag, a comment or a style. */
function lines(html: string): string[] {
  // A paragraph goes with its own tags, on lines of their own or not.
  const [open, close] = [/<(?:p|li|h[1-6])(?:\s[^<>]*)?>\s*$/i, /\s*<\/(?:p|li|h[1-6])\s*>/iy];
  let past = 0;
  const words = noteBlocks(html).map((b) => {
    const start = b.start - (open.exec(html.slice(past, b.start))?.[0].length ?? 0);
    close.lastIndex = past = b.end;
    return [start, close.test(html) ? close.lastIndex : b.end];
  });
  const whole = [...words, ...[...markup(html)].map((m) => [m.at, m.end])].sort((a, b) => a[0] - b[0]);
  const out: string[] = [];
  let from = 0;
  let next = 0;
  let reach = 0; // where the last of the pieces that began before this line end ends
  for (const m of html.matchAll(/\n[\t\n\f\r ]*/g)) {
    for (; next < whole.length && whole[next][0] <= m.index; next += 1) reach = Math.max(reach, whole[next][1]);
    if (m.index < reach) continue;
    out.push(html.slice(from, m.index + m[0].length));
    from = m.index + m[0].length;
  }
  if (from < html.length) out.push(html.slice(from));
  return out;
}

/**
 * The page cut after each top-level block that another block or the end follows, with the
 * whitespace after a block kept on it, so the parts join back to the page exactly. Mirrors
 * eachLineEnd in tools/git/neo-lines.js.
 */
export function blocks(html: string): string[] {
  if (isNote(html)) return lines(html);
  const out: string[] = [];
  const tag = new RegExp(TAG.source, TAG.flags);
  const gap = new RegExp(GAP.source, GAP.flags);
  const block = new RegExp(BLOCK.source, BLOCK.flags);
  let depth = 0;
  let from = 0;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(html))) {
    if (EMPTY.test(m[2])) continue;
    if (!m[1]) { depth += 1; continue; }
    depth = Math.max(0, depth - 1);
    if (depth || !LINED.test(m[2])) continue;
    gap.lastIndex = m.index + m[0].length;
    gap.exec(html);
    const next = gap.lastIndex;
    block.lastIndex = next;
    if (next !== html.length && !block.test(html)) continue;
    out.push(html.slice(from, next));
    from = next;
    tag.lastIndex = next;
  }
  if (from < html.length) out.push(html.slice(from));
  return out;
}

export const utf8 = (latin1: string) => Buffer.from(latin1, 'latin1').toString('utf8');
export const wordsOf = (text: string) => text.replace(/\u200b/g, '').split(/\s+/).filter((w) => w !== '');
export const sameWords = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((w, i) => w === b[i]);

export interface Block {
  html: string;
  /** For a block with no words (an image, a rule), its markup is its one word. */
  words: string[];
  /** One paragraph (in a note, one item or heading too) and nothing else, with words or empty: the only block a mark can sit in. */
  plain: boolean;
  /** The tag of a plain one. */
  tag: string;
  /** In an ordinary HTML note. */
  note: boolean;
  /** A line of a note that only opens or closes a list, a table or the like. */
  frame: boolean;
  /** What the paragraph's tags hold that its words do not show, such as a footnote's text (data-note). */
  hidden: string;
}

/** Attributes that only style a paragraph's words or say how they behave. */
const STYLING = /^(?:class|style|id|dir|lang|contenteditable|spellcheck|href|target|rel)$/i;
function hiddenIn(html: string): string {
  const out: string[] = [];
  for (const [, inside] of html.matchAll(/<[a-z][a-z0-9-]*((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi)) {
    for (const [, name, value] of inside.matchAll(/([^\s=/"'>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g)) if (!STYLING.test(name)) out.push(`${name}=${value ?? ''}`);
  }
  return out.join('\n');
}

const ONE = /^\s*<(p)(?:\s[^>]*)?>([\s\S]*?)<\/p>\s*$/i;
const ONE_IN_NOTE = /^\s*<(p|li|h[1-6])(?:\s[^>]*)?>([\s\S]*)<\/\1\s*>\s*$/i;
const holdsBlock = (inner: string) => [...markup(inner)].some((x) => x.block);

/** Whether all the markup of this piece of a note opens or closes a list, a table or the like: a comment, a rule or a script is something of its own. */
function frames(html: string): boolean {
  const all = [...markup(html)];
  return all.length > 0 && all.every((m) => m.block && !m.silent && m.tag !== '' && m.tag !== 'hr');
}

export function read(html: string, note = false): Block {
  const m = (note ? ONE_IN_NOTE : ONE).exec(html);
  const inner = m === null || (note ? holdsBlock(m[2]) : /<\/?p[\s>]/i.test(m[2])) ? null : utf8(m[2]);
  const tag = inner === null ? '' : m![1].toLowerCase();
  const words = wordsOf(textOf((inner ?? utf8(html)).replace(/<br\b[^>]*>/gi, ' ')));
  const bare = inner !== null && !/<(?!\/?(?:p|br|span)\b)/i.test(inner);
  if (words.length === 0 && !bare) return { html, words: [utf8(html).trim()], plain: false, tag: '', note, frame: note && frames(html), hidden: '' };
  return { html, words, plain: inner !== null, tag, note, frame: false, hidden: inner === null ? '' : hiddenIn(inner) };
}

/** Thrown where an offline change cannot be put in a suggestion. */
export class Unkeepable extends Error {}

/** A block as a card holds it. White space inside the tags of a note's paragraph is no part of it: noteBlocks leaves it out. */
export function htmlOf(b: Block): string {
  const html = utf8(b.html).trim();
  return b.note && b.plain ? html.replace(/^(<(?:"[^"]*"|'[^']*'|[^>"'])*>)\s+/, '$1').replace(/\s+(<\/[^<>]*>)$/, '$1') : html;
}
/** A paragraph's text and footnotes, to compare letter for letter. */
export const textIn = (b: Block): string => lettersAndNotes(htmlOf(b));
/** Its text alone, for a card's plain words. */
export const lettersIn = (b: Block): string => letters(htmlOf(b));
/** Whether two paragraphs with the same text differ in formatting alone, and not in an image, say, that the text does not show. */
export const onlyStyled = (a: Block, b: Block): boolean => a.plain && b.plain && a.tag === b.tag && a.hidden === b.hidden;

/** The page's paragraphs as the window counts them, and where each block's start. */
export function paragraphs(list: readonly Block[], note = false): { page: string[]; starts: number[] } {
  if (note) {
    const found = noteBlocks(utf8(list.map((block) => block.html).join('')));
    const starts: number[] = [];
    let [at, n] = [0, 0];
    for (const { html } of list) {
      while (n < found.length && found[n].start < at) n += 1;
      starts.push(n);
      at += utf8(html).length;
    }
    return { page: found.map((b) => b.text), starts };
  }
  const texts = list.map((block) => paragraphTexts(utf8(block.html)));
  const page = texts.flat();
  const whole = paragraphTexts(utf8(list.map((block) => block.html).join('')));
  if (whole.length !== page.length || whole.some((t, i) => t !== page[i])) throw new Unkeepable();
  const starts: number[] = [];
  let before = 0;
  for (const t of texts) { starts.push(before); before += t.length; }
  return { page, starts };
}

/** How many more blocks this piece of a note opens than it closes. */
export function opens(html: string): number {
  let n = 0;
  for (const { tag, closes, silent, block } of markup(html)) if (block && !silent && tag !== '' && tag !== 'hr') n += closes ? -1 : 1;
  return n;
}

/** Each line of a note with the tags it stands in, and what is still open at the end. */
function places(html: string): Set<string> {
  const stack: Open[] = [];
  const out = new Set<string>();
  const add = (line: string) => out.add(`${stack.map((o) => o.tag).join(' ')}\n${line.trim()}`);
  for (const line of blocks(html)) {
    add(line);
    for (const m of markup(line)) nest(stack, m);
  }
  add('');
  return out;
}

/** Each property's name with how often the head gives it, and the title. */
function properties(html: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const { name, sub } of propertyTags(html)) out.set(`${name}.${sub}`, (out.get(`${name}.${sub}`) ?? 0) + 1);
  for (const { tag, closes } of markup(html)) {
    if (tag === 'body') break;
    if (tag === 'title' && !closes) out.set('<title>', (out.get('<title>') ?? 0) + 1);
  }
  return out;
}

/**
 * Whether a merged note has a line in a list, a quotation or a table where neither side has it
 * in one, or gives a property or the title twice that each side gives once: lines of two sides can each be
 * right and not fit together.
 */
export function misfits(merged: string, server: string, offline: string): boolean {
  const [theirs, mine] = [server, offline].map(places);
  if ([...places(merged)].some((line) => !theirs.has(line) && !mine.has(line))) return true;
  const given = [server, offline].map(properties);
  return [...properties(merged)].some(([name, n]) => n > 1 && given.every((side) => (side.get(name) ?? 0) < 2));
}
