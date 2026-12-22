// A three-way merge of two lists that both started from one base list. Each side's changes
// are found as hunks against the base (Myers' diff). Hunks of the two sides that change
// different base items both apply, in base order, the server's first at one point. Hunks that
// overlap are a clash unless the two sides made them come out alike. A change both sides made
// counts once, however the two diffs split it.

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

function share<T>(a: readonly T[], b: readonly T[], key: (item: T) => string): boolean {
  const have = new Set(a.map(key));
  return b.some((item) => have.has(key(item)));
}

const sameKeys = <T>(a: readonly T[], b: readonly T[], key: (item: T) => string) => a.length === b.length && a.every((item, i) => key(item) === key(b[i]));

/**
 * Both sides' new items as one list, for a place where no base item is left between them.
 * An item both sides hold in the same order is one change and is taken once; the items
 * around it follow base order, the server's first at one point. Null when the two sides hold
 * the same items in different orders: taking both would double them.
 */
function union<T>(hunks: ReadonlyArray<Pick<Hunk<T>, 'items' | 'side'>>, key: (item: T) => string): T[] | null {
  const ranked = hunks.flatMap((h, rank) => h.items.map((item) => ({ item, rank, key: key(item), side: h.side })));
  const s = ranked.filter((x) => x.side === 'server');
  const o = ranked.filter((x) => x.side === 'offline');
  const out: T[] = [];
  const serverOnly = new Set<string>();
  const offlineOnly: string[] = [];
  let i = 0;
  let j = 0;
  for (const [si, oi] of [...matches(s.map((x) => x.key), o.map((x) => x.key)), [s.length, o.length]]) {
    while (i < si || j < oi) {
      if (j >= oi || (i < si && s[i].rank <= o[j].rank)) { serverOnly.add(s[i].key); out.push(s[i].item); i += 1; }
      else { offlineOnly.push(o[j].key); out.push(o[j].item); j += 1; }
    }
    if (si < s.length) { out.push(s[si].item); i += 1; j += 1; }
  }
  return offlineOnly.some((k) => serverOnly.has(k)) ? null : out;
}

/**
 * One group's result where both sides changed it, or null for a clash. Hunks that only meet
 * at an edge change different base items, so both apply, and what they share counts once.
 * Where they overlap, what the two sides' versions share at the start and the end is taken
 * once (a change both made, however the diffs split it); of the middles left, one side that
 * matches the base gives way to the other, and two pure inserts keep both.
 */
function resolve<T>(base: readonly T[], g: Group<T>, s: T[], o: T[], key: (item: T) => string): T[] | null {
  if (sameKeys(s, o, key)) return s;
  if (!g.overlaps) return union(g.hunks, key);
  let head = 0;
  while (head < s.length && head < o.length && key(s[head]) === key(o[head])) head += 1;
  let tail = 0;
  while (tail < s.length - head && tail < o.length - head && key(s[s.length - 1 - tail]) === key(o[o.length - 1 - tail])) tail += 1;
  const sm = s.slice(head, s.length - tail);
  const om = o.slice(head, o.length - tail);
  let b = base.slice(g.lo, g.hi);
  // The base loses what was shared only where it held it: shared items it lacks were inserted by both.
  if (sameKeys(b.slice(0, head), s.slice(0, head), key)) b = b.slice(head);
  if (tail > 0 && sameKeys(b.slice(b.length - tail), s.slice(s.length - tail), key)) b = b.slice(0, b.length - tail);
  const wrap = (middle: T[]) => [...s.slice(0, head), ...middle, ...s.slice(s.length - tail)];
  if (sameKeys(om, b, key)) return wrap(sm);
  if (sameKeys(sm, b, key)) return wrap(om);
  if (b.length > 0) return null;
  const middle = union([{ items: sm, side: 'server' }, { items: om, side: 'offline' }], key);
  return middle === null ? null : wrap(middle);
}

interface Group<T> { lo: number; hi: number; hunks: Hunk<T>[]; overlaps: boolean }

export function merge3<T>(base: readonly T[], server: readonly T[], offline: readonly T[], key: (item: T) => string): Piece<T>[] {
  const baseKeys = base.map(key);
  const all = [
    ...hunks(server, { base: baseKeys, side: server.map(key) }, 'server'),
    ...hunks(offline, { base: baseKeys, side: offline.map(key) }, 'offline'),
    // By start; at one start an insert comes first, so it lands before the other side's change there.
  ].sort((p, q) => (p.start - q.start) || (Number(p.end > p.start) - Number(q.end > q.start)));

  // Group hunks that overlap in the base, and hunks of the two sides that meet at an edge
  // with an item in common: that item is one change, though the two diffs hang it on
  // different base items. Others that only meet are separate changes, and both apply.
  const groups: Group<T>[] = [];
  for (const h of all) {
    const g = groups[groups.length - 1];
    const overlaps = g !== undefined && h.start < g.hi;
    if (overlaps || g?.hunks.some((o) => o.side !== h.side && o.end === h.start && share(o.items, h.items, key))) {
      g.hunks.push(h);
      g.hi = Math.max(g.hi, h.end);
      g.overlaps ||= overlaps;
    } else groups.push({ lo: h.start, hi: h.end, hunks: [h], overlaps: false });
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
    const merged = sides.size === 1 ? (sides.has('server') ? s : o) : resolve(base, g, s, o, key);
    if (merged !== null) ok(merged);
    else pieces.push({ kind: 'clash', base: base.slice(g.lo, g.hi), server: s, offline: o });
    at = g.hi;
  }
  ok(base.slice(at));
  return pieces;
}
