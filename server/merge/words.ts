// A three-way merge of one paragraph's words, for what a suggestion proposes: the server's
// paragraph with the offline changes put in. Unlike merge3 it always gives an answer, because
// the writer sees it before anything changes.
import { hunks, untouched, type Hunk } from '../../src/hoard/sequence.ts';

/** The server's words in the result, each with the paragraph it stands in; an offline word stands with the one before it. */
export interface Placed { word: string; owner: number; /** One of the device's own words, waiting at the start of the paragraph. */ lead?: boolean }

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Both sides' changes. Where the two changed the same words the offline ones stand, for that
 * is what the writer is asked about, but for one thing: words the offline side only took out
 * stay when the server changed them. Words both put in at one place are both kept. Much the
 * same words are the same ones, typed on or changed a little on one side, and stand once.
 */
export function mergeWords(base: readonly string[], server: readonly Placed[], offline: readonly string[]): Placed[] {
  const serverWords = server.map((p) => p.word);
  const ofServer = hunks(base, serverWords, serverWords);
  const ofOffline = hunks(base, offline, offline);
  const inServer = untouched(base.length, ofServer);
  const out: Placed[] = [];
  const fallback = server[0]?.owner ?? 0;
  const put = (words: readonly string[], owner = out[out.length - 1]?.owner ?? fallback) => { for (const word of words) out.push({ word, owner }); };

  const all = [...ofServer.map((h) => ({ h, mine: false })), ...ofOffline.map((h) => ({ h, mine: true }))].sort((p, q) => p.h.start - q.h.start || p.h.end - q.h.end);
  let at = 0;
  for (let i = 0; i < all.length;) {
    const start = all[i].h.start;
    let end = all[i].h.end;
    let j = i + 1;
    while (j < all.length && (all[j].h.start < end || (start === end && all[j].h.start === start && all[j].h.end === start))) { end = Math.max(end, all[j].h.end); j += 1; }
    const group = all.slice(i, j);
    for (; at < start; at += 1) out.push(server[inServer[at]]);
    const [theirs, mine] = [group.filter((g) => !g.mine).map((g) => g.h), group.filter((g) => g.mine).map((g) => g.h)];
    const servers = version(base, server, theirs, start, end, (k) => server[inServer[k]]);
    const offlines = version(base, offline, mine, start, end, (k) => base[k]);
    const serverSaid = servers.map((p) => p.word);
    if (mine.length === 0 || same(serverSaid, offlines)) out.push(...servers);
    else if (theirs.length === 0) put(offlines, servers[0]?.owner);
    else if (start === end) {
      const kept = untouched(serverSaid.length, hunks(serverSaid, offlines, offlines));
      const common = serverSaid.filter((_, k) => kept[k] !== -1);
      if (common.length > 0 && common.length * 4 >= 3 * Math.min(serverSaid.length, offlines.length)) out.push(...mergeWords(common, servers, offlines));
      else if (out[out.length - 1]?.lead) { put(offlines); out.push(...servers); } // they go on from the device's own
      else { out.push(...servers); put(offlines); }
    } else if (mine.every((h) => h.items.length === 0)) out.push(...servers);
    else {
      put(offlines, servers[0]?.owner);
      // They stand in for one paragraph's words, not for those the server put in the next.
      out.push(...theirs.flatMap((h) => server.slice(h.at, h.at + h.items.length)).filter((p) => p.owner !== servers[0]?.owner));
    }
    at = end;
    i = j;
  }
  for (; at < base.length; at += 1) out.push(server[inServer[at]]);
  return out;
}

/** The same for words that all stand in one paragraph. */
export const mergeWordLists = (base: readonly string[], server: readonly string[], offline: readonly string[]): string[] => (
  mergeWords(base, server.map((word) => ({ word, owner: 0 })), offline).map((p) => p.word));

/** What one side made of base words [start, end). */
function version<T>(base: readonly string[], side: readonly T[], changes: readonly Hunk<T | string>[], start: number, end: number, kept: (baseIndex: number) => T): T[] {
  const out: T[] = [];
  let at = start;
  for (const h of changes) {
    for (; at < h.start; at += 1) out.push(kept(at));
    out.push(...side.slice(h.at, h.at + h.items.length));
    at = h.end;
  }
  for (; at < end; at += 1) out.push(kept(at));
  return out;
}
