// What there is to choose from, a book's hub say, and in what order. Pure: choose.ts draws it. Each row
// says what it says in "Go to a note or book" (go-list.ts).
import { match } from '../hoard/names/match.ts';
import type { NameRow } from '../hoard/names/types.ts';
import { folderWords, itemOf, type Item } from './go-list.ts';

/** What is listed. */
export interface Choices {
  /** The notes there are to choose from. */
  rows: readonly NameRow[];
  /** The one that is likely meant, which stands first, and what it says in the place of its folder. */
  first: { id: string; place(folder: string): string } | null;
  /** The one that is the hub now. */
  hub: string | null;
  /** The last row, which makes a note, and where that goes. */
  make: Pick<Item, 'place'> & { words: string };
}
export interface NoteChoice extends Omit<Choices, 'rows'> {
  /** What is asked, over the field. */
  name: string;
  /** The notes, or how they are read once the list is up. */
  rows: readonly NameRow[] | Reading;
  /** What Enter does where the letters fit no note: makes one, or nothing. */
  misses: 'make' | 'nothing';
  /** What is said where there is no note, and where none has the letters; and in the foot, of Enter and of Shift+Enter. */
  words: { none: string; unmatched: string; enter: string; make: string };
}
/** Notes that are yet to be read, and what is said meanwhile. `waiting`: of an Enter before they are. */
export interface Reading {
  read(): Promise<readonly NameRow[]>;
  reading: string;
  slow: string;
  failed(why: string): string;
  waiting: string;
}

const byName = (a: NameRow, b: NameRow) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });

/** The rows for what is typed, the one that makes a note last. */
export function choicesFor({ rows, first, hub, make }: Choices, typed: string): Item[] {
  const isFirst = (row: NameRow) => row.id === first?.id;
  const found = typed.trim() ? match(rows, typed, { limit: rows.length })
    : [...rows].sort((a, b) => Number(isFirst(b)) - Number(isFirst(a)) || byName(a, b)).map((row) => ({ row, alias: null, ranges: [] }));
  return [
    ...found.map((one) => ({ ...itemOf(one, hub), ...(isFirst(one.row) && { place: first!.place(folderWords(one.row.folder)) }) })),
    { kind: 'make', id: 'make', name: make.words, ranges: [], under: '', place: make.place },
  ];
}
