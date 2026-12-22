// A three-way merge of two lists that both started from one base list. It is narrow on
// purpose: it merges only what has one possible answer, and gives null for the rest, so the
// caller can refuse the write and the writer's copy stays whole. Each side's changes are
// found as hunks against the base (Myers' diff).

/** Base items [start, end) become `items`. An insert has start === end. */
interface Hunk<T> { start: number; end: number; items: T[]; side: 'server' | 'offline' }

/** Past this many edits the two lists are treated as one change: a diff that long is a rewrite. */
const MAX_EDITS = 2000;

/** The runs where `side` differs from `base`. */
function hunks<T>(base: readonly string[], side: readonly T[], keys: readonly string[], tag: Hunk<T>['side']): Hunk<T>[] {
  const out: Hunk<T>[] = [];
  let bi = 0;
  let si = 0;
  for (const [mb, ms] of [...matches(base, keys), [base.length, keys.length]]) {
    if (mb > bi || ms > si) out.push({ start: bi, end: mb, items: side.slice(si, ms), side: tag });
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

/**
 * Both sides' changes to `base` in one list, or null when they cannot be merged safely:
 * - an unchanged base item must stand between a change of one side and a change of the other;
 * - no changed item may be a repeat, in the base, either side or the result. Where an item
 *   repeats, a diff cannot say which copy changed, and an item that would stand twice in the
 *   result was added or moved by both sides.
 * `key` says when two items are the same item, `text` when one repeats another.
 */
export function mergeLists<T>(base: readonly T[], server: readonly T[], offline: readonly T[], key: (item: T) => string, text = key): T[] | null {
  const baseKeys = base.map(key);
  const ofServer = hunks(baseKeys, server, server.map(key), 'server');
  const ofOffline = hunks(baseKeys, offline, offline.map(key), 'offline');
  if (ofOffline.length === 0) return [...server];
  if (ofServer.length === 0) return [...offline];

  // One side's own hunks never touch each other, so only neighbours need comparing.
  const all = [...ofServer, ...ofOffline].sort((p, q) => p.start - q.start || p.end - q.end);
  const merged: T[] = [];
  const changed = new Set<string>();
  let at = 0;
  for (const [i, h] of all.entries()) {
    if (i > 0 && h.start <= all[i - 1].end) return null;
    merged.push(...base.slice(at, h.start), ...h.items);
    for (const item of [...base.slice(h.start, h.end), ...h.items]) changed.add(text(item));
    at = h.end;
  }
  merged.push(...base.slice(at));

  for (const list of [base, server, offline, merged]) {
    const seen = new Set<string>();
    for (const item of list) {
      const t = text(item);
      if (seen.has(t) && changed.has(t)) return null;
      seen.add(t);
    }
  }
  return merged;
}
