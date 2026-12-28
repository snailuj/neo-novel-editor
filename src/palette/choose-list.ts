// What choosing one note of a few lists, and in what order. Pure: choose.ts draws it.
import { match } from '../hoard/names/match.ts';
import type { NameRow } from '../hoard/names/types.ts';
import { t } from '../hoard/say.ts';

/** A note there is something to say of, in the place of its folder. */
export interface Told { id: string; why: string }

export interface NoteChoice {
  /** What is asked, over the field. */
  name: string;
  /** The notes there are to choose from. */
  rows: readonly NameRow[];
  /** The one that is likely meant, which stands first. */
  first: Told | null;
  /** The one that is chosen now. */
  now: Told | null;
  /** The words of the last row, which makes a note. */
  make: string;
}
/** What was chosen: a note, or `null` in its place for one to be made. */
export interface Chosen { id: string | null }

export interface Choice extends Chosen { words: string; ranges: [number, number][]; place: string }

/** "Projects / Town" for a note in a folder of its tree's; one in the tree's own folder says nothing, for they all are. */
const folderWords = (folder: string) => (folder.includes('/') ? (folder.charAt(0).toUpperCase() + folder.slice(1)).replaceAll('/', ' / ') : '');
const byName = (a: NameRow, b: NameRow) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });

/** The rows for what is typed, the one that makes a note last. */
export function choicesFor({ rows, first, now, make }: Omit<NoteChoice, 'name'>, typed: string): Choice[] {
  const isFirst = (row: NameRow) => Number(row.id === first?.id);
  const found = typed.trim() ? match(rows, typed, { limit: rows.length })
    : [...rows].sort((a, b) => isFirst(b) - isFirst(a) || byName(a, b)).map((row) => ({ row, alias: null, ranges: [] as [number, number][] }));
  const whyOf = (id: string) => [now, first].find((told) => told?.id === id)?.why;
  return [
    ...found.map(({ row, alias, ranges }) => ({
      id: row.id, words: alias ?? row.title, ranges, place: alias === null ? whyOf(row.id) ?? folderWords(row.folder) : t('Old name, in {title}', { title: row.title }),
    })),
    { id: null, words: make, ranges: [], place: '' },
  ];
}
