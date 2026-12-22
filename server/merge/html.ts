// A three-way merge of an HTML page (a chapter, a wiki or a sources page) by top-level
// block, the unit tools/git/neo-lines.js gives git's merge driver. Blocks are compared
// whole, so a block id on a wiki paragraph is part of the block, not a key. Where both
// sides changed the same blocks, the server's blocks stay and each offline paragraph that
// differs becomes a suggestion anchored against the merged page. An offline change outside
// paragraphs, or to markup alone, has no place in a mark, so it counts as unanchored.
//
// The merge runs on latin1 text, so every byte of a block either side left alone comes
// out as it went in; only the words a suggestion quotes are read as UTF-8.
import { paragraphTexts, textOf } from '../../src/hoard/html.ts';
import { anchorAt, anchorPoint, type Anchor } from '../../src/hoard/marks/anchor.ts';
import { edits, merge3 } from './sequence.ts';

export interface Suggestion {
  kind: 'insertion' | 'deletion' | 'substitution';
  /** The paragraph of the merged page the suggestion sits on. */
  pIdx: number;
  anchor: Anchor;
  proposed?: string;
}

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
const textsOf = (parts: readonly string[]) => paragraphTexts(utf8(parts.join('')));
const P = /<p(?:\s[^>]*)?>[\s\S]*?<\/p>/gi;
/** What of these blocks no paragraph holds (headings, list items, loose text), markup included, spaces folded. */
const outsideParagraphs = (parts: readonly string[]) => utf8(parts.join('')).replace(P, ' ').replace(/\s+/g, ' ').trim();
/** Each paragraph of these blocks, whole: tag, attributes and markup. */
const paragraphsOf = (parts: readonly string[]) => utf8(parts.join('')).match(P) ?? [];

type Found = { kind: 'deletion' | 'substitution'; pIdx: number; proposed?: string } | { kind: 'insertion'; pIdx: number; off: number; proposed: string };

const words = (html: string) => textOf(html.replace(/^<p(?:\s[^>]*)?>|<\/p>$/gi, ''));

/** For each item of `a`, the index of its counterpart in `b` (equal, or paired in a changed run), or -1 where `b` dropped it. */
function counterparts(a: readonly string[], b: readonly string[]): number[] {
  const out = new Array<number>(a.length).fill(-1);
  let ai = 0;
  let bi = 0;
  for (const e of [...edits(a, b), { aStart: a.length, aEnd: a.length, bStart: b.length, bEnd: b.length }]) {
    while (ai < e.aStart) out[ai++] = bi++;
    const pairs = Math.min(e.aEnd - e.aStart, e.bEnd - e.bStart);
    for (let k = 0; k < pairs; k += 1) out[e.aStart + k] = e.bStart + k;
    ai = e.aEnd;
    bi = e.bEnd;
  }
  return out;
}

/**
 * Suggestions for one clash whose server paragraphs start at `first` in the merged page.
 * Offline paragraphs are compared with the base by position, so only what the offline side
 * changed is proposed: a moved, copied, added or dropped paragraph is a change even when its
 * words match a base paragraph elsewhere. A change of markup alone cannot be carried by a
 * suggestion, which holds words only.
 */
