// A three-way merge of two lists that both started from one base list. It is narrow on
// purpose: an offline change goes in only where there is one possible answer, and every other
// is handed back as a clash, for the caller to keep in another way or to refuse the write.
// Each side's changes are found as hunks against the base (Myers' diff). The server merges
// with it, and the window finds which words of a suggestion differ from the page.

/** Base items [start, end) become `items`, which stand at `at` in the changed list. An insert has start === end. */
export interface Hunk<T> { start: number; end: number; items: T[]; at: number }

/** Past this many edits the two lists are treated as one change: a diff that long is a rewrite. */
const MAX_EDITS = 2000;

/** The runs where `side` differs from `base`. */
export function hunks<T>(base: readonly string[], side: readonly T[], keys: readonly string[]): Hunk<T>[] {
  const out: Hunk<T>[] = [];
  let bi = 0;
  let si = 0;
  for (const [mb, ms] of [...matches(base, keys), [base.length, keys.length]]) {
    if (mb > bi || ms > si) out.push({ start: bi, end: mb, items: side.slice(si, ms), at: si });
    bi = mb + 1;
    si = ms + 1;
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

/** The index in the changed list of each base item no hunk touched, or -1. */
export function untouched<T>(length: number, changes: readonly Hunk<T>[]): number[] {
  const out = new Array<number>(length).fill(-1);
  let at = 0;
  let shift = 0;
  for (const h of [...changes, { start: length, end: length, items: [] as T[], at: 0 }]) {
    for (; at < h.start; at += 1) out[at] = at + shift;
    at = h.end;
    shift += h.items.length - (h.end - h.start);
  }
  return out;
}

/**
 * Both sides' changes to `base` in one list, or null when any of them clash. An offline
 * change goes in only when an unchanged base item stands between it and every server change,
 * and no item it adds or takes out is one the server also added or took out: a diff cannot
 * say which copy each side meant, and an item both sides added or moved would stand twice.
 */
export function mergeLists<T>(base: readonly T[], server: readonly T[], offline: readonly T[], key: (item: T) => string): T[] | null {
  const baseKeys = base.map(key);
  const ofServer = hunks(baseKeys, server, server.map(key));
  const ofOffline = hunks(baseKeys, offline, offline.map(key));
  const changed = (h: Hunk<T>) => [...baseKeys.slice(h.start, h.end), ...h.items.map(key)];
  const serverChanged = new Set(ofServer.flatMap(changed));
  // Both lists of hunks are in order and apart, so the ones that touch are found in one pass.
  let first = 0;
  for (const h of ofOffline) {
    while (first < ofServer.length && ofServer[first].end < h.start) first += 1;
    if (first < ofServer.length && ofServer[first].start <= h.end) return null;
    if (changed(h).some((k) => serverChanged.has(k))) return null;
  }
  const merged: T[] = [];
  let at = 0;
  for (const h of [...ofServer, ...ofOffline].sort((p, q) => p.start - q.start)) {
    merged.push(...base.slice(at, h.start), ...h.items);
    at = h.end;
  }
  return [...merged, ...base.slice(at)];
}
