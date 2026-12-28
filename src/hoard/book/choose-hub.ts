// Which note is to be the open book's hub: one of those under projects/, asked for in a list
// like "Go to a note or book" (src/palette/choose.ts), or a new one with the book's name. What the row over the
// pages makes of the answer is hub-row.ts's.
import type { NameRow, Names } from '../names/types.ts';
import { isUnread } from '../pages/identity.ts';
import { t, why } from '../say.ts';
import { leftAlone, stayed } from '../stayed.ts';
import type { StartAsk } from '../wiki/note-start.ts';
import type { Listed } from '../wiki/tree.ts';
import { guessOf, hubName } from './hub.ts';
import type { Picked } from './hub-row.ts';
import { log } from './made.ts';

export interface ChoosePane {
  open(id: string, words: undefined, wanted: () => boolean): Promise<void>;
  readonly frame: Element;
  /** Counts the pages the writer has gone to. */
  moves(): number;
  /** The writer goes elsewhere: a note awaited has no more of what they type. */
  letGo(): unknown;
  /** Begins a note, and gives its id; null where the writer went elsewhere before it showed. */
  begin(ask: StartAsk): Promise<string | null>;
  isBegun(id: string): boolean;
}

/** The notes there are now, templates left out, with their other names. The names are told from memory, which a file gone or come just now is not in yet. */
async function notesNow(neo: NeoApiV9): Promise<NameRow[]> {
  const [listed, { rows }] = await Promise.all([neo.invoke('pages.list') as Promise<Listed[]>, neo.invoke('pages.names', {}) as Promise<Names>]);
  const known = new Map(rows.map((row) => [row.id, row]));
  return listed.filter(({ id }) => !isUnread(id)).map(({ id, title }) => known.get(id) ?? { id, title, folder: id.split('/').slice(0, -1).join('/'), aliases: [], words: null, mtime: 0 });
}

const WHY = { page: (folder: string) => t('Named in this book’s page, in {folder}', { folder }), title: (folder: string) => t('Has this book’s name, in {folder}', { folder }) };

const readPage = async (neo: NeoApiV9, id: string) => (await neo.invoke('pages.read', { id }) as { html: string } | null)?.html ?? null;

/** Whether the file of a note picked has gone, as the list may have stood open for long. One that cannot be read now is still a note, as far as is known. */
async function hasGone(neo: NeoApiV9, id: string): Promise<boolean> {
  try {
    return await readPage(neo, id) === null;
  } catch (err) {
    log(`${id}: whether it is still there was not found out as it was made the hub: ${why(err)}`);
    return false;
  }
}

/** The note picked, shown, but over no note the writer has gone on in since; null where the writer went to another book as it was looked for. */
async function showPicked(neo: NeoApiV9, pane: ChoosePane, id: string): Promise<Picked | null> {
  const bookId = neo.book()?.id;
  pane.letGo(); // from the choice on, and not once the hub is read
  const [wanted, moves] = [leftAlone(pane.frame), pane.moves()];
  const gone = await hasGone(neo, id);
  if (neo.book()?.id !== bookId) return null;
  if (gone) return { id, gone };
  if (wanted() && pane.moves() === moves) await pane.open(id, undefined, wanted);
  return { id, begun: false };
}

/** From now on, whether the writer still waits for the list. Letters typed on the row are for that, and not for other words. */
function waitsOnRow(): () => boolean {
  const row = document.querySelector('.hoard-hub');
  return stayed((e) => !!row?.contains(e.target as Node) && (e as KeyboardEvent).key !== 'Tab');
}

/** The notes to choose from, and the page the book was made from: that says which project it is of, and without it there is still the title. */
function notesAndPage(neo: NeoApiV9, book: NonNullable<ReturnType<NeoApiV9['book']>>) {
  const madeFrom = typeof book['madeFrom'] === 'string' ? book['madeFrom'] : null;
  return Promise.all([
    notesNow(neo),
    madeFrom && readPage(neo, madeFrom).catch((err: unknown) => { log(`${madeFrom}: the page the book was made from did not read, so its hub is guessed by the title: ${why(err)}`); return null; }),
  ]);
}

export const chooseHub = (neo: NeoApiV9, pane: ChoosePane) => async (read: () => void): Promise<Picked | null> => {
  const book = neo.book();
  const palette = window.NeoPalette;
  if (!book || !palette) return null;
  const waits = waitsOnRow();
  const [rows, html] = await notesAndPage(neo, book);
  read();
  // the list would take the keyboard from the words they are in by now
  if (!waits()) return { left: true };
  const title = book.title ?? '';
  const guess = guessOf({ html: html || null, title }, rows);
  const name = hubName(title, rows);
  const chosen = await palette.chooseNote({
    name: t('Choose this book’s hub'),
    rows: rows.filter(({ id }) => id.startsWith('projects/')),
    first: guess && guess.id !== book.hub ? { id: guess.id, place: WHY[guess.by] } : null,
    hub: book.hub ?? null,
    make: { words: name ? t('Make a new hub named “{name}”', { name }) : t('Make a new hub'), place: t('In Projects') },
    misses: 'make',
    words: {
      none: t('There are no notes in Projects yet. Make a new hub.'), unmatched: t('No note here has those letters. Try fewer, or make a new hub.'),
      enter: t('Choose'), make: t('Make a new hub'),
    },
  });
  if (!chosen || neo.book()?.id !== book.id) return null;
  if (chosen.id) return showPicked(neo, pane, chosen.id);
  const id = await pane.begin({ title: name, folder: 'projects', type: 'project' });
  return id ? { id, begun: pane.isBegun(id) } : null;
};