function suggest(paragraphs: string[], first: number, baseHtml: string[], serverHtml: string[], offlineHtml: string[]): { found: Found[]; unanchored: number } {
  const found: Found[] = [];
  let unanchored = 0;
  const base = baseHtml.map(words);
  const server = serverHtml.map(words);
  const offline = offlineHtml.map(words);
  const toServer = counterparts(baseHtml, serverHtml);
  /** Proposes an offline paragraph that follows base paragraph `i` (-1: none) at the end of the nearest one the server kept. */
  const insertAfter = (i: number, proposed: string) => {
    for (let k = i; k >= 0; k -= 1) {
      if (toServer[k] < 0) continue;
      const pIdx = first + toServer[k];
      found.push({ kind: 'insertion', pIdx, off: paragraphs[pIdx].length, proposed });
      return;
    }
    if (first > 0) found.push({ kind: 'insertion', pIdx: first - 1, off: paragraphs[first - 1].length, proposed });
    else if (paragraphs.length > 0) found.push({ kind: 'insertion', pIdx: 0, off: 0, proposed });
    else unanchored += 1;
  };
  for (const e of edits(baseHtml, offlineHtml)) {
    const pairs = Math.min(e.aEnd - e.aStart, e.bEnd - e.bStart);
    for (let k = 0; k < pairs; k += 1) {
      const i = e.aStart + k;
      const j = e.bStart + k;
      if (offlineHtml[j] === baseHtml[i]) continue;
      const proposed = offline[j];
      // Same words, other markup: a suggestion carries words only, so this cannot be kept as one.
      if (proposed === base[i]) { unanchored += 1; continue; }
      const t = toServer[i];
      // The server dropped the paragraph the offline side rewrote: offer the words where it stood.
      if (t < 0) { if (proposed !== '') insertAfter(i - 1, proposed); continue; }
      // Both sides wrote these words; only a markup difference is left, which no suggestion carries.
      if (proposed === server[t]) { if (offlineHtml[j] !== serverHtml[t]) unanchored += 1; continue; }
      const pIdx = first + t;
      if (paragraphs[pIdx] === '') found.push({ kind: 'insertion', pIdx, off: 0, proposed });
      else if (proposed === '') found.push({ kind: 'deletion', pIdx });
      else found.push({ kind: 'substitution', pIdx, proposed });
    }
    // Base paragraphs the offline side dropped: a deletion of what stands for each on the server.
    for (let i = e.aStart + pairs; i < e.aEnd; i += 1) {
      const t = toServer[i];
      if (t >= 0 && server[t] !== '') found.push({ kind: 'deletion', pIdx: first + t });
    }
    for (let j = e.bStart + pairs; j < e.bEnd; j += 1) {
      if (offline[j] !== '') insertAfter(e.aStart + pairs - 1, offline[j]);
    }
  }
  return { found, unanchored };
}

export function mergeHtml(base: Buffer, server: Buffer, offline: Buffer): { bytes: Buffer; suggestions: Suggestion[]; unanchored: number } {
  const pieces = merge3(blocks(base.toString('latin1')), blocks(server.toString('latin1')), blocks(offline.toString('latin1')), (b) => b);
  const merged = pieces.flatMap((p) => (p.kind === 'ok' ? p.items : p.server));
  const paragraphs = textsOf(merged);
  const suggestions: Suggestion[] = [];
  let unanchored = 0;
  let paragraphsBefore = 0;
  for (const p of pieces) {
    const kept = p.kind === 'ok' ? p.items : p.server;
    if (p.kind === 'clash') {
      const r = suggest(paragraphs, paragraphsBefore, paragraphsOf(p.base), paragraphsOf(p.server), paragraphsOf(p.offline));
      unanchored += r.unanchored;
      // A mark anchors only inside a paragraph and carries words only, so an offline change
      // anywhere else, or to markup alone, cannot be kept as a suggestion; counting it keeps the
      // write from being taken as merged.
      const outside = outsideParagraphs(p.offline);
      if (outside !== outsideParagraphs(p.base) && outside !== outsideParagraphs(p.server)) unanchored += 1;
      for (const f of r.found) {
        if (f.kind === 'insertion') {
          suggestions.push({ kind: f.kind, pIdx: f.pIdx, anchor: anchorPoint(paragraphs, f), proposed: f.proposed });
        } else {
          suggestions.push({ ...f, anchor: anchorAt(paragraphs, { pIdx: f.pIdx, off: 0, len: 0 }) });
        }
      }
    }
    paragraphsBefore += textsOf(kept).length;
  }
  return { bytes: Buffer.from(merged.join(''), 'latin1'), suggestions, unanchored };
}
