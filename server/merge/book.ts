// How book.json merges where both sides changed one of the keys below. Every save touches
// these, so without rules of their own two devices could never both save a book. None of them
// can lose words: ids are unique, and the rest is bookkeeping the app works out again.
import type { Json, Rule } from './json.ts';
import { mergeLists } from './sequence.ts';

/** The server's value stands. */
const keepServer: Rule = (_base, server) => ({ value: server });

const isIds = (v: Json | undefined): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string') && new Set(v).size === v.length;

/**
 * Lists of unique ids. An id either side added is in, one either side removed is out, so no
 * chapter is ever dropped from a book by a merge. Where both sides moved ids and the moves
 * are not clearly apart, the server's order stands, and `orderDropped` says so when the
 * offline order was another. An added id follows the id it followed
 * on its own side, the server's before the offline side's at one place.
 */
export function mergeIds(base: string[], server: string[], offline: string[]): { ids: string[]; orderDropped: boolean } {
  const [b, s, o] = [base, server, offline].map((ids) => new Set(ids));
  const stays = (id: string) => b.has(id) && s.has(id) && o.has(id);
  const kept = server.filter(stays);
  const theirs = offline.filter(stays);
  const both = mergeLists(base.filter(stays), kept, theirs, (id) => id);
  const out = both ?? [...kept];
  const orderDropped = both === null && theirs.some((id, i) => id !== kept[i]);
  const placed = new Set(out);
  const place = (ids: string[], skip: ReadonlySet<string>) => {
    let at = 0;
    for (const id of ids) {
      if (placed.has(id)) { at = out.indexOf(id) + 1; continue; }
      if (b.has(id)) continue; // removed by the other side
      while (at < out.length && skip.has(out[at])) at += 1;
      out.splice(at, 0, id);
      placed.add(id);
      at += 1;
    }
  };
  place(server, new Set());
  place(offline, new Set(server.filter((id) => !b.has(id))));
  return { ids: out, orderDropped };
}

const idList = (whenEmpty: Json | undefined, ordered: boolean): Rule => (base, server, offline) => {
  const lists = [base, server, offline].map((v) => (v === undefined ? [] : v));
  if (!lists.every(isIds)) return null;
  const { ids, orderDropped } = mergeIds(lists[0], lists[1], lists[2]);
  return { value: ids.length === 0 ? whenEmpty : ids, dropped: ordered && orderDropped };
};

type Day = { start: number; end: number };
const isDay = (v: unknown): v is Day => Number.isFinite((v as Day | null)?.start) && Number.isFinite((v as Day | null)?.end);
const dayWords = (d: Day) => Math.max(0, d.end - d.start);

/** Day by day, the larger tally on the server's total: mergeDayCounts in app/saving.js. */
const days: Rule = (_base, server, offline) => {
  const isObj = (v: Json | undefined): v is { [day: string]: Json } => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!isObj(server) || !isObj(offline)) return { value: server ?? offline };
  const out = new Map<string, Json>(Object.entries(server));
  for (const [day, theirs] of Object.entries(offline)) {
    if (!isDay(theirs)) continue;
    const ours = out.get(day);
    if (!isDay(ours)) out.set(day, theirs);
    else if (dayWords(theirs) > dayWords(ours)) out.set(day, { start: ours.end - dayWords(theirs), end: ours.end });
  }
  return { value: Object.fromEntries(out) };
};

export const BOOK_RULES: ReadonlyMap<string, Rule> = new Map([
  ['modified', keepServer],
  ['lastPosition', keepServer],
  ['wordCount', keepServer],
  ['dailyCounts', days],
  ['chapterOrder', idList([], true)],
  ['removedChapters', idList(undefined, false)],
]);
