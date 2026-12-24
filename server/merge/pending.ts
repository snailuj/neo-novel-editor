// What a device's own open suggestions ask of the server's page. A device types on over words
// of its own that the server's page does not have: they wait in suggestions its last save made
// or changed. `base` is that save, so it holds the words, and they are looked for in it.
//
// The page may have moved on since a suggestion was made. One that still fits its place is read
// as it stands. For another, the paragraph the device has it in says which of the server's is
// meant, never one that only stands where it stood: that may be a neighbour of a deleted one.
import { CONTEXT, locate, type Anchor } from '../../src/hoard/marks/anchor.ts';
import { kin } from './kin.ts';
import { listed, pairsOf, paragraphs, sameWords, standing, wordsOf, type Block } from './page.ts';
import { hunks, untouched } from '../../src/hoard/sequence.ts';
import { mergeWordLists } from './words.ts';

/** A change to a paragraph that waits for the writer. */
export interface Ask { kind: string; anchor: Anchor; proposed?: string }
/** A mark that waits, or one the writer accepted on a device whose page may be on its way: `state` is then 'accepted'. */
export interface OpenMark extends Ask { id: string; state?: string }
/** A paragraph with its accepted words in it. `brought`: this save has them, and `version` is the paragraph as it has it, when nobody else changed that. */
interface Given { text: string; words: string[]; marks: OpenMark[]; brought?: { version?: Block } }
/**
 * The words a block comes to once the marks on it are accepted; the first `lead` of them are
 * the device's own, before the paragraph. `given` is how it will read when what was accepted
 * already has reached the page: a new suggestion is made on that, and asks for none of it again.
 */
export interface Waiting { words: string[]; marks: string[]; lead: number; given?: Given }
/** A mark whose paragraph is gone, and the base blocks that hold its words. */
export interface Stranded { id: string; holders: number[] }
export interface Waits {
  /** By block of the server's page. */
  on: Map<number, Waiting>;
  /** Marks whose words are in the page already: the writer accepted them, and the marks file has yet to say so. */
  taken: string[];
  /** Deletions of a paragraph that is gone. */
  gone: string[];
  stranded: Stranded[];
  /** Accepted words that stand in a base block among others that were rejected: the page has them, or will. */
  agreed: Array<{ block: number; words: string[] }>;
}

export const NOTHING_WAITS: Waits = { on: new Map(), taken: [], gone: [], stranded: [], agreed: [] };

/** What the anchor of an insertion shows of its own paragraph, and whether that is all of it on either side. */
function lineOf({ prefix, suffix }: Anchor) {
  const [from, to] = [prefix.lastIndexOf('\n'), suffix.indexOf('\n')];
  return {
    left: prefix.slice(from + 1), right: to === -1 ? suffix : suffix.slice(0, to),
    fromStart: from !== -1 || prefix.length < CONTEXT - 1, toEnd: to !== -1 || suffix.length < CONTEXT - 1,
  };
}

/** Where an ask still fits the page as it was made; null when its paragraph has changed there, or is gone. */
export function fits(page: readonly string[], ask: Ask): { pIdx: number; off: number } | null {
  const at = locate(page, ask.anchor);
  if (at === null || ask.anchor.exact !== '') return at;
  const { left, right, fromStart, toEnd } = lineOf(ask.anchor);
  const [before, after] = [page[at.pIdx].slice(0, at.off), page[at.pIdx].slice(at.off)];
  return (fromStart ? before === left : before.endsWith(left)) && (toEnd ? after === right : after.startsWith(right)) ? at : null;
}

/** An insertion goes at the end of its paragraph, or before the words of one that has some. */
export const isBefore = (anchor: Anchor): boolean => { const { left, right } = lineOf(anchor); return left === '' && right !== ''; };

/** The few words of its own paragraph an insertion was put beside. */
export function wordsBeside(anchor: Anchor): string[] {
  const { left, right, fromStart, toEnd } = lineOf(anchor);
  // Cut off by the length of the context, its outermost word may be half of one.
  return isBefore(anchor) ? wordsOf(right).slice(0, toEnd ? undefined : -1).slice(0, 3) : wordsOf(left).slice(fromStart ? 0 : 1).slice(-3);
}

