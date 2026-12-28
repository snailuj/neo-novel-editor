// Choosing one note of a few, a book's hub say, in the command palette's own window: the same field,
// keys and way back (window.ts), with notes for rows. What it lists is worked out here, pure, and
// chooseNote is all a caller knows, so the window under it can be another. When "Go to a note or
// book" (Ctrl+O) is here, that is over.ts's openOver, with its rows drawn as go-to.ts draws them.
//
//   it has         | letters         | Enter, a click      | Esc, outside, Close, | a dialog that
//                  |                 |                     | Ctrl+P               | comes up
//   notes, and the | the best one is | that note is chosen | nothing is chosen    | the same as Esc
//     row to make  | chosen          |                     |                      |
//   only that row  | the same        | a new one is asked  | the same             | the same
//                  |                 | for                 |                      |
import { match } from '../hoard/names/match.ts';
import type { NameRow } from '../hoard/names/types.ts';
import { t } from '../hoard/say.ts';
import type { Group } from './commands.ts';
import type { Keyed } from './keys.ts';
import { make as element } from './make.ts';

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

/** What the palette's window shows in the place of its commands (openPalette in window.ts). */
export interface Asks {
  name: string;
  /** What Enter does. */
  act: string;
  /** The rows; running one chooses it. */
  listed(typed: string): Group<Keyed>[];
  /** Said over them, where no note is among them. */
  none(typed: string): string;
  place(id: string): HTMLElement | null;
  counted(rows: number): string;
  /** The window has gone, with something chosen or not. */
  gone(): void;
}

/** What to show for a choice, and the answer to it: null where the writer leaves it. */
export function askFor(choice: NoteChoice): { asks: Asks; answer: Promise<Chosen | null> } {
  let done!: (chosen: Chosen | null) => void;
  const answer = new Promise<Chosen | null>((resolve) => { done = resolve; });
  let shown: Choice[] = [];
  const idOf = ({ id }: Choice) => id ?? 'make';
  const asks: Asks = {
    name: choice.name,
    act: t('Choose'),
    listed(typed) {
      shown = choicesFor(choice, typed);
      return [{ name: 'found', rows: shown.map((one) => ({ ranges: one.ranges, command: { id: idOf(one), words: one.words, key: null, first: null, own: false, place: '', blocked: null, run: () => { done({ id: one.id }); } } })) }];
    },
    none(typed) {
      if (shown.length > 1) return '';
      return typed.trim() ? t('No note here has those letters. Try fewer.') : t('There is no note to choose yet.');
    },
    place(id) {
      const place = shown.find((one) => idOf(one) === id)?.place;
      return place ? element('span', 'palette-place', place, { role: 'gridcell' }) : null;
    },
    counted: (rows) => t('{n} found', { n: rows - 1 }),
    // the row that was chosen is run in this same turn, once the window has gone
    gone: () => { queueMicrotask(() => { done(null); }); },
  };
  return { asks, answer };
}
