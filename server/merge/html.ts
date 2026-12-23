// A three-way merge of an HTML page (a chapter, a wiki or a sources page) by top-level
// block, the unit tools/git/neo-lines.js gives git's merge driver. Blocks are compared
// whole, markup included; a block repeats another when the words are the same, whatever the
// markup. The merge runs on latin1 text, so every byte of a block comes out as it went in.
//
// Where the two sides clash the server's paragraphs stand, and what the offline side did
// becomes at most one suggestion on each of them: the paragraph with the offline words merged
// in, never the offline paragraph in place of one the device has not seen.
import { paragraphTexts, textOf } from '../../src/hoard/html.ts';
import { anchorAt, anchorPoint, CONTEXT, locate, type Anchor } from '../../src/hoard/marks/anchor.ts';
import { kin, type Pair, type Worded } from './kin.ts';
import { hunks, merge3, untouched, type Hunk, type Merge3 } from './sequence.ts';
import { mergeWords } from './words.ts';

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
const wordsOf = (text: string) => text.replace(/\u200b/g, '').split(/\s+/).filter((w) => w !== '');
const sameWords = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((w, i) => w === b[i]);

interface Block {
  html: string;
  /** For a block with no words (an image, a rule), its markup is its one word. */
  words: string[];
  /** One paragraph and nothing else, with words or empty: the only block a mark can sit in. */
  plain: boolean;
  /** What the paragraph's tags hold that its words do not show, such as a footnote's text (data-note). */
  hidden: string;
  /** How many of its first words are a suggestion of the device's own that waits before the paragraph. */
  lead?: number;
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

function read(html: string): Block {
  const m = /^\s*<p(?:\s[^>]*)?>([\s\S]*?)<\/p>\s*$/i.exec(html);
  const inner = m === null || /<\/?p[\s>]/i.test(m[1]) ? null : utf8(m[1]);
  const words = wordsOf(textOf((inner ?? utf8(html)).replace(/<br\b[^>]*>/gi, ' ')));
  const bare = inner !== null && !/<(?!\/?(?:p|br|span)\b)/i.test(inner);
  if (words.length === 0 && !bare) return { html, words: [utf8(html).trim()], plain: false, hidden: '' };
  return { html, words, plain: inner !== null, hidden: inner === null ? '' : hiddenIn(inner) };
}

/** What the writer has been asked to make of paragraph `pIdx` of the server's page: `words`, by these marks. At -1 are the marks whose paragraph is gone. */
export interface Pending { pIdx: number; words: string[]; marks: string[]; lead?: number }
/** A change to one paragraph of the merged page that waits for the writer; it takes the place of the marks in `replaces`. */
export interface Suggestion { kind: 'insertion' | 'deletion' | 'substitution'; pIdx: number; anchor: Anchor; proposed?: string; replaces: string[] }
export interface MergedPage { bytes: Buffer; suggestions: Suggestion[]; /** Marks that ask for nothing any more. */ settled: string[]; /** Paragraphs the offline side moved in a clash, where the server's order stands. */ moved: Moved[] }
export interface Moved { pIdx: number; text: string }

/** Thrown where an offline change cannot be put in a mark. */
class Unkeepable extends Error {}

const worded = (blocks: readonly Block[], changes: ReadonlyArray<{ start: number; end: number }>): Worded[] => changes
  .flatMap(({ start, end }) => blocks.slice(start, end).map((b, turn) => ({ index: start + turn, words: b.words, turn: start + turn })));
/** Pairs of base blocks a side's changes took out and the ones they put in that come from them. */
function pairsOf(base: readonly Block[], side: readonly Block[], changes: readonly Hunk<Block>[]): Pair[] {
  // A block put in stands at the turn of the base block its change would have it follow.
  const items = changes.flatMap((h) => h.items.map((b, k) => ({ index: h.at + k, words: b.words, turn: h.start + k })));
  return kin(worded(base, changes), items);
}
const listed = (pairs: readonly Pair[], by: 0 | 1) => {
  const out = new Map<number, number[]>();
  for (const pair of pairs) { const list = out.get(pair[by]); if (list) list.push(pair[1 - by]); else out.set(pair[by], [pair[1 - by]]); }
  return out;
};

/** What the clashes ask of the merged page, by block: the words each block should come to, and the paragraphs to put before and after it. */
interface Asked { words: Map<number, string[]>; before: Map<number, string[]>; after: Map<number, string[]>; /** Blocks the offline side wants elsewhere. */ moved: number[] }

function ask(base: readonly Block[], server: readonly Block[], offline: readonly Block[], ofOffline: readonly Pair[], m: Merge3<Block>, toDelete: Map<string, number>): Asked {
  const asked: Asked = { words: new Map(), before: new Map(), after: new Map(), moved: [] };
  const tookOut = new Set<number>();
  for (const c of m.clashes) for (let i = c.start; i < c.end; i += 1) tookOut.add(i);

  // Each base block and what stands for it on each side: itself, or what it was made into.
  const ofServer = pairsOf(base, server, m.hunks);
  const standing = (changes: readonly Hunk<Block>[], pairs: readonly Pair[]) => {
    const out = listed(pairs, 0);
    for (const [b, x] of untouched(base.length, changes).entries()) if (x !== -1) out.set(b, [x]);
    return out;
  };
  const allOffline = hunks(base.map((b) => b.html), offline, offline.map((b) => b.html));
  const serverFor = standing(m.hunks, ofServer);
  const offlineFor = standing(allOffline, ofOffline);
  const [baseOfServer, baseOfOffline] = [listed(ofServer, 1), listed(ofOffline, 1)];

  /** The merged block an offline one's words are in, for what comes after it. */
  const standsAt = new Map<number, number>();
  const puts = new Set<number>(); // offline blocks to put in whole
  const seen = new Set<number>();
  for (const first of tookOut) {
    if (seen.has(first) || base[first].words.length === 0) continue;
    // A paragraph split or joined on either side brings the others that share its words.
    const [bs, vs, os] = [new Set([first]), new Set<number>(), new Set<number>()];
    for (const b of bs) {
      seen.add(b);
      for (const v of serverFor.get(b) ?? []) { vs.add(v); for (const other of baseOfServer.get(v) ?? []) bs.add(other); }
      for (const o of offlineFor.get(b) ?? []) { os.add(o); for (const other of baseOfOffline.get(o) ?? []) bs.add(other); }
    }
    const [was, theirs, mine] = [[...bs].map((i) => base[i]), [...vs].map((i) => server[i]), [...os].map((i) => offline[i])];
    inOrder(bs, was); inOrder(vs, theirs); inOrder(os, mine);
    const theirAt = [...vs].sort((p, q) => p - q);
    const mineAt = [...os].sort((p, q) => p - q);
    if (theirAt.length > 0) for (const o of mineAt) standsAt.set(o, m.placeOfServer[theirAt[theirAt.length - 1]]);
    group(was, theirs, mine, theirAt, mineAt);
  }

  function group(was: Block[], theirs: Block[], mine: Block[], theirAt: number[], mineAt: number[]): void {
    const [b, v, o] = [was, theirs, mine].map((side) => side.flatMap((x) => x.words));
    const [hb, hv, ho] = [was, theirs, mine].map((side) => side.map((x) => x.hidden).filter((h) => h !== '').join('\n'));
    const markup = (side: Block[]) => side.map((x) => x.html.trim()).join('');
    if (mine.length > 0 && sameWords(b, o)) {
      // Not a word changed: moved, split or joined, which a mark cannot say, or its markup changed.
      if (was.length === mine.length && markup(was) !== markup(mine) && markup(theirs) !== markup(mine)) throw new Unkeepable();
      return;
    }
    if (mine.length === 0) {
      // Taken out offline. What the server changed meanwhile the device never saw, so that stays.
      if (theirs.length === 0 || !sameWords(b, v) || hb !== hv) return;
      if (theirs.some((x) => !x.plain)) throw new Unkeepable();
      for (const at of theirAt) asked.words.set(m.placeOfServer[at], []);
      return;
    }
    if ([...was, ...theirs, ...mine].some((x) => !x.plain) || (ho !== hb && ho !== hv)) throw new Unkeepable();
    if (theirs.length === 0) {
      // Edited offline and taken out on the server: the edit outlives that.
      for (const o of mineAt) puts.add(o);
      return;
    }
    if (sameWords(v, o)) {
      if (theirs.length === mine.length && markup(theirs) !== markup(mine)) throw new Unkeepable();
      return;
    }
    const merged = mergeWords(b, theirs.flatMap((x, k) => x.words.map((word, i) => ({ word, owner: theirAt[k], lead: i < (x.lead ?? 0) }))), o);
    const [cb, cv, co, cm] = [b, v, o, merged.map((p) => p.word)].map(count);
    for (const w of new Set([...v, ...o])) if (cm(w) > Math.max(cv(w), co(w), cv(w) + co(w) - cb(w))) throw new Unkeepable();
    theirs.forEach((x, k) => {
      const words = merged.filter((p) => p.owner === theirAt[k]).map((p) => p.word);
      if (!sameWords(words, x.words)) asked.words.set(m.placeOfServer[theirAt[k]], words);
    });
  }

  // What is new offline goes in after the block it follows, unless the server put the same in there.
  const agreed = new Set<number>();
  for (const c of m.clashes) {
    const news = c.near.flatMap((h) => h.items.map((_, k) => h.at + k)).filter((v) => !baseOfServer.has(v));
    for (const [k, x] of c.items.entries()) {
      const o = c.at + k;
      if (baseOfOffline.has(o) || x.words.length === 0) continue;
      const v = news.find((i) => !agreed.has(i) && sameWords(server[i].words, x.words));
      if (v === undefined) { puts.add(o); continue; }
      if (server[v].html.trim() !== x.html.trim()) throw new Unkeepable(); // the same words, in other markup
      agreed.add(v);
      standsAt.set(o, m.placeOfServer[v]);
    }
  }
  // Taken out in one change and put in by another, a block was moved; a mark cannot say so, and the caller reports it.
  const changeOf = new Map(allOffline.flatMap((h) => h.items.map((_, k) => [h.at + k, h] as const)));
  for (const [b, o] of ofOffline) {
    const h = changeOf.get(o)!;
    const v = Math.max(-1, ...(serverFor.get(b) ?? []));
    const at = v === -1 ? -1 : m.placeOfServer[v];
    if (!tookOut.has(b) || (b >= h.start && b < h.end) || at === -1) continue;
    if (!sameWords(m.merged[at - 1]?.words ?? [], offline[o - 1]?.words ?? []) && !asked.moved.includes(at)) asked.moved.push(at);
  }
  // A block left alone offline stands where the server's version of it does.
  const alone = untouched(base.length, allOffline);
  for (const [b, o] of alone.entries()) {
    const theirs = o === -1 ? [] : serverFor.get(b) ?? [];
    if (theirs.length > 0) standsAt.set(o, m.placeOfServer[Math.max(...theirs)]);
  }
  let at = -1;
  for (const [o, x] of offline.entries()) {
    if (m.placeOfOffline[o] !== -1) at = m.placeOfOffline[o]; else at = standsAt.get(o) ?? at;
    if (!puts.has(o)) continue;
    if (!x.plain || x.hidden !== '') throw new Unkeepable();
    // Put back offline after a delete that still waits: the paragraph is there, so it is only to stay.
    const back = toDelete.get(x.words.join(' '));
    if (back !== undefined) { toDelete.delete(x.words.join(' ')); asked.words.set(back, [...x.words]); at = back; continue; }
    // An empty paragraph the offline side wrote in takes the words; else the nearest paragraph above, or the first.
    const empty = m.merged[at + 1];
    const wroteIn = empty?.plain && empty.words.length === 0 && m.place.indexOf(at + 1) !== -1 && tookOut.has(m.place.indexOf(at + 1));
    let host = wroteIn ? at + 1 : at;
    while (host >= 0 && !m.merged[host].plain) host -= 1;
    const [side, where] = host >= 0 ? [asked.after, host] : [asked.before, m.merged.findIndex((b) => b.plain)];
    if (where === -1) throw new Unkeepable();
    const there = side.get(where);
    if (there) there.push(...x.words); else side.set(where, [...x.words]);
  }
  return asked;
}

function inOrder(indexes: Set<number>, blocks: Block[]): void {
  const order = [...indexes].map((index, k) => ({ index, block: blocks[k] })).sort((p, q) => p.index - q.index);
  order.forEach(({ block }, k) => { blocks[k] = block; });
}
function count(words: readonly string[]): (w: string) => number {
  const m = new Map<string, number>();
  for (const w of words) m.set(w, (m.get(w) ?? 0) + 1);
  return (w) => m.get(w) ?? 0;
}

/** A mark's place, worked out from the paragraphs around it alone: a slice of the whole page's text would keep all of it in memory. */
function around(page: readonly string[], pIdx: number, make: (near: readonly string[], pIdx: number) => Anchor): Anchor {
  const from = Math.max(0, pIdx - CONTEXT - 1); // each paragraph is at least a line break of context
  return { ...make(page.slice(from, pIdx + CONTEXT + 2), pIdx - from), pIdx };
}

/** The change that makes paragraph `pIdx` say `words`, as the smallest mark that can: null when it says them already. */
function suggestion(page: readonly string[], pIdx: number, now: Block, words: readonly string[]): Omit<Suggestion, 'replaces'> | null {
  if (sameWords(now.words, words)) return null;
  const there = page[pIdx];
  const n = now.words.length;
  const point = (off: number) => around(page, pIdx, (near, i) => anchorPoint(near, { pIdx: i, off }));
  const whole = () => around(page, pIdx, (near, i) => anchorAt(near, { pIdx: i, off: 0, len: 0 }));
  // Accepting puts the words inside that paragraph, so a space keeps them apart from its own.
  if (sameWords(now.words, words.slice(0, n))) {
    const gap = n === 0 || /\s$/.test(there) ? '' : ' ';
    return { kind: 'insertion', pIdx, anchor: point(there.length), proposed: `${gap}${words.slice(n).join(' ')}` };
  }
  if (n < words.length && sameWords(now.words, words.slice(-n))) return { kind: 'insertion', pIdx, anchor: point(0), proposed: `${words.slice(0, -n).join(' ')} ` };
  if (words.length === 0) return { kind: 'deletion', pIdx, anchor: whole() };
  if (now.hidden !== '') throw new Unkeepable(); // taking it would take out the footnote too
  return { kind: 'substitution', pIdx, anchor: whole(), proposed: words.join(' ') };
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The page with both sides' changes. Where they clash the server's paragraphs stand and the
 * offline changes come back as suggestions; null when one of those cannot be a suggestion.
 *
 * `pending` holds what the device's own open suggestions ask for, when `base` is a page it
 * sent and not one the server had. The merge then runs on the server's page as if they were
 * taken, for `base` has those words, and what comes of them stays in the suggestions.
 */
export function mergeHtml(base: Buffer, server: Buffer, offline: Buffer, pending: readonly Pending[] = []): MergedPage | null {
  const [b, s, o] = [base, server, offline].map((page) => blocks(page.toString('latin1')).map(read));
  try {
    return mergeBlocks(b, s, o, pending);
  } catch (e) {
    if (e instanceof Unkeepable) return null;
    throw e;
  }
}

function mergeBlocks(base: Block[], server: Block[], offline: Block[], pending: readonly Pending[]): MergedPage {
  const waiting = new Map<number, Pending>();
  if (pending.length > 0) {
    const { starts } = paragraphs(server);
    const at = new Map(starts.flatMap((p, i) => (server[i].plain ? [[p, i] as const] : [])));
    for (const p of pending) { const i = at.get(p.pIdx); if (i !== undefined) waiting.set(i, p); }
  }
  const asIfTaken = server.map((block, i) => {
    const p = waiting.get(i);
    return p === undefined ? block : { ...block, words: p.words, lead: p.lead, html: Buffer.from(`<p>${escape(p.words.join(' '))}</p>`).toString('latin1') };
  });
  const key = (x: Block) => x.html;
  const ofOffline = pairsOf(base, offline, hunks(base.map(key), offline, offline.map(key)));
  const m = merge3(base, asIfTaken, offline, key, { text: (x) => x.words.join(' '), held: new Set(waiting.keys()), kin: ofOffline });
  const toDelete = new Map([...waiting].flatMap(([i, p]) => (p.words.length === 0 ? [[server[i].words.join(' '), m.placeOfServer[i]] as const] : [])));
  const asked = m.clashes.length > 0 ? ask(base, asIfTaken, offline, ofOffline, m, toDelete) : { words: new Map(), before: new Map(), after: new Map(), moved: [] };

  const merged = [...m.merged];
  const marksOn = new Map<number, string[]>();
  for (const [i, p] of waiting) { merged[m.placeOfServer[i]] = server[i]; marksOn.set(m.placeOfServer[i], p.marks); }
  const suggestions: Suggestion[] = [];
  const settled = pending.filter((p) => p.pIdx === -1).flatMap((p) => p.marks);
  const touched = [...new Set([...asked.words.keys(), ...asked.before.keys(), ...asked.after.keys()])].sort((p, q) => p - q);
  const moved: Moved[] = [];
  if (touched.length > 0 || asked.moved.length > 0) {
    const { page, starts } = paragraphs(merged);
    for (const i of asked.moved) moved.push({ pIdx: starts[i], text: page[starts[i]] ?? '' });
    for (const i of touched) {
      const words = [...(asked.before.get(i) ?? []), ...(asked.words.get(i) ?? m.merged[i].words), ...(asked.after.get(i) ?? [])];
      const made = suggestion(page, starts[i], merged[i], words);
      const old = marksOn.get(i) ?? [];
      if (made === null) settled.push(...old); else suggestions.push({ ...made, replaces: old });
    }
  }
  return { bytes: Buffer.from(merged.map(key).join(''), 'latin1'), suggestions, settled, moved };
}

/** The page's paragraphs as the window counts them, and where each block's start. */
function paragraphs(list: readonly Block[]): { page: string[]; starts: number[] } {
  const texts = list.map((block) => paragraphTexts(utf8(block.html)));
  const page = texts.flat();
  const whole = paragraphTexts(utf8(list.map((block) => block.html).join('')));
  if (whole.length !== page.length || whole.some((t, i) => t !== page[i])) throw new Unkeepable();
  const starts: number[] = [];
  let before = 0;
  for (const t of texts) { starts.push(before); before += t.length; }
  return { page, starts };
}

/** What these open suggestions ask of the page, one entry for a paragraph; the ones that have lost their place go by their words. */
export function pendingOn(page: Buffer, marks: ReadonlyArray<{ id: string; kind: string; anchor: Anchor; proposed?: string }>): Pending[] {
  const texts = paragraphTexts(page.toString('utf8'));
  const out = new Map<number, Pending>();
  for (const mark of marks) {
    const quote = wordsOf(mark.anchor.exact);
    let pIdx = locate(texts, mark.anchor)?.pIdx ?? -1;
    if (pIdx === -1 && quote.length > 0) {
      const [pair] = kin([{ index: 0, words: quote, turn: mark.anchor.pIdx }], texts.map((t, index) => ({ index, words: wordsOf(t), turn: index })));
      pIdx = pair?.[1] ?? -1;
    }
    if (pIdx === -1 && quote.length === 0 && texts.length > 0) pIdx = Math.min(mark.anchor.pIdx, texts.length - 1);
    // The paragraph it would take out is gone: left open, the mark would find the next one that says the same.
    if (pIdx === -1 && mark.kind === 'deletion') out.set(-1, { pIdx: -1, words: [], marks: [...(out.get(-1)?.marks ?? []), mark.id] });
    if (pIdx === -1) continue;
    const entry: Pending = out.get(pIdx) ?? { pIdx, words: wordsOf(texts[pIdx]), marks: [] };
    const added = wordsOf(mark.proposed ?? '');
    if (quote.length === 0 && mark.anchor.off === 0 && wordsOf(texts[pIdx]).length > 0) { entry.words = [...added, ...entry.words]; entry.lead = added.length + (entry.lead ?? 0); }
    else if (quote.length === 0) entry.words = [...entry.words, ...added];
    else entry.words = mergeWords(quote, entry.words.map((word) => ({ word, owner: 0 })), added).map((p) => p.word);
    entry.marks.push(mark.id);
    out.set(pIdx, entry);
  }
  return [...out.values()];
}