/** The paragraph with an insertion in it, by the words it was put beside; null when they are gone. Words that were put there since, such as the same ones accepted, count once. */
function besideThem(now: readonly string[], { words, anchor }: { words: readonly string[]; anchor: Anchor }): string[] | null {
  const beside = wordsBeside(anchor);
  if (beside.length === 0) return null;
  const before = isBefore(anchor);
  const spots = now.flatMap((_, k) => (sameWords(now.slice(k, k + beside.length), beside) ? [k] : []));
  const k = before ? spots[0] : spots.at(-1);
  if (k === undefined) return null;
  const at = before ? k : k + beside.length;
  const [head, tail] = [now.slice(0, at), now.slice(at)];
  const both = (there: string[]) => {
    // Much the same words are the suggestion as it was accepted, with what the writer typed in it since.
    const kept = untouched(there.length, hunks(there, words, words));
    const common = there.filter((_, i) => kept[i] !== -1);
    return mergeWordLists(common.length * 2 >= Math.min(there.length, words.length) ? common : [], there, words);
  };
  return before ? [...both(head), ...tail] : [...head, ...both(tail)];
}

/** The quote's words. It is a paragraph's text, where a line break is nothing, so two words either side of one read as one: `known` tells them apart. */
export function quoteWords(quote: string, ...known: ReadonlyArray<readonly string[]>): string[] {
  const split = (word: string): readonly string[] => {
    for (const words of known) {
      if (words.includes(word)) return [word];
      for (const [i, first] of words.entries()) {
        if (!word.startsWith(first)) continue;
        let joined = '';
        let k = i;
        while (k < words.length && joined.length < word.length) { joined += words[k]; k += 1; }
        if (joined === word) return words.slice(i, k);
      }
    }
    return [word];
  };
  return wordsOf(quote).flatMap(split);
}

/** Where a list has these words one after another, or -1. */
export const runAt = (all: readonly string[], words: readonly string[]) => all.findIndex((_, i) => words.every((w, k) => all[i + k] === w));

/** The words of `a` that `b` has not, however often it has the others. */
const minus = (a: readonly string[], b: readonly string[]) => { const there = new Set(b); return a.filter((w) => !there.has(w)); };

const alike = (a: readonly string[], b: readonly string[]) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n += 1; return n; };

/**
 * Finds words in the base page: the run of them with the most of the anchor's surroundings, first
 * of all where they end (or begin) a paragraph. They stand inside one where the words around them
 * were rejected, which the page of the device still has.
 */
function finder(base: readonly Block[]) {
  const flat = base.flatMap((b, block) => b.words.map((word, i) => ({ word, block, i })));
  const at = new Map<string, number[]>();
  flat.forEach(({ word }, k) => { const list = at.get(word); if (list) list.push(k); else at.set(word, [k]); });
  const near = (from: number, to: number) => flat.slice(Math.max(0, from), to).map((x) => x.word);
  return (words: readonly string[], anchor: Anchor, before: boolean): { from: { block: number; i: number }; to: { block: number; i: number } } | null => {
    const [prefix, suffix] = [wordsOf(anchor.prefix).reverse(), wordsOf(anchor.suffix)];
    let best: { k: number; score: number; far: number } | null = null;
    for (const k of at.get(words[0]) ?? []) {
      const last = k + words.length - 1;
      if (last >= flat.length || words.some((w, i) => flat[k + i].word !== w)) continue;
      const edge = before ? flat[k].i === 0 : flat[last].i === base[flat[last].block].words.length - 1;
      if (!edge && flat[k].block !== flat[last].block) continue;
      const score = (edge ? 2 * CONTEXT : 0) + alike(prefix, near(k - CONTEXT, k).reverse()) + alike(suffix, near(last + 1, last + 1 + CONTEXT));
      const far = Math.abs(flat[k].block - anchor.pIdx);
      if (best === null || score > best.score || (score === best.score && far < best.far)) best = { k, score, far };
    }
    return best === null ? null : { from: flat[best.k], to: flat[best.k + words.length - 1] };
  };
}

/** The paragraph's text once a mark is accepted that makes it say `words`. */
function textWith(text: string, { anchor, proposed = '' }: Ask, words: readonly string[]): string {
  const whole = isBefore(anchor) ? `${proposed}${text}` : `${text}${proposed}`;
  return anchor.exact === '' && sameWords(wordsOf(whole), words) ? whole : words.join(' ');
}

