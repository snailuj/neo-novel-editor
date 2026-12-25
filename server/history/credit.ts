// Which words of an uncommitted page are the librarian's. A librarian edit is claimed before it
// is written (claims.ts); when its own commit was not made, the words wait in the file beside
// whatever the writer types, and this finds them there. Whole lines are credited, a paragraph
// being one where the file puts no line break, since that is how blame tells the two apart.
// A line the writer has changed since is the writer's.
//
// undoneText gives the page as it would be had the librarian not made the edit: that is
// committed first, as the author's, so every line the edit took out is in the history as theirs
// and hoard's check is shown the librarian's change alone. creditedText goes the other way.

/** Files longer than this many lines on a side that differ are left to the author: the table below grows with the square. */
const MOST = 4000;

/** `text` in pieces that join to it again: its lines, and the blocks of a file written without line breaks. */
export function piecesOf(text: string): string[] {
  return text.split(/(?<=\n)|(?<=<\/(?:p|div|h[1-6]|blockquote|li)>)(?!\s*\n)/i).filter((p) => p !== '');
}

interface Hunk { from: number; to: number; added: string[] }

/** For each piece of `a`, its place in `b`, or -1: a longest common subsequence. Null when they are too long to compare. */
function matches(a: readonly string[], b: readonly string[]): number[] | null {
  const at = new Array<number>(a.length).fill(-1);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) { at[start] = start; start++; }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) at[--endA] = --endB;
  const n = endA - start;
  const m = endB - start;
  if (n > MOST || m > MOST) return null;
  const width = m + 1;
  const best = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      best[i * width + j] = a[start + i] === b[start + j] ? best[(i + 1) * width + j + 1]! + 1 : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
    }
  }
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[start + i] === b[start + j]) at[start + i++] = start + j++;
    else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i++;
    else j++;
  }
  return at;
}

function hunksOf(a: readonly string[], b: readonly string[], at: readonly number[]): Hunk[] {
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && at[i] === j) { i++; j++; continue; }
    const from = i;
    while (i < a.length && at[i] === -1) i++;
    const next = i < a.length ? at[i]! : b.length;
    hunks.push({ from, to: i, added: b.slice(j, next) });
    j = next;
  }
  return hunks;
}

/** The pieces of `a` that `b` lacks, each as often as it lacks it. */
export function lost(a: string, b: string): string[] {
  const left = count(piecesOf(b));
  return piecesOf(a).filter((p) => {
    const n = left.get(p) ?? 0;
    if (n > 0) left.set(p, n - 1);
    return n === 0;
  });
}

const count = (pieces: readonly string[]) => {
  const n = new Map<string, number>();
  for (const p of pieces) n.set(p, (n.get(p) ?? 0) + 1);
  return n;
};

/**
 * `head` with the librarian's change in it, as far as `disk` still holds that change: the
 * text to commit as the librarian's before the rest of `disk` is committed as the author's.
 * `head` itself when `disk` holds none of it. `before` and `after` are the page on either side
 * of the librarian's edit; `head` may differ from `before`, where the writer had typed in the
 * page first and none of that is committed yet.
 */
export function creditedText(head: string, disk: string, claim: { before: string; after: string }): string {
  const [h, d, b, a] = [head, disk, claim.before, claim.after].map(piecesOf) as [string[], string[], string[], string[]];
  const edit = matches(b, a);
  const place = matches(b, h);
  if (!edit || !place) return head;
  const inHead = count(h);
  const inDisk = count(d);
  const inAfter = count(a);
  const of = (n: Map<string, number>, p: string) => n.get(p) ?? 0;
  const changes: Hunk[] = [];
  for (const { from, to, added } of hunksOf(b, a, edit)) {
    const removed = b.slice(from, to);
    // where the change goes in head: over the lines it replaces, or beside a neighbour
    let at: number;
    if (removed.length) {
      at = place[from]!;
      if (at === -1 || removed.some((_, n) => place[from + n] !== at + n)) continue; // never committed, or changed there
      if (removed.some((p) => of(inDisk, p) > of(inAfter, p))) continue; // still, or again, on the page
    } else if (from > 0 && place[from - 1] !== -1) at = place[from - 1]! + 1;
    else if (from < b.length && place[from] !== -1) at = place[from]!;
    else if (from === 0) at = 0;
    else if (from === b.length) at = h.length;
    else continue;
    const free = count(removed);
    const kept = added.filter((p) => {
      // on the page, and not one that was committed already
      const spare = of(inDisk, p) - of(inHead, p) + of(free, p);
      if (spare <= 0) return false;
      inDisk.set(p, of(inDisk, p) - 1);
      return true;
    });
    if (kept.some((p) => p.trim()) || !added.length) changes.push({ from: at, to: at + removed.length, added: kept });
  }
  const out = [...h];
  // from the end, so a change moves no place still to be used
  for (const c of changes.sort((x, y) => y.from - x.from || y.to - x.to)) out.splice(c.from, c.to - c.from, ...c.added);
  return out.join('');
}

