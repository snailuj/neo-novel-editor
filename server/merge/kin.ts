// Which paragraphs of a changed page come from which of the base page. A chapter's paragraphs
// have no ids, so this goes by their words: the same words anywhere are the same paragraph, and
// one that shares at least a third of the words of the shorter one is that paragraph edited, the
// closest first, by words few others have. What is left over may be a piece of a paragraph that
// was split, or one of several that were joined.

/** A paragraph by its words, at its place in the page; `turn` is its place within its change. */
export interface Worded { index: number; words: readonly string[]; turn: number }
export type Pair = readonly [base: number, side: number];

/** A word in more paragraphs than this says nothing about which one is meant. */
const COMMON = 20;
/** Paragraphs compared in full for each one, best guesses first. */
const COMPARED = 8;

/** A word as it is compared: "Two," and "two." are one word. */
const plain = (w: string) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toLowerCase() || w;

const tally = (words: readonly string[]) => { const m = new Map<string, number>(); for (const w of words) m.set(w, (m.get(w) ?? 0) + 1); return m; };

/** Pairs [base index, side index]; one index may be in several, where a paragraph was split or joined. */
export function kin(base: readonly Worded[], side: readonly Worded[]): Pair[] {
  const pairs: Pair[] = [];
  const [from, to] = [base, side].map((list) => list.filter((p) => p.words.length > 0));

  // The same words, in order.
  const alike = new Map<string, Worded[]>();
  for (const b of from) { const k = b.words.join(' '); const list = alike.get(k); if (list) list.push(b); else alike.set(k, [b]); }
  const done = new Set<Worded>();
  for (const x of to) {
    const b = alike.get(x.words.join(' '))?.shift();
    if (b === undefined) continue;
    pairs.push([b.index, x.index]);
    done.add(b).add(x);
  }

  const holders = new Map<string, Worded[]>();
  const restOf = (list: Worded[]): Worded[] => list.filter((p) => !done.has(p)).map((p) => ({ ...p, words: p.words.map(plain) }));
  const [oldOnes, newOnes] = [restOf(from), restOf(to)];
  const df = new Map<string, number>();
  for (const p of [...oldOnes, ...newOnes]) for (const w of new Set(p.words)) df.set(w, (df.get(w) ?? 0) + 1);
  for (const b of oldOnes) for (const w of new Set(b.words)) if (df.get(w)! <= COMMON) { const list = holders.get(w); if (list) list.push(b); else holders.set(w, [b]); }
  const atTurn = new Map<number, Worded[]>();
  for (const b of oldOnes) { const list = atTurn.get(b.turn); if (list) list.push(b); else atTurn.set(b.turn, [b]); }

  // Each new paragraph against the few old ones it shares telling words with, or whose turn it stands at.
  interface Guess { b: Worded; x: Worded; score: number }
  const guesses: Guess[] = [];
  const tallies = new Map(oldOnes.map((b) => [b, tally(b.words)]));
  for (const x of newOnes) {
    const votes = new Map<Worded, number>();
    for (const b of (atTurn.get(x.turn) ?? []).slice(0, COMPARED)) votes.set(b, 0);
    for (const w of new Set(x.words)) for (const b of holders.get(w) ?? []) votes.set(b, (votes.get(b) ?? 0) + 1 / df.get(w)!);
    for (const [b] of [...votes].sort((p, q) => q[1] - p[1] || Math.abs(p[0].turn - x.turn) - Math.abs(q[0].turn - x.turn)).slice(0, COMPARED)) {
      const { count, score } = shared(tallies.get(b)!, x.words, df);
      const close = score * (count / (b.words.length + x.words.length));
      if (count > 0) guesses.push({ b, x, score: count * 3 >= Math.min(b.words.length, x.words.length) ? close : -close });
    }
  }
  guesses.sort((p, q) => Math.abs(q.score) - Math.abs(p.score) || Math.abs(p.b.turn - p.x.turn) - Math.abs(q.b.turn - q.x.turn));
  // The words of each paragraph no pair accounts for yet.
  const left = new Map<Worded, Map<string, number>>([...oldOnes, ...newOnes].map((p) => [p, tally(p.words)]));
  const join = ({ b, x }: Guess) => {
    pairs.push([b.index, x.index]);
    done.add(b).add(x);
    const [lb, lx] = [left.get(b)!, left.get(x)!];
    for (const [w, n] of lb) { const k = Math.min(n, lx.get(w) ?? 0); if (k > 0) { lb.set(w, n - k); lx.set(w, lx.get(w)! - k); } }
  };
  const joined = new Set<Guess>();
  for (const g of guesses) if (g.score > 0 && !done.has(g.b) && !done.has(g.x)) { join(g); joined.add(g); }
  // A piece: what other pairs do not account for in the two is much the same, or is at least
  // half the shorter one. A sentence moved to the next paragraph makes such a pair.
  for (const g of guesses) {
    if (joined.has(g)) continue;
    const [b, x] = [spread(left.get(g.b)!), spread(left.get(g.x)!)];
    const both = shared(left.get(g.b)!, x, df).count;
    if (both * 2 >= Math.min(g.b.words.length, g.x.words.length) || (both > 1 && both * 2 >= Math.min(b.length, x.length))) join(g);
  }
  return pairs;
}

const spread = (words: ReadonlyMap<string, number>) => [...words].flatMap(([w, n]) => new Array<string>(n).fill(w));

/** How many of `words` the tally holds, and how telling they are. */
function shared(have: ReadonlyMap<string, number>, words: readonly string[], df: ReadonlyMap<string, number>): { count: number; score: number } {
  let count = 0;
  let score = 0;
  for (const [w, n] of tally(words)) {
    const k = Math.min(n, have.get(w) ?? 0);
    count += k;
    score += k / (df.get(w) ?? 1);
  }
  return { count, score };
}
