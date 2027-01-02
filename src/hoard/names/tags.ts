// The tags notes have, a row for each that a search tells from the others: it folds capitals,
// accents, '-', '_' and spaces, so spellings that differ in those alone are one tag. What is the same
// is asked of the search's own folding, so the number of a row is the number of notes a press of it
// finds. Pure.
import { keyOf, needleOf } from '../search/query.ts';
import type { TagUse } from './types.ts';

/** `notes`: the properties of each note, by name. A note counts once for a tag, however often and in however many spellings it has it. */
export function countTags(notes: Iterable<Record<string, string[]>>): TagUse[] {
  const found = new Map<string, { count: number; spellings: Map<string, number> }>();
  for (const values of notes) {
    const written = Object.entries(values).flatMap(([name, tags]) => (keyOf(name) === 'tags' ? tags : []));
    const spellings = new Set(written.map((tag) => tag.trim().replace(/\s+/g, ' ')));
    for (const [tag, ways] of Map.groupBy(spellings, needleOf)) {
      if (!tag) continue; // a blank, or a '-' alone, names nothing
      const row = found.get(tag) ?? { count: 0, spellings: new Map<string, number>() };
      found.set(tag, row);
      row.count++;
      for (const way of ways) row.spellings.set(way, (row.spellings.get(way) ?? 0) + 1);
    }
  }
  const mostUsed = (spellings: Map<string, number>) => [...spellings].sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1))[0]![0];
  return [...found.values()].map(({ count, spellings }) => ({ value: mostUsed(spellings), count }));
}
