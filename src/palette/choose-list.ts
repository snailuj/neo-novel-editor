// What choosing a book's hub lists, and in what order. Pure: choose.ts draws it. Each row says what it
// says in "Go to a note or book" (go-list.ts).
import { match } from '../hoard/names/match.ts';
import type { NameRow } from '../hoard/names/types.ts';
import { folderWords, itemOf, type Item } from './go-list.ts';

export interface NoteChoice {
  /** What is asked, over the field. */
  name: string;
  /** The notes there are to choose from. */
  rows: readonly NameRow[];
  /** The one that is likely meant, which stands first, and what it says in the place of its folder. */
  first: { id: string; place(folder: string): string } | null;
  /** The one that is the hub now. */
  hub: string | null;
  /** The last row, which makes a note, and where that goes. */
  make: Pick<Item, 'place'> & { words: string };
}

const byName = (a: NameRow, b: NameRow) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });

/** The rows for what is typed, the one that makes a note last. */
export function choicesFor({ rows, first, hub, make }: Omit<NoteChoice, 'name'>, typed: string): Item[] {
  const isFirst = (row: NameRow) => row.id === first?.id;
  const found = typed.trim() ? match(rows, typed, { limit: rows.length })
    : [...rows].sort((a, b) => Number(isFirst(b)) - Number(isFirst(a)) || byName(a, b)).map((row) => ({ row, alias: null, ranges: [] }));
  return [
    ...found.map((one) => ({ ...itemOf(one, hub), ...(isFirst(one.row) && { place: first!.place(folderWords(one.row.folder)) }) })),
    { kind: 'make', id: 'make', name: make.words, ranges: [], under: '', place: make.place },
  ];
}
