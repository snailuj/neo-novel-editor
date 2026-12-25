// A three-way merge of an HTML page (a chapter, or a page of the library's trees) by its blocks
// (page.ts). The merge runs on latin1 text, so every byte of a block comes out as it went in.
//
// A paragraph only one side changed is as that side has it. Where both sides changed the same
// one the server's stands, and the device's whole paragraph goes on a card: a suggestion
// that would put it in place of the one on the page. Nothing is merged inside a paragraph, and
// two paragraphs are the same only when they are the same letter for letter, footnotes too. So
// the page and the cards hold every word of the device, each once. Where both sides have the
// same words in other formatting there is nothing to ask: the server's stands, and the report
// has the device's.
//
// In an ordinary HTML note a list item and a heading are paragraphs too. Lines that only open or
// close a list or a table go where their side has them, and a page they no longer fit is refused.
import { anchorAt, anchorPoint, CONTEXT, type Anchor } from '../../src/hoard/marks/anchor.ts';
import type { Mark, MarkSwap } from '../../src/generated/hoard-marks-v1.js';
import { cellsOf, drop, isEmpty, joinCells, keyOf, sideOf, type Cells } from './cells.ts';
import { blocks, htmlOf, isNote, lettersIn, misfits, onlyStyled, opens, paragraphs, read, textIn, Unkeepable, type Block } from './page.ts';

/** A card for the merged page, about its paragraph `pIdx`; it takes the place of the marks in `replaces`. */
export interface Suggestion { kind: 'insertion' | 'deletion' | 'substitution'; pIdx: number; anchor: Anchor; proposed?: string; swap: MarkSwap; replaces: string[] }
export interface MergedPage { bytes: Buffer; suggestions: Suggestion[]; /** Marks that ask for nothing any more. */ settled: string[]; /** Paragraphs the offline side moved and the server changed, which stay where the server has them. */ moved: Moved[]; /** Paragraphs both sides have in other formatting, which stay in the server's. */ restyled: Restyled[] }
export interface Moved { pIdx: number; text: string }
export interface Restyled { pIdx: number; offline: string }

/** A card of the device's own that waits. */
export type OpenCard = Pick<Mark, 'id' | 'anchor' | 'swap'>;
/** A card that waits, on the paragraphs of `base` that hold its words. */
interface Held { id: string; lo: number; hi: number }

/** A card to make: it swaps the merged blocks from `at` on, `page` of them, for `card`. */
interface Card { at: number; page: number; card: Block[]; replaces: string[] }

/**
 * The page with both sides' changes, and a card for each clash; null when one of them cannot
 * be a card.
 *
 * `cards` are the device's own that still wait, when `base` is a page it sent and not one the
 * server had. `base` has their words where the server's page does not, so what the device
 * does to those paragraphs next goes on the same card.
 */
export function mergeHtml(base: Buffer, server: Buffer, offline: Buffer, cards: readonly OpenCard[] = []): MergedPage | null {
  const pages = [base, server, offline].map((page) => page.toString('latin1'));
  const note = isNote(pages[0]);
  if (pages.some((page) => isNote(page) !== note)) return null;
  const [b, s, o] = pages.map((page) => blocks(page).map((html) => read(html, note)));
  try {
    const merged = mergeBlocks(b, s, o, cards, note);
    return note && misfits(merged.bytes.toString('latin1'), pages[1], pages[2]) ? null : merged;
  } catch (e) {
    if (e instanceof Unkeepable) return null;
    throw e;
  }
}

const fromHtml = (html: string) => read(Buffer.from(html).toString('latin1'));

/**
 * Where `base` has each card's paragraphs, letter for letter. Of several places the server does
 * not have them in, the one where it has what the card would replace, and then the nearest.
 */
