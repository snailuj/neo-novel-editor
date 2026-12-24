// A three-way merge of an HTML page (a chapter, a wiki or a sources page) by top-level
// block, the unit tools/git/neo-lines.js gives git's merge driver. Blocks are compared
// whole, markup included; a block repeats another when the words are the same, whatever the
// markup. The merge runs on latin1 text, so every byte of a block comes out as it went in.
//
// Where the two sides clash the server's paragraphs stand, and what the offline side did
// becomes at most one suggestion on each of them: the paragraph with the offline words merged
// in, never the offline paragraph in place of one the device has not seen.
import { anchorAt, anchorPoint, CONTEXT, type Anchor } from '../../src/hoard/marks/anchor.ts';
import type { Pair } from './kin.ts';
import { blocks, listed, pairsOf, paragraphs, read, sameWords, standing, Unkeepable, type Block } from './page.ts';
import { runAt, waitsOn, type OpenMark, type Waiting, type Waits } from './pending.ts';
import { hunks, merge3, untouched, type Hunk, type Merge3 } from '../../src/hoard/sequence.ts';
import { mergeWords } from './words.ts';

/** A change to one paragraph of the merged page that waits for the writer; it takes the place of the marks in `replaces`. */
export interface Suggestion { kind: 'insertion' | 'deletion' | 'substitution'; pIdx: number; anchor: Anchor; proposed?: string; replaces: string[] }
export interface MergedPage { bytes: Buffer; suggestions: Suggestion[]; /** Marks that ask for nothing any more. */ settled: string[]; /** Marks whose words the page has. */ taken: string[]; /** Paragraphs the offline side moved in a clash, where the server's order stands. */ moved: Moved[] }
export interface Moved { pIdx: number; text: string }

/** What the clashes ask of the merged page, by block: the words each block should come to, and the paragraphs to put before and after it. */
interface Asked { words: Map<number, string[]>; before: Map<number, string[]>; after: Map<number, string[]>; /** Blocks the offline side wants elsewhere. */ moved: number[]; /** The block each offline paragraph put in whole goes on. */ wholeOn: Map<number, number> }

const nothingAsked = (): Asked => ({ words: new Map(), before: new Map(), after: new Map(), moved: [], wholeOn: new Map() });

/** `whole` are offline paragraphs that go in whole, `toDelete` the merged blocks by the words of a paragraph that waits to be taken out. */
interface Known { allOffline: readonly Hunk<Block>[]; ofOffline: readonly Pair[]; toDelete: Map<string, number>; whole: readonly number[]; agreed: Waits['agreed'] }

