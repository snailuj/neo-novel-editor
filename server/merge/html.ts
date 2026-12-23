// A three-way merge of an HTML page (a chapter, a wiki or a sources page) by top-level
// block, the unit tools/git/neo-lines.js gives git's merge driver. Blocks are compared
// whole, markup included; a block repeats another when the words are the same, whatever the
// markup. The merge runs on latin1 text, so every byte of a block comes out as it went in.
import { paragraphTexts, textOf } from '../../src/hoard/html.ts';
import { anchorAt, anchorPoint, type Anchor } from '../../src/hoard/marks/anchor.ts';
import { merge3, type Clash, type Merge3 } from './sequence.ts';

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

const utf8 = (latin1: string) => Buffer.from(latin1, 'latin1').toString('utf8');

/** A block's words, spaces folded; for one with no words (an image, an empty line), its markup. */
function words(block: string): string {
  const html = utf8(block);
  return textOf(html).replace(/\s+/g, ' ').trim() || html.trim();
}

/** A change to one paragraph of the merged page that waits for the writer. */
export interface Suggestion { kind: 'insertion' | 'deletion' | 'substitution'; pIdx: number; anchor: Anchor; proposed?: string }

/** The inner HTML of a block that is one paragraph and nothing else; null for any other block, where no mark can sit. */
function paragraph(block: string): string | null {
  const m = /^\s*<p(?:\s[^>]*)?>([\s\S]*?)<\/p>\s*$/i.exec(block);
  return m === null || /<\/?p[\s>]/i.test(m[1]) ? null : utf8(m[1]);
}
/** A paragraph's words as a mark proposes them: on one line, as the editor puts them in. */
const oneLine = (inner: string) => textOf(inner.replace(/<br\b[^>]*>/gi, '\n')).replace(/\s*[\r\n]\s*/g, ' ').trim();
/** A paragraph that holds nothing at all, not even an image: there is nothing in it to keep. */
const isBlank = (block: string) => oneLine(paragraph(block) ?? 'x') === '' && !/<(?!\/?(?:p|br|span)\b)/i.test(block);

/** Thrown where an offline change cannot be put in a mark. */
class Unkeepable extends Error {}

/**
 * The offline changes that clash, as suggestions on the merged page. Every paragraph the
 * offline side wrote there is proposed, unless the server wrote the same one at that place,
 * and every one it took out that still stands is proposed for deletion. A paragraph moved in
 * a clash is both. A mark sits in a paragraph and carries words only, so a change to a heading
 * or a list, or to markup alone, throws.
 */
