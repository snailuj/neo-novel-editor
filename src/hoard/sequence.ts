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

/** An offline change left out of the merge: base items [start, end) became `items`. `near` holds the server hunks it touches. */
export interface Clash<T> extends Hunk<T> { near: Hunk<T>[] }
export interface Merge3<T> {
  /** The server's list with every offline change that stands clear of the server's. */
  merged: T[];
  /** Where each base item stands in `merged`, or -1. */
  place: number[];
  /** Where each server item stands in `merged`: they all do, but for those a clear offline change took out (-1). */
  placeOfServer: number[];
  /** The same for each offline item: -1 for one in a clash, or that the server took out. */
  placeOfOffline: number[];
  /** The server's changes. */
  hunks: Hunk<T>[];
  clashes: Clash<T>[];
}
export interface Merge3Options<T> {
  /** When two items say the same; `key` when absent. */
  text?: (item: T) => string;
  /** Server items no offline change may go into, by index. */
  held?: ReadonlySet<number>;
  /** Pairs [base index, offline index] of items that are one item, edited: like a move, they go in or clash together. */
  kin?: ReadonlyArray<readonly [number, number]>;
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
 * Splits the offline changes in those that go in and those that clash. The server's changes
 * always stand. An offline change goes in only when an unchanged base item stands between it
 * and every server change, and no item it adds or takes out is one the server also added or
 * took out: a diff cannot say which copy each side meant, and an item both sides added or
 * moved would stand twice. What it takes out in one place and adds in another is one move, so
 * the two go in or clash together. `key` says when two items are the same item.
 */
export function merge3<T>(base: readonly T[], server: readonly T[], offline: readonly T[], key: (item: T) => string, { text = key, held = new Set(), kin = [] }: Merge3Options<T> = {}): Merge3<T> {
  const baseKeys = base.map(key);
  const ofServer = hunks(baseKeys, server, server.map(key));
  const ofOffline = hunks(baseKeys, offline, offline.map(key));
  const out = (h: Hunk<T>) => base.slice(h.start, h.end).map(text);
  const added = (h: Hunk<T>) => h.items.map(text);

  // Both lists of hunks are in order and apart, so the ones that touch are found in one pass.
  const near = new Map<Hunk<T>, Hunk<T>[]>();
  let first = 0;
  for (const h of ofOffline) {
    while (first < ofServer.length && ofServer[first].end < h.start) first += 1;
    const touching: Hunk<T>[] = [];
    for (let i = first; i < ofServer.length && ofServer[i].start <= h.end; i += 1) touching.push(ofServer[i]);
    near.set(h, touching);
  }
  const inServer = untouched(base.length, ofServer);
  const isHeld = (h: Hunk<T>) => { for (let i = h.start; i < h.end; i += 1) if (held.has(inServer[i])) return true; return false; };

  const serverChanged = new Set(ofServer.flatMap((h) => [...out(h), ...added(h)]));
  const clashing = new Set(ofOffline.filter((h) => near.get(h)!.length > 0 || isHeld(h) || [...out(h), ...added(h)].some((t) => serverChanged.has(t))));
  // The rest of a move follows the part that clashes, and may be part of another move.
  const outOf = new Map<string, Hunk<T>[]>();
  const addedBy = new Map<string, Hunk<T>[]>();
  const together = new Map<Hunk<T>, Hunk<T>[]>();
  const note = <K>(map: Map<K, Hunk<T>[]>, k: K, h: Hunk<T>) => { const list = map.get(k); if (list) list.push(h); else map.set(k, [h]); };
  for (const h of ofOffline) { for (const t of out(h)) note(outOf, t, h); for (const t of added(h)) note(addedBy, t, h); }
  if (kin.length > 0) {
    const tookOut = new Map<number, Hunk<T>>();
    const putIn = new Map<number, Hunk<T>>();
    for (const h of ofOffline) { for (let i = h.start; i < h.end; i += 1) tookOut.set(i, h); h.items.forEach((_, k) => putIn.set(h.at + k, h)); }
    for (const [b, o] of kin) {
      const [from, to] = [tookOut.get(b), putIn.get(o)];
      if (from && to && from !== to) { note(together, from, to); note(together, to, from); }
    }
  }
  for (const h of clashing) { // a Set grows while it is walked
    for (const t of out(h)) for (const other of addedBy.get(t) ?? []) clashing.add(other);
    for (const t of added(h)) for (const other of outOf.get(t) ?? []) clashing.add(other);
    for (const other of together.get(h) ?? []) clashing.add(other);
  }

  const merged: T[] = [];
  const place = new Array<number>(base.length).fill(-1);
  const placeOfServer = new Array<number>(server.length).fill(-1);
  const placeOfOffline = new Array<number>(offline.length).fill(-1);
  let at = 0; // in base
  let atServer = 0;
  const keepUntil = (end: number) => { for (; at < end; at += 1, atServer += 1) { place[at] = merged.length; placeOfServer[atServer] = merged.length; merged.push(base[at]); } };
  const isServers = new Set(ofServer);
  for (const h of [...ofServer, ...ofOffline.filter((o) => !clashing.has(o))].sort((p, q) => p.start - q.start || p.end - q.end)) {
    keepUntil(h.start);
    if (isServers.has(h)) for (const item of h.items) { placeOfServer[atServer] = merged.length; atServer += 1; merged.push(item); }
    else { h.items.forEach((item, k) => { placeOfOffline[h.at + k] = merged.length; merged.push(item); }); atServer += h.end - h.start; }
    at = h.end;
  }
  keepUntil(base.length);
  untouched(base.length, ofOffline).forEach((o, b) => { if (o !== -1) placeOfOffline[o] = place[b]; });
  const clashes = ofOffline.filter((h) => clashing.has(h)).map((h) => ({ ...h, near: near.get(h)! }));
  return { merged, place, placeOfServer, placeOfOffline, hunks: ofServer, clashes };
}

/** Both sides' changes to `base` in one list, or null when any of them clash (see merge3). */
export function mergeLists<T>(base: readonly T[], server: readonly T[], offline: readonly T[], key: (item: T) => string): T[] | null {
  const { merged, clashes } = merge3(base, server, offline, key);
  return clashes.length > 0 ? null : merged;
}
