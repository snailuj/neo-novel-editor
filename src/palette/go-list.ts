// What "Go to a note or book" lists, and in what order. Pure: go-to.ts draws it. Notes and books go
// through one matcher (names/match.ts), a book as a note whose folder is its shelf, so they rank
// against each other.
import { match, type Match } from '../hoard/names/match.ts';
import type { NameRow } from '../hoard/names/types.ts';
import { isUnread } from '../hoard/pages/identity.ts';
import { t } from '../hoard/say.ts';

/** A book as NEO lists them. One with a `kind` is a page of a bound book, a cover say, and not one to write in. */
export interface Book { id: string; title: string; modified?: string; kind?: string }
export interface Shelf { name: string; bookIds?: readonly string[] }
export interface Item {
  kind: 'note' | 'book' | 'make';
  /** A note's id, and a book's with BOOK before it. */
  id: string;
  /** The name the letters were found in, which may be an old one. */
  name: string;
  ranges: [number, number][];
  /** For an old name, whose it is. */
  under: string;
  place: string;
}
export interface All {
  rows: readonly NameRow[];
  /** What goes by this name already, of which no note is made. Null while the notes are not known, when no note can be made by name. */
  owner: ((name: string) => Owner | undefined) | null;
}
/** A note by its title, a note by another name it has, or a book. */
export interface Owner { id: string; by: 'title' | 'old name' | 'book'; title: string }

// no note's id begins so, and it sorts before all of theirs: of a book and its notes by one name the book is first
export const BOOK = 'book:';
const SHOWN = 50;
/** With nothing typed there is only so much to look through. */
const LATELY = 20;
const KEPT = 50;

export const used = (ids: readonly string[], id: string): string[] => [id, ...ids.filter((other) => other !== id)].slice(0, KEPT);

/** Everything there is to go to; `key` is what makes two names one to the notes. A blank is no note: it has no row and owns no name. */
export function all(listedNotes: readonly NameRow[] | null, books: readonly Book[] | null, shelves: readonly Shelf[], key: (name: string) => string): All {
  const notes = listedNotes && listedNotes.filter(({ id }) => !isUnread(id));
  const shelfOf = new Map(shelves.flatMap(({ name, bookIds = [] }) => bookIds.map((id): [string, string] => [id, name])));
  const asRow = ({ id, title, modified = '' }: Book): NameRow => ({ id: BOOK + id, title, folder: shelfOf.get(id) ?? '', aliases: [], words: null, mtime: Date.parse(modified) || 0 });
  const booksIn = (books ?? []).filter(({ kind }) => !kind).map(asRow);
  // the last to be put in is the one that is found: a note by its title before all else
  const owners = notes && new Map([
    ...booksIn.map(({ id, title }): [string, Owner] => [key(title), { id, by: 'book', title }]),
    ...notes.flatMap(({ id, title, aliases }) => aliases.map((alias): [string, Owner] => [key(alias), { id, by: 'old name', title }])),
    ...notes.map(({ id, title }): [string, Owner] => [key(title), { id, by: 'title', title }]),
  ]);
  return { rows: [...(notes ?? []), ...booksIn], owner: owners && ((name) => owners.get(key(name))) };
}

/** "Lore / Coast", with the name of the part of the notes as their tree has it. */
export const folderWords = (folder: string) => (folder.charAt(0).toUpperCase() + folder.slice(1)).replaceAll('/', ' / ');

/** The row for what was found. `hub`: the note that is the open book's hub, if any. */
export function itemOf({ row, alias, ranges }: Match, hub: string | null): Item {
  const book = row.id.startsWith(BOOK);
  const folder = folderWords(row.folder);
  const bookPlace = row.folder ? t('Book, on {shelf}', { shelf: row.folder }) : t('Book');
  return {
    kind: book ? 'book' : 'note', id: row.id, name: alias ?? row.title, ranges,
    under: alias === null ? '' : t('Old name, in {title}', { title: row.title }), place: book ? bookPlace : row.id === hub ? t('The book’s hub, in {folder}', { folder }) : folder,
  };
}

/** The rows for what is typed. `here` is what the writer is in already, to which there is no going, but by its name; `hub`, the note that is the open book's hub. */
export function listed({ rows, owner }: All, typed: string, recent: readonly string[], here: readonly string[], hub: string | null = null): Item[] {
  const name = typed.trim();
  if (!name) {
    const others = rows.filter(({ id }) => !here.includes(id));
    return match(others.length ? others : rows, '', { recent, limit: LATELY }).map((one) => itemOf(one, hub));
  }
  const found = match(rows, name, { recent, limit: SHOWN }).map((one) => itemOf(one, hub));
  if (!owner || owner(name)) return found;
  return [...found, { kind: 'make', id: 'make', name: t('Make a new note called “{name}”', { name }), ranges: [], under: '', place: t('In Inbox') }];
}