function holding(base: readonly Block[], server: readonly Block[], ofServer: Cells, cards: readonly OpenCard[]): Held[] {
  const texts = base.map(textIn);
  const out: Held[] = [];
  for (const { id, anchor, swap } of cards) {
    const words = (swap?.card ?? []).map((html) => textIn(fromHtml(html)));
    if (words.length === 0) continue;
    const was = swap!.page.map((html) => textIn(fromHtml(html)));
    let best: { lo: number; score: number } | null = null;
    for (let lo = 0; lo + words.length <= base.length; lo += 1) {
      const hi = lo + words.length - 1;
      if (words.some((w, k) => texts[lo + k] !== w) || words.every((_, k) => ofServer.same[lo + k] !== -1)) continue;
      if (out.some((h) => h.lo <= hi && h.hi >= lo)) continue;
      const now = sideOf(ofServer, lo, hi).map((v) => textIn(server[v]));
      const score = Math.abs(lo - anchor.pIdx) + (sameList(now, was) ? 0 : base.length + server.length);
      if (best === null || score < best.score) best = { lo, score };
    }
    if (best !== null) out.push({ id, lo: best.lo, hi: best.lo + words.length - 1 });
  }
  return out;
}

function mergeBlocks(base: readonly Block[], server: readonly Block[], offline: readonly Block[], cards: readonly OpenCard[], note: boolean): MergedPage {
  const [ofServer, ofOffline] = [cellsOf(base, server), cellsOf(base, offline)];
  const held = holding(base, server, ofServer, cards);
  for (const { lo, hi } of held) joinCells(ofServer, lo, hi);

  // Only moved on the server: what the device made of it, or that it took it out, goes where it is now.
  const madeOf = new Map<number, readonly Block[]>(); // by server block
  for (const [i, cell] of ofServer.of.entries()) {
    const mine = ofOffline.of[i];
    if (cell?.movedTo === undefined || keyOf(server[cell.movedTo]) !== keyOf(base[i]) || mine === null || mine.lo !== mine.hi || mine.movedTo !== undefined) continue;
    madeOf.set(cell.movedTo, mine.side.map((o) => offline[o]));
    ofOffline.of[i] = null; // nothing of it is left to do here
  }
  const theirsAt = (list: readonly number[]) => list.flatMap((v) => madeOf.get(v) ?? [server[v]]);

  const changed = (cells: Cells, side: readonly Block[], lo: number, hi: number) => {
    for (let i = lo; i <= hi; i += 1) if (cells.of[i] !== null || (i > lo && cells.inserts.get(i)?.items.some((k) => !isEmpty(side[k])))) return true;
    return false;
  };
  const ranges: Array<{ lo: number; hi: number }> = [];
  for (let lo = 0; lo < base.length; lo += 1) {
    let hi = lo;
    for (let i = lo; i <= hi; i += 1) hi = Math.max(hi, ofServer.of[i]?.hi ?? i, ofOffline.of[i]?.hi ?? i);
    ranges.push({ lo, hi });
    lo = hi;
  }

  // The device's paragraphs that stand in the page in the server's formatting, by the server's block.
  const restyled = new Map<Block, Block>();
  const inFormatOf = (stands: Block | undefined, mine: Block, was: Block | undefined = stands) => {
    if (was !== undefined && keyOf(was) === keyOf(mine)) return;
    if (stands === undefined || was === undefined || !onlyStyled(was, mine)) throw new Unkeepable(); // a card could not show what differs
    restyled.set(stands, mine);
  };

  // Moved offline, and changed or moved on the server too: it stays where the server has it.
  const unmoved = new Set<number>(); // base blocks
  const standsAt = (i: number) => {
    const cell = ofServer.of[i];
    return cell === null ? ofServer.same[i] : cell.movedTo ?? cell.side[0];
  };
  const stay = (i: number, to: number) => {
    inFormatOf(server[standsAt(i)], offline[to], base[i]);
    drop(ofOffline, to);
    unmoved.add(i);
    ofOffline.of[i] = null;
    ofOffline.same[i] = to; // the same paragraph, letter for letter
  };
  for (const { lo, hi } of ranges) {
    if (!changed(ofServer, server, lo, hi)) continue;
    const gone = sideOf(ofServer, lo, hi).length === 0;
    for (let i = lo; i <= hi; i += 1) {
      const cell = ofOffline.of[i];
      if (cell?.movedTo === undefined) continue;
      const theirs = ofServer.of[i]?.movedTo;
      if (!gone) stay(i, cell.movedTo);
      else if (theirs !== undefined) {
        const now = offline[cell.movedTo];
        if (keyOf(server[theirs]) === keyOf(base[i])) madeOf.set(theirs, [now]); // only the device changed how it looks
        else inFormatOf(server[theirs], now, keyOf(now) === keyOf(base[i]) ? now : server[theirs]);
        drop(ofOffline, cell.movedTo);
      }
      else ofOffline.of[i] = { ...cell, movedTo: undefined }; // taken out on the server, it is put in anew
    }
  }
  // Nor does one move onto a card, for the page would lose it if the writer rejects that.
  const movedHere = new Map(ofOffline.of.flatMap((cell, i) => (cell?.movedTo === undefined ? [] : [[cell.movedTo, i] as const])));
  for (let again = true; again;) {
    again = false;
    for (const { lo, hi } of ranges) {
      if (!changed(ofServer, server, lo, hi) || !changed(ofOffline, offline, lo, hi)) continue;
      for (const o of sideOf(ofOffline, lo, hi)) {
        const i = movedHere.get(o);
        if (i === undefined || !movedHere.delete(o)) continue;
        stay(i, o);
        again = true;
      }
    }
  }

  const merged: Block[] = [];
  const made: Card[] = [];
  let madeTo = -1; // the last base block of the last card
  const settled: string[] = [];
  const moved: number[] = [];
  const putServer = (list: readonly number[]) => { merged.push(...theirsAt(list)); };
  const putOffline = (list: readonly number[]) => { for (const o of list) merged.push(offline[o]); };
  let clean = false; // whether the last range is as the device has it

  const movedThere = new Set(ofServer.of.map((cell) => cell?.movedTo));
  const agreed = new Set<number>(); // server blocks the device put in as well
  const insertsAt = (gap: number) => {
    const [theirs, mine] = [ofServer.inserts.get(gap), ofOffline.inserts.get(gap)];
    const [vs, os] = [theirs?.items ?? [], mine?.items ?? []];
    // The same paragraph put in at the same place on both sides is one paragraph, in other formatting too.
    const left = new Set(vs.filter((v) => !movedThere.has(v)));
    const unlike = (alike: (mine: Block, theirs: Block) => boolean) => (o: number) => {
      const v = movedHere.has(o) ? undefined : vs.find((i) => left.has(i) && alike(offline[o], server[i]));
      if (v === undefined) return true;
      left.delete(v);
      agreed.add(v);
      inFormatOf(server[v], offline[o]);
      return false;
    };
    const rest = os.filter((o) => offline[o].frame || unlike((a, b) => keyOf(a) === keyOf(b))(o)).filter((o) => offline[o].frame || unlike((a, b) => textIn(a) !== '' && textIn(a) === textIn(b))(o));
    const more = rest.length < os.length ? unframed(rest, offline, new Set(vs.map((v) => keyOf(server[v])))) : rest;
    const first = mine?.goesOn === true && theirs?.goesOn !== true && clean;
    if (first) putOffline(more);
    putServer(vs);
    if (!first) putOffline(more);
  };

  for (const { lo, hi } of ranges) {
    insertsAt(lo);
    const [vs, os] = [sideOf(ofServer, lo, hi), sideOf(ofOffline, lo, hi)];
    const [theirs, mine] = [changed(ofServer, server, lo, hi), changed(ofOffline, offline, lo, hi)];
    clean = mine && !theirs;
    const mineHeld = held.filter((h) => h.lo >= lo && h.hi <= hi).map((h) => h.id);
    for (let i = lo; i <= hi; i += 1) if (unmoved.has(i)) moved.push(merged.length);
    if (!mine) {
      // An empty paragraph goes when either side took it out.
      if (theirs || !isEmpty(base[lo]) || ofOffline.same[lo] !== -1) putServer(vs);
      continue;
    }
    if (!theirs) { putOffline(os); continue; }
    const now = theirsAt(vs);
    const [onPage, onCard] = [trim(now), trim(os.map((i) => offline[i])).filter((b) => !note || !isEmpty(b))];
    if (sameTexts(onPage, onCard)) {
      onPage.forEach((b, k) => inFormatOf(b, onCard[k]));
      putServer(vs);
      settled.push(...mineHeld);
      continue;
    }
    if ([...onPage, ...onCard].some((b) => !b.plain)) throw new Unkeepable();
    // The window counts no empty paragraph of a note, and an item can only stand among items.
    if (note && (onPage.some(isEmpty) || (onPage.length > 0 && [...onPage, ...onCard].some((b) => isItem(b) !== isItem(onPage[0]))))) throw new Unkeepable();
    const last = made[made.length - 1];
    if (onPage.length === 0) {
      putServer(vs);
      // Paragraphs in a row that the server took out are one card; `holding` looks for a card's paragraphs in a row.
      if (last?.page === 0 && last.at === merged.length && madeTo === lo - 1) { last.card.push(...onCard); last.replaces.push(...mineHeld); } else made.push({ at: merged.length, page: 0, card: [...onCard], replaces: mineHeld });
      madeTo = hi;
      continue;
    }
    made.push({ at: merged.length + now.indexOf(onPage[0]), page: onPage.length, card: [...onCard], replaces: mineHeld });
    putServer(vs);
  }
  insertsAt(base.length);
  // A paragraph a card would take out, which the device has put back.
  const back = new Set([...agreed].map((v) => textIn(server[v])));
  for (const { id, swap } of cards) if (swap !== undefined && swap.card.length === 0 && swap.page.length > 0 && swap.page.every((html) => back.has(textIn(fromHtml(html))))) settled.push(id);

  // Sent again after a stop between the marks and the page, a save finds its own card as it left it.
  const loose = cards.filter(({ id }) => !settled.includes(id) && !held.some((h) => h.id === id));
  const words = (list: readonly string[]) => list.map((html) => textIn(fromHtml(html)));
  for (const card of made) {
    if (card.replaces.length > 0) continue;
    const k = loose.findIndex(({ swap }) => swap !== undefined && sameList(words(swap.card), card.card.map(textIn)) && sameList(words(swap.page), merged.slice(card.at, card.at + card.page).map(textIn)));
    if (k !== -1) card.replaces.push(loose.splice(k, 1)[0].id);
  }

  const others = merged.flatMap((b, at) => (restyled.has(b) ? [{ at, offline: htmlOf(restyled.get(b)!) }] : []));
  if (others.length !== restyled.size) throw new Unkeepable();

  const { page, starts } = made.length > 0 || moved.length > 0 || others.length > 0 ? paragraphs(merged, note) : { page: [], starts: [] };
  return {
    bytes: Buffer.from(merged.map((b) => b.html).join(''), 'latin1'),
    suggestions: made.map((card) => suggestion(merged, page, starts, card, note)),
    settled,
    moved: moved.map((at) => ({ pIdx: starts[at], text: page[starts[at]] ?? '' })),
    restyled: others.map(({ at, offline: html }) => ({ pIdx: starts[at], offline: html })),
  };
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const sameTexts = (a: readonly Block[], b: readonly Block[]) => sameList(a.map(textIn), b.map(textIn));

/**
 * What is left of the blocks the device put in once those the server put in too are out. Of a
 * list the server has whole, what opens and closes it goes with its items; no card could show a
 * frame of the device's own round them.
 */
function unframed(rest: readonly number[], offline: readonly Block[], theirs: ReadonlySet<string>): number[] {
  const out: number[] = [];
  const gone: number[] = [];
  for (const o of rest) {
    const [before, now] = [out.at(-1), offline[o]];
    if (before !== undefined && now.frame && offline[before].frame && opens(now.html) < 0 && opens(offline[before].html) === -opens(now.html)) gone.push(out.pop()!, o);
    else out.push(o);
  }
  if (out.every((o) => offline[o].frame)) gone.push(...out.splice(0));
  if (gone.some((o) => !theirs.has(keyOf(offline[o])))) throw new Unkeepable();
  return out;
}

/** Without the empty paragraphs at either end. */
function trim(list: readonly Block[]): readonly Block[] {
  const full = list.flatMap((b, k) => (isEmpty(b) ? [] : [k]));
  return full.length === 0 ? [] : list.slice(full[0], full[full.length - 1] + 1);
}

/** A mark's place, worked out from the paragraphs around it alone: a slice of the whole page's text would keep all of it in memory. */
function around(page: readonly string[], pIdx: number, make: (near: readonly string[], pIdx: number) => Anchor): Anchor {
  const from = Math.max(0, pIdx - CONTEXT - 1); // each paragraph is at least a line break of context
  return { ...make(page.slice(from, pIdx + CONTEXT + 2), pIdx - from), pIdx };
}

const isItem = (b: Block) => b.tag === 'li';
/** A list item as a paragraph of its own. */
const asParagraph = (b: Block): Block => (isItem(b) ? { ...b, tag: 'p', html: keyOf(b).replace(/^<li\b/i, '<p').replace(/<\/li\s*>$/i, '</p>') } : b);

function suggestion(merged: readonly Block[], page: readonly string[], starts: readonly number[], { at, page: count, card: asked, replaces }: Card, note: boolean): Suggestion {
  // Items go back in a list only after the item they followed; else they come as paragraphs.
  const inList = count > 0 || (at > 0 && isItem(merged[at - 1]) && !isEmpty(merged[at - 1]) && asked.every(isItem));
  const card = inList ? asked : asked.map(asParagraph);
  const proposed = card.map(lettersIn).join('\n');
  const swap: MarkSwap = { page: merged.slice(at, at + count).map(htmlOf), card: card.map(htmlOf) };
  if (count > 0) {
    const pIdx = starts[at];
    if (page[pIdx] === '') throw new Unkeepable(); // nothing a mark could quote
    const anchor = around(page, pIdx, (near, i) => anchorAt(near, { pIdx: i, off: 0, len: 0 }));
    return card.length === 0 ? { kind: 'deletion', pIdx, anchor, swap, replaces } : { kind: 'substitution', pIdx, anchor, proposed, swap, replaces };
  }
  // In a note a paragraph in a list or a quotation that ended before this place is passed over, or the card would go in there.
  let after = at - 1;
  let ended = 0;
  for (; after >= 0; after -= 1) {
    const b = merged[after];
    if (b.plain && !isEmpty(b) && ended === 0 && (inList || !isItem(b))) break;
    if (note && !b.plain) ended = Math.max(0, ended - opens(b.html));
  }
  if (note && after === -1) throw new Unkeepable(); // what a note starts with is not its words
  const pIdx = after === -1 ? 0 : starts[after];
  if (page.length === 0) throw new Unkeepable(); // no paragraph to put it beside
  const anchor = around(page, pIdx, (near, i) => anchorPoint(near, { pIdx: i, off: after === -1 ? 0 : near[i].length }));
  return { kind: 'insertion', pIdx, anchor, proposed, swap: { ...swap, after: after === -1 ? null : htmlOf(merged[after]) }, replaces };
}
