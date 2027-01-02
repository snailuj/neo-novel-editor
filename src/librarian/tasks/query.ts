// Reading what the two task notes hold: which tasks there are, which of them answer to a
// filter, in what order, and what day it is where the writer is. Pure.
import type { Doc, Item } from './parse.ts';
import { walk } from './parse.ts';

export type Which = 'tasks' | 'done';

/** A task, the items it hangs under, and the note it is in. */
export interface Entry { item: Item; above: readonly Item[]; note: Which }

/** Words as they are compared: one case, one space. */
export const foldWords = (words: string): string => words.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();

const tokens = (words: string): string[] => foldWords(words).match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether every word of `query` is a word of `words`. */
export function holdsWords(words: string, query: string): boolean {
  const held = new Set(tokens(words));
  const asked = tokens(query);
  return asked.length > 0 && asked.every((word) => held.has(word));
}

/** Every task of one note, a parent before those under it. */
export function entriesOf(doc: Doc, note: Which): Entry[] {
  return [...walk(doc.items)].filter(([item]) => item.task).map(([item, above]) => ({ item, above, note }));
}

const retired = ({ item }: Entry): boolean => !!item.tail?.dates.retired;
export const isOpen = (entry: Entry): boolean => entry.note === 'tasks' && !entry.item.ticked && !retired(entry);
export const isDone = (entry: Entry): boolean => entry.item.ticked && !retired(entry);

// ---- dates ----------------------------------------------------------------------------------

/** The day it is in `zone` at `now`, as YYYY-MM-DD. Throws RangeError for a zone there is none of. */
export function todayIn(zone: string, now: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

const DAY_MS = 86_400_000;
const dayAt = (time: number): string => new Date(time).toISOString().slice(0, 10);

/** The date a value names (YYYY-MM-DD, today or yesterday), or null. */
export function readDate(given: string, today: string): string | null {
  if (given === 'today') return today;
  if (given === 'yesterday') return dayAt(Date.parse(today) - DAY_MS);
  const time = /^\d{4}-\d\d-\d\d$/.test(given) ? Date.parse(given) : Number.NaN;
  // the 30th of February reads as a day of March
  return !Number.isNaN(time) && dayAt(time) === given ? given : null;
}

// ---- filters --------------------------------------------------------------------------------

export interface Filter {
  added?: string;
  dueBy?: string;
  /** Today, to keep what was due before it. */
  overdue?: string;
  plannedBefore?: string;
  doneSince?: string;
  heading?: string;
  role?: string;
}

type Test = (entry: Entry, value: string) => boolean;
const dates = ({ item }: Entry) => item.tail?.dates ?? {};
const before = (date: string | undefined, day: string): boolean => !!date && date < day;

const TESTS: Record<keyof Filter, Test> = {
  added: (e, day) => dates(e).added === day,
  dueBy: (e, day) => !!dates(e).due && dates(e).due! <= day,
  overdue: (e, today) => before(dates(e).due, today),
  plannedBefore: (e, day) => !e.item.ticked && before(dates(e).planned, day),
  doneSince: (e, day) => !!dates(e).done && dates(e).done! >= day,
  heading: (e, heading) => foldWords(e.item.heading) === foldWords(heading),
  role: (e, role) => !!e.item.tail?.roles.some((r) => r.toLowerCase() === role.toLowerCase()),
};

/** The first `oldest` by the day added, one with no day first, file order among equals. */
const byAge = (entries: Entry[], oldest: number): Entry[] =>
  entries.toSorted((a, b) => (dates(a).added ?? '').localeCompare(dates(b).added ?? '')).slice(0, oldest);

/** The open tasks, or with `doneSince` the done ones, that answer to every filter. */
export function select(entries: readonly Entry[], filter: Filter, { oldest, limit }: { oldest?: number; limit?: number } = {}): Entry[] {
  const asked = Object.entries(filter) as [keyof Filter, string][];
  const kept = entries.filter((e) => (filter.doneSince ? isDone(e) : isOpen(e)) && asked.every(([name, value]) => TESTS[name](e, value)));
  return (oldest === undefined ? kept : byAge(kept, oldest)).slice(0, limit);
}

/** One line of a listing: a task, how deep it sits, and whether it is there only for what hangs under it. */
export interface Row extends Entry { depth: number; context: boolean }

/** The selected tasks in their order, each under the tasks it hangs under. */
export function outline(selected: readonly Entry[]): Row[] {
  const wanted = new Set(selected.map((e) => e.item));
  const shown = new Set<Item>();
  const rows: Row[] = [];
  let open: Item[] = [];
  for (const entry of selected) {
    if (shown.has(entry.item)) continue;
    const above = entry.above.filter((a) => a.task);
    const path = [...above, entry.item];
    let same = 0;
    while (same < above.length && open[same] === above[same]) same++;
    for (let depth = same; depth < path.length; depth++) {
      const item = path[depth]!;
      rows.push({ item, note: entry.note, above: above.slice(0, depth), depth, context: !wanted.has(item) });
      shown.add(item);
    }
    open = path;
  }
  return rows;
}
