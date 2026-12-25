// Which words of an uncommitted page are the librarian's. A librarian edit is claimed before it
// is written (claims.ts); when its own commit was not made, the words wait in the file beside
// whatever the writer types, and this finds them there. Whole lines are credited, a paragraph
// being one where the file puts no line break, since that is how blame tells the two apart.
// A line the writer has changed since is the writer's.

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
