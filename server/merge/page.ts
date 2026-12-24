// A page as its merge sees it: the top-level blocks, the unit tools/git/neo-lines.js gives
// git's merge driver, each with its words. The text is latin1, so every byte of a block comes
// out as it went in.
import { letters, lettersAndNotes, paragraphTexts, textOf } from '../../src/hoard/html.ts';

const TAG = /<(\/?)([a-z][a-z0-9-]*)\b[^>]*>/gi;
const LINED = /^(?:p|div|h[1-6]|blockquote)$/i;
const EMPTY = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
const GAP = /[\t\n\f\r ]*/y;
const BLOCK = /<(?:p|div|h[1-6]|blockquote)\b/iy;

/**
 * The page cut after each top-level block that another block or the end follows, with the
 * whitespace after a block kept on it, so the parts join back to the page exactly. Mirrors
 * eachLineEnd in tools/git/neo-lines.js.
 */
export function blocks(html: string): string[] {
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
  /** One paragraph and nothing else, with words or empty: the only block a mark can sit in. */
  plain: boolean;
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

export function read(html: string): Block {
  const m = /^\s*<p(?:\s[^>]*)?>([\s\S]*?)<\/p>\s*$/i.exec(html);
  const inner = m === null || /<\/?p[\s>]/i.test(m[1]) ? null : utf8(m[1]);
  const words = wordsOf(textOf((inner ?? utf8(html)).replace(/<br\b[^>]*>/gi, ' ')));
  const bare = inner !== null && !/<(?!\/?(?:p|br|span)\b)/i.test(inner);
  if (words.length === 0 && !bare) return { html, words: [utf8(html).trim()], plain: false, hidden: '' };
  return { html, words, plain: inner !== null, hidden: inner === null ? '' : hiddenIn(inner) };
}

/** Thrown where an offline change cannot be put in a suggestion. */
export class Unkeepable extends Error {}

/** A paragraph's text and footnotes, to compare letter for letter. */
export const textIn = (b: Block): string => lettersAndNotes(utf8(b.html).trim());
/** Its text alone, for a card's plain words. */
export const lettersIn = (b: Block): string => letters(utf8(b.html).trim());
/** Whether two paragraphs with the same text differ in formatting alone, and not in an image, say, that the text does not show. */
export const onlyStyled = (a: Block, b: Block): boolean => a.plain && b.plain && a.hidden === b.hidden;

/** The page's paragraphs as the window counts them, and where each block's start. */
export function paragraphs(list: readonly Block[]): { page: string[]; starts: number[] } {
  const texts = list.map((block) => paragraphTexts(utf8(block.html)));
  const page = texts.flat();
  const whole = paragraphTexts(utf8(list.map((block) => block.html).join('')));
  if (whole.length !== page.length || whole.some((t, i) => t !== page[i])) throw new Unkeepable();
  const starts: number[] = [];
  let before = 0;
  for (const t of texts) { starts.push(before); before += t.length; }
  return { page, starts };
}