function suggest(base: string[], server: string[], offline: string[], { merged, place, placeOfServer, clashes }: Merge3<string>): Suggestion[] {
  // Where each block's paragraphs start in the page, counted as the window counts them.
  const texts = merged.map((block) => paragraphTexts(utf8(block)));
  const page = texts.flat();
  const whole = paragraphTexts(utf8(merged.join('')));
  if (whole.length !== page.length || whole.some((t, i) => t !== page[i])) throw new Unkeepable();
  const starts: number[] = [];
  let before = 0;
  for (const t of texts) { starts.push(before); before += t.length; }

  const baseWords = base.map(words);
  const mergedWords = merged.map(words);
  const once = (list: string[], text: string) => list.indexOf(text) !== -1 && list.indexOf(text) === list.lastIndexOf(text);
  const out: Suggestion[] = [];
  const taken = new Set<number>();

  /**
   * The merged block that stands for base block `i`: itself, wherever the server moved it to, or
   * what the server made of it. That is the block of the server's change that shares the most
   * words with it, or the one at its own turn where the change kept the number of blocks.
   */
  const standsFor = (i: number, clash: Clash<string>): number => {
    if (place[i] !== -1) return place[i];
    if (once(baseWords, baseWords[i]) && once(mergedWords, baseWords[i])) return mergedWords.indexOf(baseWords[i]);
    const hunk = clash.near.find((h) => h.start <= i && i < h.end);
    if (hunk === undefined) return -1;
    const was = new Set(baseWords[i].split(' '));
    const shared = hunk.items.map((block) => new Set(words(block).split(' ').filter((w) => was.has(w))).size);
    const most = Math.max(0, ...shared);
    const turn = hunk.items.length === hunk.end - hunk.start ? i - hunk.start : -1;
    const k = most > 0 && shared[turn] !== most ? shared.indexOf(most) : turn;
    return k === -1 ? -1 : placeOfServer[hunk.at + k];
  };
  /** Proposes a new paragraph at the end of the nearest paragraph at or before merged block `at`, or at the top of the page. */
  const insertAfter = (at: number, text: string) => {
    if (page.length === 0) throw new Unkeepable();
    let pIdx = -1;
    for (let i = at; i >= 0 && pIdx === -1; i -= 1) if (texts[i].length > 0) pIdx = starts[i] + texts[i].length - 1;
    const point = pIdx === -1 ? { pIdx: 0, off: 0 } : { pIdx, off: page[pIdx].length };
    // Accepting puts the words inside that paragraph, so a space keeps them apart from its own.
    const there = page[point.pIdx];
    const before = point.off > 0 && !/\s$/.test(there) ? ' ' : '';
    const after = point.off === 0 && there !== '' ? ' ' : '';
    out.push({ kind: 'insertion', pIdx: point.pIdx, anchor: anchorPoint(page, point), proposed: `${before}${text}${after}` });
  };

  // A paragraph both sides wrote at one place is in already: `agreed` holds where. One that
  // is new on one side and was only moved there by the other is not the same change, and no more
  // new copies agree than the server made.
  const count = (list: string[]) => { const m = new Map<string, number>(); for (const x of list) m.set(words(x), (m.get(words(x)) ?? 0) + 1); return m; };
  const [inBase, inServer, inOffline] = [base, server, offline].map(count);
  const added = (side: Map<string, number>, text: string) => Math.max(0, (side.get(text) ?? 0) - (inBase.get(text) ?? 0));
  const newAgreed = new Map<string, number>();
  const agreed = new Set<number>();
  const isIn = clashes.map((clash) => {
    const servers = clash.near.flatMap((h) => h.items.map((block, k) => ({ block, at: placeOfServer[h.at + k] })));
    return clash.items.map((block) => {
      const text = words(block);
      const same = servers.find((x) => !agreed.has(x.at) && words(x.block) === text);
      const news = added(inServer, text);
      if (same === undefined || (news > 0) !== (added(inOffline, text) > 0)) return false;
      if (news > 0) {
        const n = (newAgreed.get(text) ?? 0) + 1;
        if (n > news) return false;
        newAgreed.set(text, n);
      }
      if (same.block.trim() !== block.trim()) throw new Unkeepable(); // the same words, in other markup
      agreed.add(same.at);
      return true;
    });
  });

  for (const [n, clash] of clashes.entries()) {
    let at = -1; // the merged block the last change sat on, for what is inserted after it
    for (let i = clash.start - 1; i >= 0 && at === -1; i -= 1) at = place[i];
    const size = Math.max(clash.end - clash.start, clash.items.length);
    for (let k = 0; k < size; k += 1) {
      const i = clash.start + k < clash.end ? clash.start + k : -1;
      const block = k < clash.items.length && !isIn[n][k] ? clash.items[k] : null;
      const text = oneLine(block === null ? '' : paragraph(block) ?? '');
      if (block !== null && text === '' && !isBlank(block)) throw new Unkeepable();
      if (i !== -1 && block !== null && words(block) === baseWords[i]) {
        if (block.trim() !== base[i].trim()) throw new Unkeepable(); // markup alone
        continue;
      }
      const target = i === -1 ? -1 : standsFor(i, clash);
      if (target === -1 || agreed.has(target) || taken.has(target)) {
        if (target !== -1) at = target;
        if (text !== '') insertAfter(at, text);
        continue;
      }
      taken.add(target);
      at = target;
      if (paragraph(merged[target]) === null) throw new Unkeepable();
      const pIdx = starts[target];
      const there = page[pIdx];
      if (text === '') { if (there !== '') out.push({ kind: 'deletion', pIdx, anchor: anchorAt(page, { pIdx, off: 0, len: 0 }) }); }
      else if (there === '') out.push({ kind: 'insertion', pIdx, anchor: anchorPoint(page, { pIdx, off: 0 }), proposed: text });
      else out.push({ kind: 'substitution', pIdx, anchor: anchorAt(page, { pIdx, off: 0, len: 0 }), proposed: text });
    }
  }
  return out;
}

/**
 * The page with both sides' changes. Where they clash the server's paragraphs stand and the
 * offline changes come back as suggestions; null when one of those cannot be a suggestion.
 */
export function mergeHtml(base: Buffer, server: Buffer, offline: Buffer): { bytes: Buffer; suggestions: Suggestion[] } | null {
  const [b, s, o] = [base, server, offline].map((page) => blocks(page.toString('latin1')));
  const merge = merge3(b, s, o, (block) => block, words);
  try {
    return { bytes: Buffer.from(merge.merged.join(''), 'latin1'), suggestions: suggest(b, s, o, merge) };
  } catch (e) {
    if (e instanceof Unkeepable) return null;
    throw e;
  }
}
