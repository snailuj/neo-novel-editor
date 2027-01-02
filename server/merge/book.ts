// How book.json merges where both sides changed one of the keys below. Every save touches
// these, so without rules of their own two devices could never both save a book. None of them
// can lose words: ids are unique, and the rest is bookkeeping the app works out again.
import { mergeIds } from './ids.ts';
import type { Json, Rule } from './json.ts';

/** The server's value stands. */
const keepServer: Rule = (_base, server) => ({ value: server });

const isIds = (v: Json | undefined): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

const idList = (whenEmpty: Json | undefined, ordered: boolean): Rule => (base, server, offline) => {
  const lists = [base, server, offline].map((v) => (v === undefined ? [] : v));
  if (!lists.every(isIds)) return null;
  const { ids, orderDropped } = mergeIds(...(lists.map((l) => [...new Set(l)]) as [string[], string[], string[]]));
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