function ask(base: readonly Block[], server: readonly Block[], offline: readonly Block[], m: Merge3<Block>, { allOffline, ofOffline, toDelete, whole, agreed: accepted }: Known): Asked {
  const asked = nothingAsked();
  const tookOut = new Set<number>();
  for (const c of m.clashes) for (let i = c.start; i < c.end; i += 1) tookOut.add(i);

  // Each base block and what stands for it on each side: itself, or what it was made into.
  const ofServer = pairsOf(base, server, m.hunks);
  const serverFor = standing(base.length, m.hunks, ofServer);
  const offlineFor = standing(base.length, allOffline, ofOffline);
  const [baseOfServer, baseOfOffline] = [listed(ofServer, 1), listed(ofOffline, 1)];

  /** The merged block an offline one's words are in, for what comes after it. */
  const standsAt = new Map<number, number>();
  const puts = new Set<number>(whole); // offline blocks to put in whole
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
    if (theirAt.length > 0) for (const o of mineAt) { puts.delete(o); standsAt.set(o, m.placeOfServer[theirAt[theirAt.length - 1]]); }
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
    if (back !== undefined) { toDelete.delete(x.words.join(' ')); asked.words.set(back, [...x.words]); asked.wholeOn.set(o, back); at = back; continue; }
    // An empty paragraph the offline side wrote in takes the words; else the nearest paragraph above, or the first.
    const empty = m.merged[at + 1];
    const wroteIn = empty?.plain && empty.words.length === 0 && m.place.indexOf(at + 1) !== -1 && tookOut.has(m.place.indexOf(at + 1));
    let host = wroteIn ? at + 1 : at;
    while (host >= 0 && !m.merged[host].plain) host -= 1;
    const [side, where] = host >= 0 ? [asked.after, host] : [asked.before, m.merged.findIndex((b) => b.plain)];
    if (where === -1) throw new Unkeepable();
    asked.wholeOn.set(o, where);
    const words = [...x.words];
    for (const a of accepted) {
      const k = baseOfOffline.get(o)?.includes(a.block) ? runAt(words, a.words) : -1;
      if (k !== -1) words.splice(k, a.words.length);
    }
    const there = side.get(where);
    if (there) there.push(...words); else side.set(where, words);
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
export function suggestion(page: readonly string[], pIdx: number, now: Block, words: readonly string[]): Omit<Suggestion, 'replaces'> | null {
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

/** The server's paragraph, with the accepted words in it that this save brings. */
function withBrought(block: Block, { given }: Waiting): Block {
  if (given?.brought === undefined) return block;
  const { text } = given;
  const [was] = paragraphs([block]).page;
  const put = (more: string) => Buffer.from(escape(more)).toString('latin1');
  if (was !== '' && text.startsWith(was)) return read(block.html.replace(/<\/p>\s*$/, (end) => put(text.slice(was.length)) + end));
  if (was !== '' && text.endsWith(was)) return read(block.html.replace(/^\s*<p[^>]*>/, (start) => start + put(text.slice(0, text.length - was.length))));
  return read(`<p>${put(text)}</p>`);
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The page with both sides' changes. Where they clash the server's paragraphs stand and the
 * offline changes come back as suggestions; null when one of those cannot be a suggestion.
 *
 * `marks` are the device's own open suggestions, when `base` is a page it sent and not one the
 * server had. The merge then runs on the server's page as if they were accepted, for `base`
 * has those words, and what comes of them stays in the suggestions.
 */
export function mergeHtml(base: Buffer, server: Buffer, offline: Buffer, marks: readonly OpenMark[] = []): MergedPage | null {
  const [b, s, o] = [base, server, offline].map((page) => blocks(page.toString('latin1')).map(read));
  try {
    return mergeBlocks(b, s, o, waitsOn(b, s, o, marks));
  } catch (e) {
    if (e instanceof Unkeepable) return null;
    throw e;
  }
}

function mergeBlocks(base: Block[], server: Block[], offline: Block[], { on: waiting, taken, gone, stranded, agreed }: Waits): MergedPage {
  const asIfTaken = server.map((block, i) => {
    const p = waiting.get(i);
    return p === undefined ? block : { ...block, words: p.words, lead: p.lead, html: Buffer.from(`<p>${escape(p.words.join(' '))}</p>`).toString('latin1') };
  });
  const key = (x: Block) => x.html;
  const allOffline = hunks(base.map(key), offline, offline.map(key));
  const ofOffline = pairsOf(base, offline, allOffline);
  const m = merge3(base, asIfTaken, offline, key, { text: (x) => x.words.join(' '), held: new Set(waiting.keys()), kin: ofOffline });
  const settled = [...gone];
  const again = stranded.length > 0 ? rewritten(base, asIfTaken, offline, allOffline, ofOffline, m, stranded) : new Map<string, number[]>();
  for (const [id, whole] of again) if (whole.length === 0) settled.push(id);
  const toDelete = new Map([...waiting].flatMap(([i, p]) => (p.words.length === 0 ? [[server[i].words.join(' '), m.placeOfServer[i]] as const] : [])));
  const asked = m.clashes.length > 0 ? ask(base, asIfTaken, offline, m, { allOffline, ofOffline, toDelete, whole: [...again.values()].flat(), agreed }) : nothingAsked();

  const merged = [...m.merged];
  const marksOn = new Map<number, string[]>();
  for (const [i, p] of waiting) { merged[m.placeOfServer[i]] = withBrought(server[i], p); marksOn.set(m.placeOfServer[i], p.marks); }
  for (const [id, whole] of again) {
    // Short of one of its paragraphs the suggestion does not hold all of the mark, which then stays.
    const at = whole.every((o) => asked.wholeOn.has(o)) ? asked.wholeOn.get(whole[0]) : undefined;
    if (at !== undefined) marksOn.set(at, [...(marksOn.get(at) ?? []), id]);
  }
  const suggestions: Suggestion[] = [];
  const touched = new Set([...asked.words.keys(), ...asked.before.keys(), ...asked.after.keys()].sort((p, q) => p - q));
  const moved: Moved[] = [];
  const wanted = (i: number) => [...(asked.before.get(i) ?? []), ...(asked.words.get(i) ?? m.merged[i].words), ...(asked.after.get(i) ?? [])];
  for (const [i, p] of waiting) { // the accepted words, and what the writer typed after them
    const [k, version] = [m.placeOfServer[i], p.given?.brought?.version];
    if (version === undefined || p.marks.length > 0 || !sameWords(wanted(k), version.words)) continue;
    merged[k] = version;
    touched.delete(k);
  }
  if (touched.size > 0 || asked.moved.length > 0) {
    const { page, starts } = paragraphs(merged);
    const given = new Map([...waiting].flatMap(([i, p]) => (p.given === undefined || merged[m.placeOfServer[i]] === p.given.brought?.version ? [] : [[m.placeOfServer[i], p.given] as const])));
    for (const [i, { text }] of given) page[starts[i]] = text;
    for (const i of asked.moved) moved.push({ pIdx: starts[i], text: page[starts[i]] ?? '' });
    for (const i of touched) {
      const words = wanted(i);
      const made = suggestion(page, starts[i], given.has(i) ? { ...merged[i], words: given.get(i)!.words } : merged[i], words);
      const old = marksOn.get(i) ?? [];
      if (made === null) settled.push(...old); else suggestions.push({ ...made, replaces: old });
    }
  }
  return { bytes: Buffer.from(merged.map(key).join(''), 'latin1'), suggestions, settled, taken, moved };
}

/**
 * For each mark whose paragraph the server took out, the offline paragraphs that now stand for
 * all of it: they go in whole, in its place. None when the device took them out too. A mark
 * whose words the device left as they were is not listed: it stays as it is.
 */
function rewritten(base: readonly Block[], server: readonly Block[], offline: readonly Block[], allOffline: readonly Hunk<Block>[], ofOffline: readonly Pair[], m: Merge3<Block>, stranded: Waits['stranded']): Map<string, number[]> {
  const serverFor = standing(base.length, m.hunks, pairsOf(base, server, m.hunks));
  const offlineFor = standing(base.length, allOffline, ofOffline);
  const left = untouched(base.length, allOffline);
  const out = new Map<string, number[]>();
  for (const { id, holders } of stranded) {
    if (holders.every((b) => left[b] !== -1)) continue;
    const there = (list: readonly number[]) => [...new Set(list.flatMap((b) => offlineFor.get(b) ?? []))].filter((o) => offline[o].words.length > 0).sort((p, q) => p - q);
    const whole = there(holders.filter((b) => !serverFor.has(b)));
    if (whole.length > 0 || there(holders).length === 0) out.set(id, whole);
  }
  return out;
}
