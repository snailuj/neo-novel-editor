// A three-way merge of two lists that both started from one base list. Each side's changes
// are found as hunks against the base (Myers' diff); hunks from the two sides that touch
// the same base items are grouped, and a group is a clash only when the two sides made it
// come out differently. Two inserts at one point keep both, the server's first, with what
// they share at either end once. An insert
// at the edge of the other side's change is no clash: it lands before or after it.

export type Piece<T> =
  | { kind: 'ok'; items: T[] }
  | { kind: 'clash'; base: T[]; server: T[]; offline: T[] };

/** Base items [start, end) become `items`. An insert has start === end. */
interface Hunk<T> { start: number; end: number; items: T[]; side: 'server' | 'offline' }

/** Past this many edits the two lists are treated as one change: a diff that long is a rewrite. */
const MAX_EDITS = 2000;

/** The runs where `b` differs from `a`: a[aStart, aEnd) became b[bStart, bEnd). */
export function edits(a: readonly string[], b: readonly string[]): Array<{ aStart: number; aEnd: number; bStart: number; bEnd: number }> {
  const out: Array<{ aStart: number; aEnd: number; bStart: number; bEnd: number }> = [];
  let ai = 0;
  let bi = 0;
  for (const [ma, mb] of [...matches(a, b), [a.length, b.length] as [number, number]]) {
    if (ma > ai || mb > bi) out.push({ aStart: ai, aEnd: ma, bStart: bi, bEnd: mb });
    ai = ma + 1;
    bi = mb + 1;
  }
  return out;
}

/** Pairs of equal items [aIndex, bIndex], in order, from a shortest edit script. */
function matches(a: readonly string[], b: readonly string[]): Array<[number, number]> {
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo += 1;
  let aHi = a.length;
  let bHi = b.length;
  while (aHi > lo && bHi > lo && a[aHi - 1] === b[bHi - 1]) { aHi -= 1; bHi -= 1; }
  const head: Array<[number, number]> = [];
  for (let i = 0; i < lo; i += 1) head.push([i, i]);
  const tail: Array<[number, number]> = [];
  for (let i = 0; aHi + i < a.length; i += 1) tail.push([aHi + i, bHi + i]);
  const n = aHi - lo;
  const m = bHi - lo;
  if (n === 0 || m === 0) return [...head, ...tail];

  // Myers: v[k] is the furthest x on diagonal k = x - y after d edits. Round d reads only
  // diagonals -d..d, so keeping that slice of each round's start, not the whole of v, is
  // enough to walk back, and memory grows with the edits squared, not with the list length.
  const offset = n + m;
  const limit = Math.min(n + m, MAX_EDITS);
  const v: Int32Array = new Int32Array(2 * offset + 2);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= limit && found < 0; d += 1) {
    trace.push(v.slice(offset - d, offset + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[lo + x] === b[lo + y]) { x += 1; y += 1; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
  }
  if (found < 0) return [...head, ...tail]; // too far apart: no match in the middle
  const middle: Array<[number, number]> = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d -= 1) {
    // trace[d] holds diagonals -d..d at index k + d.
    const at = (k: number) => trace[d][k + d];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { x -= 1; y -= 1; middle.push([lo + x, lo + y]); }
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) { x -= 1; y -= 1; middle.push([lo + x, lo + y]); }
  middle.reverse();
  return [...head, ...middle, ...tail];
}

function hunks<T>(side: readonly T[], keys: { base: string[]; side: string[] }, tag: Hunk<T>['side']): Hunk<T>[] {
  return edits(keys.base, keys.side).map((e) => ({ start: e.aStart, end: e.aEnd, items: side.slice(e.bStart, e.bEnd), side: tag }));
}

/** The base items [lo, hi) with one side's hunks in that range applied. */
function apply<T>(base: readonly T[], lo: number, hi: number, group: Hunk<T>[], side: Hunk<T>['side']): T[] {
  const out: T[] = [];
  let at = lo;
  for (const h of group) {
    if (h.side !== side) continue;
    out.push(...base.slice(at, h.start), ...h.items);
    at = h.end;
  }
  out.push(...base.slice(at, hi));
  return out;
}

/**
 * Two inserts at one point: what they share at the start and the end once, and between
 * them the server's own items, then the offline side's. A retry of a merge already holds
 * the offline insert inside the server's, and this keeps it from landing twice.
 */
function bothInserts<T>(s: T[], o: T[], key: (item: T) => string): T[] {
  let head = 0;
  while (head < s.length && head < o.length && key(s[head]) === key(o[head])) head += 1;
  let tail = 0;
  while (tail < s.length - head && tail < o.length - head && key(s[s.length - 1 - tail]) === key(o[o.length - 1 - tail])) tail += 1;
  return [...s.slice(0, s.length - tail), ...o.slice(head, o.length - tail), ...s.slice(s.length - tail)];
}

export function merge3<T>(base: readonly T[], server: readonly T[], offline: readonly T[], key: (item: T) => string): Piece<T>[] {
  const baseKeys = base.map(key);
  const all = [
    ...hunks(server, { base: baseKeys, side: server.map(key) }, 'server'),
    ...hunks(offline, { base: baseKeys, side: offline.map(key) }, 'offline'),
    // By start; at one start an insert comes first, so it lands before the other side's change there.
  ].sort((p, q) => (p.start - q.start) || (Number(p.end > p.start) - Number(q.end > q.start)));

  // Group hunks that touch the same base items.
  const groups: Array<{ lo: number; hi: number; hunks: Hunk<T>[] }> = [];
  for (const h of all) {
    const g = groups[groups.length - 1];
    const insert = h.start === h.end;
    const touches = g !== undefined && (insert
      ? (h.start > g.lo && h.start < g.hi) || g.hunks.some((o) => o.start === o.end && o.start === h.start)
      : h.start < g.hi);
    if (touches) { g.hunks.push(h); g.hi = Math.max(g.hi, h.end); } else groups.push({ lo: h.start, hi: h.end, hunks: [h] });
  }

  const pieces: Piece<T>[] = [];
  const ok = (items: T[]) => {
    if (items.length === 0) return;
    const last = pieces[pieces.length - 1];
    if (last?.kind === 'ok') last.items.push(...items); else pieces.push({ kind: 'ok', items });
  };
  let at = 0;
  for (const g of groups) {
    ok(base.slice(at, g.lo));
    const s = apply(base, g.lo, g.hi, g.hunks, 'server');
    const o = apply(base, g.lo, g.hi, g.hunks, 'offline');
    const sides = new Set(g.hunks.map((h) => h.side));
    if (sides.size === 1) ok(sides.has('server') ? s : o);
    else if (s.length === o.length && s.every((item, i) => key(item) === key(o[i]))) ok(s);
    else if (g.lo === g.hi) ok(bothInserts(s, o, key));
    else pieces.push({ kind: 'clash', base: base.slice(g.lo, g.hi), server: s, offline: o });
    at = g.hi;
  }
  ok(base.slice(at));
  return pieces;
}