/**
 * `disk` without the librarian's change, as far as it holds that change: the words the edit
 * put there are gone, the lines it took out are back in their place, and all that anyone else
 * wrote is as it was. `disk` itself when it holds none of the edit, or only what `head`, the
 * committed page, already has. `mayReturn`, for an edit known to have been on the page, says
 * whether a line it took out goes back; it is asked once for each line that would.
 */
export function undoneText(disk: string, head: string, claim: { before: string; after: string }, mayReturn?: (piece: string) => boolean): string {
  const [d, b, a] = [disk, claim.before, claim.after].map(piecesOf) as [string[], string[], string[]];
  const edit = matches(b, a);
  const place = matches(a, d);
  if (!edit || !place) return disk;
  const [inDisk, inHead, inAfter] = [count(d), count(piecesOf(head)), count(a)];
  const of = (n: Map<string, number>, p: string) => n.get(p) ?? 0;
  const aligned = new Set(place);
  const taken = new Set<number>();
  const back: { at: number; pieces: string[]; sure: boolean }[] = [];
  let start = 0; // where the hunk begins in `after`
  let past = 0;
  for (const { from, to, added } of hunksOf(b, a, edit)) {
    start += from - past;
    past = to;
    const removed = b.slice(from, to);
    const free = count(removed);
    const gone: number[] = [];
    added.forEach((p, n) => {
      // on the page, and not one that was committed already
      if (of(inDisk, p) - of(inHead, p) + of(free, p) <= 0) return;
      let at = place[start + n]!;
      if (at === -1 || taken.has(at)) at = d.findIndex((q, i) => q === p && !aligned.has(i) && !taken.has(i));
      if (at === -1) return;
      taken.add(at);
      gone.push(at);
      inDisk.set(p, of(inDisk, p) - 1);
    });
    const landed = gone.some((at) => d[at]!.trim());
    if (!landed) for (const at of gone) taken.delete(at);
    const undo = landed || !added.some((p) => p.trim());
    const missing = undo ? removed.filter((p) => of(inDisk, p) <= of(inAfter, p) && (mayReturn?.(p) ?? true)) : [];
    if (missing.length) {
      // beside the nearest line of `after` that is still on the page, above it or below it
      const end = start + added.length;
      let near = start - 1;
      while (near >= 0 && place[near] === -1) near--;
      let next = end;
      while (next < a.length && place[next] === -1) next++;
      const below = next < a.length && (near < 0 || next - end < start - 1 - near);
      // a line the page and the history both lack may never have been sent: only the rest of the edit tells
      back.push({ at: landed ? Math.min(...gone) : below ? place[next]! : near < 0 ? 0 : place[near]! + 1, pieces: missing, sure: landed || mayReturn !== undefined || missing.some((p) => of(inHead, p) > of(inDisk, p)) });
    }
    start += added.length;
  }
  if (!taken.size && !back.some((x) => x.sure)) return disk;
  const out: string[] = [];
  for (let i = 0; i <= d.length; i++) {
    for (const x of back) if (x.at === i) out.push(...x.pieces);
    if (i < d.length && !taken.has(i)) out.push(d[i]!);
  }
  return out.join('');
}
