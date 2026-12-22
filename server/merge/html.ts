// A three-way merge of an HTML page (a chapter, a wiki or a sources page) by top-level
// block, the unit tools/git/neo-lines.js gives git's merge driver. Blocks are compared
// whole, markup included; a block repeats another when the words are the same, whatever the
// markup. The merge runs on latin1 text, so every byte of a block comes out as it went in.
import { textOf } from '../../src/hoard/html.ts';
import { mergeLists } from './sequence.ts';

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

/** A block's words, spaces folded; for one with no words (an image, an empty line), its markup. */
function words(block: string): string {
  const html = Buffer.from(block, 'latin1').toString('utf8');
  return textOf(html).replace(/\s+/g, ' ').trim() || html.trim();
}

/** The page with both sides' changes, or null when they cannot be merged safely (see mergeLists). */
export function mergeHtml(base: Buffer, server: Buffer, offline: Buffer): Buffer | null {
  const [b, s, o] = [base, server, offline].map((page) => blocks(page.toString('latin1')));
  const merged = mergeLists(b, s, o, (block) => block, words);
  return merged === null ? null : Buffer.from(merged.join(''), 'latin1');
}