/**
 * Accepted words that this very save brings: they are new in the device's version of their
 * paragraph. They go into the page then, and no other save may ever bring them.
 */
function bring(base: readonly Block[], server: readonly Block[], offline: readonly Block[], on: Map<number, Waiting>): void {
  const given = [...on].flatMap(([i, w]) => (w.given === undefined ? [] : [{ i, waiting: w, given: w.given }]));
  if (given.length === 0) return;
  const key = (b: Block) => b.html;
  const versions = (side: readonly Block[]) => { const changes = hunks(base.map(key), side, side.map(key)); return standing(base.length, changes, pairsOf(base, side, changes)); };
  const [ofServer, ofOffline] = [versions(server), versions(offline)];
  for (const { i, waiting, given: g } of given) {
    const was = [...ofServer].flatMap(([b, list]) => (list.includes(i) ? [b] : []));
    const now = was.flatMap((b) => (ofOffline.get(b) ?? []).map((o) => ({ b, block: offline[o] })));
    const added = new Set(now.flatMap(({ b, block }) => minus(block.words, base[b].words)));
    // The writer may have changed some of them since.
    const brings = g.marks.some((mark) => { const words = minus(wordsOf(mark.proposed ?? ''), wordsOf(mark.anchor.exact)); return words.length > 0 && words.filter((w) => added.has(w)).length * 2 >= words.length; });
    if (!brings) continue;
    // Where only the device changed the paragraph its version is good as it stands.
    const own = now.length === 1 && now[0].block.plain && server[i].html === base[now[0].b].html ? { version: now[0].block } : {};
    on.set(i, { ...waiting, given: { ...g, brought: own } });
  }
}

export function waitsOn(base: readonly Block[], server: readonly Block[], offline: readonly Block[], marks: readonly OpenMark[]): Waits {
  const waits = waitsFor(base, server, marks);
  bring(base, server, offline, waits.on);
  return waits;
}

function waitsFor(base: readonly Block[], server: readonly Block[], unsorted: readonly OpenMark[]): Waits {
  if (unsorted.length === 0) return NOTHING_WAITS;
  // The accepted ones first, for what waits may have been asked of a paragraph with their words in it.
  const accepted = (m: OpenMark) => m.state === 'accepted';
  const marks = [...unsorted.filter((m) => accepted(m) && m.kind !== 'deletion'), ...unsorted.filter((m) => !accepted(m))];
  const out: Waits = { on: new Map(), taken: [], gone: [], stranded: [], agreed: [] };
  const { page, starts } = paragraphs(server);
  const blockAt = new Map(starts.flatMap((p, i) => (server[i].plain ? [[p, i] as const] : [])));
  const put = (i: number, mark: OpenMark, make: (now: string[]) => string[], lead = 0) => {
    const now: Waiting = out.on.get(i) ?? { words: server[i].words, marks: [], lead: 0 };
    const words = make(now.words);
    if (sameWords(words, now.words)) out.taken.push(mark.id);
    else if (accepted(mark)) out.on.set(i, { ...now, words, lead: now.lead + lead, given: { text: textWith(now.given?.text ?? page[starts[i]], mark, words), words, marks: [...(now.given?.marks ?? []), mark] } });
    else out.on.set(i, { ...now, words, marks: [...now.marks, mark.id], lead: now.lead + lead });
  };

  const key = (b: Block) => b.html;
  const changes = hunks(base.map(key), server, server.map(key));
  const serverFor = standing(base.length, changes, pairsOf(base, server, changes));
  const standsAs = (b: number) => (serverFor.get(b) ?? []).filter((v) => server[v].plain);
  const at = new Map(marks.map((mark) => [mark, fits(page, mark)]));
  const asks = new Map(marks.map((mark) => [mark, wordsOf(mark.proposed ?? '')]));

  // Changes to a whole paragraph that no longer says what they were made on: by the words of the
  // device's paragraph, and of the one they were made on.
  const loose = marks.filter((m) => m.anchor.exact !== '' && at.get(m) === null && m.kind !== 'deletion');
  const holdersOf = listed(kin(base.map((b, index) => ({ index, words: b.words, turn: index })), loose.map((m, index) => ({ index, words: asks.get(m)!, turn: m.anchor.pIdx }))), 1);
  // The server's paragraphs the device has not seen: one it has is some other paragraph.
  const unseen = changes.flatMap((h) => h.items.flatMap((b, k) => (b.plain ? [{ index: h.at + k, words: b.words, turn: starts[h.at + k] }] : [])));
  const quoteAt = new Map(kin(loose.map((m, index) => ({ index, words: wordsOf(m.anchor.exact), turn: m.anchor.pIdx })), unseen).reverse().map(([k, v]) => [loose[k], v]));
  const find = finder(base);
  const strand = (mark: OpenMark, holders: number[]) => { if (!accepted(mark)) out.stranded.push({ id: mark.id, holders }); };

  const quoted = (mark: OpenMark, words: string[], block: number | undefined) => {
    if (block !== undefined) { put(block, mark, (now) => mergeWordLists(quoteWords(mark.anchor.exact, server[block].words, words), now, words)); return; }
    if (mark.kind === 'deletion') { out.gone.push(mark.id); return; }
    const holders = holdersOf.get(loose.indexOf(mark)) ?? [];
    const v = holders.flatMap(standsAs).find((x) => sameWords(server[x].words, words));
    const now = v ?? quoteAt.get(mark);
    if (now !== undefined) put(now, mark, (was) => mergeWordLists(quoteWords(mark.anchor.exact, was, words), was, words));
    // Paragraphs that do not hold all the device's words in it cannot stand for the mark.
    else if (minus(words, [...wordsOf(mark.anchor.exact), ...holders.flatMap((b) => base[b].words)]).length === 0) strand(mark, holders);
  };
  const inserted = (mark: OpenMark, words: string[], block: number | undefined) => {
    const before = isBefore(mark.anchor);
    const lead = before ? words.length : 0;
    const beside = (now: readonly string[]) => (before ? [...words, ...now] : [...now, ...words]);
    // Asked of a paragraph with accepted words in it that the page has yet to get.
    const given = block !== undefined ? undefined : [...out.on].find(([, w]) => w.given !== undefined && besideThem(w.words, { words, anchor: mark.anchor }) !== null);
    if (given !== undefined) { put(given[0], mark, (now) => besideThem(now, { words, anchor: mark.anchor })!, lead); return; }
    const run = find(words, mark.anchor, before);
    if (run === null) { // the device has the words no more, or not as they were
      if (block !== undefined) put(block, mark, beside, lead);
      return;
    }
    // The paragraph the device has them in; the one next to it, when they are paragraphs of their own.
    const [end, step] = before ? [run.to, 1] : [run.from, -1];
    const all = base[end.block].words;
    const inside = run.from.block === run.to.block && (before ? run.from.i > 0 : run.to.i < all.length - 1);
    const own = inside ? [...all.slice(0, run.from.i), ...all.slice(run.to.i + 1)] : before ? all.slice(end.i + 1) : all.slice(0, end.i);
    let host = end.block;
    if (own.length === 0) do host += step; while (base[host] !== undefined && (!base[host].plain || base[host].words.length === 0));
    const v = standsAs(host);
    if (accepted(mark) && own.length > 0 && v.length === 0 && (block !== undefined || server.some((x) => runAt(x.words, words) !== -1))) out.agreed.push({ block: end.block, words });
    // Accepted words go where they were asked for, whatever the device has typed among them since.
    if (block !== undefined && (own.length === 0 || v.length > 0 || accepted(mark))) { put(block, mark, beside, lead); return; }
    if (v.length === 0) { strand(mark, Array.from({ length: run.to.block - run.from.block + 1 }, (_, k) => run.from.block + k)); return; }
    const was = own.length > 0 ? own : base[host].words;
    put(before ? Math.min(...v) : Math.max(...v), mark, (now) => besideThem(now, { words, anchor: mark.anchor }) ?? mergeWordLists(was, now, inside ? all : beside(was)), lead);
  };
  for (const mark of marks) {
    const pIdx = at.get(mark)?.pIdx;
    const block = pIdx === undefined ? undefined : blockAt.get(pIdx);
    if (pIdx !== undefined && block === undefined) continue; // in a list or a quotation, where no merge puts one
    const words = asks.get(mark)!;
    if (mark.anchor.exact !== '') quoted(mark, words, block);
    else if (words.length > 0) inserted(mark, words, block);
  }
  return out;
}
