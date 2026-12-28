// Go to a note or book: Ctrl+O (Cmd+O on a Mac) lists the notes and books by name, and a few letters
// and Enter open one. How it stands over the page, and goes away again, is over.ts; what it lists, and
// in what order, is go-list.ts. The notes are the hoard's, which hands them in (hoard/wiki/go-to.ts).
//
//   it has          | letters       | Enter, a click   | Shift+Enter     | Try again    | the notes or books come
//   nothing yet:    | are kept      | waits, and says  | the same, to    | not there    | the list; an Enter that waited
//     "Reading…"    |               | so (1)           | make a note (4) |              | opens the best match (2)
//   a list, all     | the best one  | opens it; the    | makes the note, | not there    | the same row stays chosen (3);
//     known         | is chosen     | last row makes   | from any row    |              | a note that waited is made
//                   |               | the note (4)     | (4)             |              |
//   a list, a part  | the same, of  | the same; no row | as above for    | that part is | the same; what was wrong is
//     slow or not   | what is there | makes a note     | the part that   | read again   | no more said
//     read          |               | without both     | is there        |              |
//   no row          | the same      | nothing: a line  | makes the note  | the same     | the same
//                   |               | says why         |                 |              |
//
//   Letters typed while a note waits to be made are the note's (kept-words.ts), as they are after. Let go
//   of, they are kept for a note made after all, and the foot says so; with none made, they are shown.
//
//   Closed, and Ctrl+O, Esc, a press outside, Close and a dialog that comes up are over.ts's, the same
//   as for the palette. Repeats do nothing more: Enter twice waits once, and the first click of two acts.
//
//   (1) letters typed after it, a failure and Esc all let go of it.
//   (2) never the row that makes a note: that is chosen with the list in sight.
//   (3) the list from last time is there at once, and both are read each time. The notes are asked for
//       once more a second later, for they answer from memory and then look at the disk.
//   (4) once both have been read again: it waits for them, and says so. A name that is an old name of a
//       note, or a book's, makes none: that one's row is chosen, and the foot says why. A note's own
//       name opens it. A letter of the name taken away, another row chosen and a failure let go of it.
//
//   Made, a note has the keyboard, and what was typed since (hoard/wiki/new-note.ts). One that does not
//   show puts the writer back where they were, and says why.
import type { NamesAnswer, NameRow } from '../hoard/names/types.ts';
import { t, why } from '../hoard/say.ts';
import { sayingWhenSlow } from '../hoard/slow.ts';
import { withKeys } from './commands.ts';
import { all, BOOK, listed, used, type All, type Book, type Item, type Shelf } from './go-list.ts';
import { keepWords, type Kept } from './kept-words.ts';
import { plain } from './keys.ts';
import { make } from './make.ts';
import { failed, hush, openOver, toast, type Frame, type Opener } from './over.ts';
import { MAC } from './sources.ts';

/** What the hoard does for the notes. */
export interface Notes {
  /** The name of every note; none where `since` still holds. */
  names(since: number | undefined): Promise<NamesAnswer>;
  /** What makes two names one. */
  key(name: string): string;
  /** The note in sight, if one is. */
  shown(): string | null;
  open(id: string): unknown;
  /** The writer goes to a book: no letter from now on is for a note awaited. `back`: they are put back where they were before that, as the book is there. */
  leave(back: boolean): void;
  /** Makes one, with what is typed from now on after what is `kept` for it, and tells the writer what comes of it. */
  start(title: string, kept: Kept): Promise<void>;
}
/** What the hoard says of them. */
export interface Went { note(id: string): void; book(id: string): void; renamed(from: string, to: string): void }

/** NEO's own (app/core.js, app/saving.js). */
declare let library: { shelves?: Shelf[] } | null;
declare let book: { id: string; hub?: string } | null;
declare function openForPlugin(id: string): Promise<boolean>;
const app = window as unknown as { neo: { listBooks(): Promise<Book[]>; plugins?: { id: string }[]; logError?(text: string): void } };
const shelves = () => (typeof library === 'undefined' ? null : library?.shelves) ?? [];

const LATELY = 'neo.goto.lately';
const LOOK_AGAIN = 1000;
export const GO_KEY = 'CmdOrCtrl+O';

// ---- what was used lately, on this computer -----------------------------------------------
function readUsed(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(LATELY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((id) => typeof id === 'string') : [];
  } catch (err) {
    console.warn('go to: what was used lately did not read', err);
    return [];
  }
}
function keepUsed(ids: string[]) {
  try {
    localStorage.setItem(LATELY, JSON.stringify(ids));
  } catch (err) {
    console.warn('go to: what was used lately was not kept', err);
  }
}
function went(id: string) {
  const had = readUsed();
  if (had[0] !== id) keepUsed(used(had, id));
}

// ---- the notes and the books, kept from one time to the next ----------------------------------
interface Asked<T> {
  /** What was read last, whatever has come of a later read. */
  had: T | null;
  state: 'reading' | 'slow' | 'failed' | 'known';
  why: string;
  read(): Promise<void>;
}
/** An open dialog, told that there is something new. */
let changed = () => {};
function asked<T>(what: string, ask: (had: T | null) => Promise<T>): Asked<T> {
  let turn = 0;
  const now: Asked<T> = {
    had: null, state: 'reading', why: '',
    async read() {
      const mine = ++turn; // one that is out may never answer
      now.state = 'reading';
      try {
        const got = await sayingWhenSlow(ask(now.had), () => { if (mine === turn) { now.state = 'slow'; changed(); } });
        if (mine !== turn) return;
        [now.had, now.state] = [got, 'known'];
      } catch (err) {
        if (mine !== turn) return;
        [now.state, now.why] = ['failed', why(err)];
        app.neo.logError?.(`go to: the ${what} did not load: ${err instanceof Error ? err.stack : String(err)}`);
      }
      changed();
    },
  };
  return now;
}

let hand: (notes: Notes) => void;
const handed = new Promise<Notes>((resolve) => { hand = resolve; });
let source: Notes | null = null;
/** Whether there are notes at all: the hoard is here, though it may be starting still. */
const noted = () => !!source || !!app.neo.plugins?.some(({ id }) => id === 'hoard');

const notes = asked<{ revision: number; rows: readonly NameRow[] }>('notes', async (had) => {
  const { revision, rows = had?.rows ?? [] } = await (await handed).names(had?.revision);
  return { revision, rows };
});
const books = asked<Book[]>('books', async () => {
  const got = await app.neo.listBooks();
  // NEO logs a library that can't be read, and answers with no books
  if (!got.length && shelves().some(({ bookIds }) => bookIds?.length)) throw new Error(t('the library could not be read'));
  return got;
});

async function openBook(id: string) {
  source?.leave(book?.id === id);
  if (!await openForPlugin(id) && !book) throw new Error(t('the book could not be read'));
}

// ---- the dialog -----------------------------------------------------------------------------
const svg = (path: string) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICONS = {
  note: svg('<path d="M9.5 1.8H4.2v12.4h7.6V4.1z"/><path d="M9.3 2v2.4h2.4"/>'),
  book: svg('<path d="M12.8 11.2V1.8H4.6a1.4 1.4 0 0 0-1.4 1.4v9.6"/><path d="M12.8 11.2H4.6a1.5 1.5 0 0 0 0 3h8.2z"/>'),
  make: svg('<path d="M8 3v10M3 8h10"/>'),
};

/** `of`: what the ids of the dialog's parts begin with. */
export function drawItem({ kind, name, ranges, under, place }: Item, index: number, of = 'go'): HTMLElement {
  const el = make('div', `palette-row go-row go-${kind}`, '', { id: `${of}-row-${index}`, role: 'option', 'aria-selected': 'false' });
  const icon = make('span', 'go-icon');
  icon.innerHTML = ICONS[kind];
  const words = make('span', 'palette-words');
  let at = 0;
  for (const [from, to] of ranges) {
    words.append(name.slice(at, from), make('b', '', name.slice(from, to)));
    at = to;
  }
  words.append(name.slice(at));
  if (under) words.append(' ', make('small', '', under));
  el.append(icon, words, ' ', make('span', 'palette-place', place));
  return el;
}

/** The rows by the head they stand under: with nothing typed, those used lately and then those only changed. */
function groupsOf(items: readonly Item[], typed: boolean, recent: readonly string[]): [string, readonly Item[]][] {
  if (typed) return [['', items]];
  const isUsed = ({ id }: Item) => recent.includes(id);
  return [[t('Used lately'), items.filter(isUsed)], [t('Changed lately'), items.filter((item) => !isUsed(item))]];
}
function drawList(items: readonly Item[], typed: boolean, recent: readonly string[]): HTMLElement[] {
  return groupsOf(items, typed, recent).filter(([, rows]) => rows.length).map(([name, rows]) => {
    const group = make('div', 'palette-group', '', { role: 'group', 'aria-label': name || t('Notes and books') });
    if (name) group.append(make('div', 'palette-head', name, { 'aria-hidden': 'true' }));
    group.append(...rows.map((item) => drawItem(item, items.indexOf(item))));
    return group;
  });
}

/** What went wrong, or is slow, with either; '' where neither is. */
function trouble(): string {
  const said = [
    noted() && notes.state === 'failed' && t('The notes did not load: {why}.', { why: notes.why }),
    books.state === 'failed' && t('The books did not load: {why}.', { why: books.why }),
    noted() && notes.state === 'slow' && t('Reading the notes is taking a while.'),
    books.state === 'slow' && t('Reading the books is taking a while.'),
  ].filter(Boolean);
  return said.join(' ');
}
/** Why there is no row to open, with the notes and the books read. */
function none(typed: boolean): string {
  if (!noted()) return typed ? t('No book has those letters. Try fewer.') : t('There are no books yet.');
  return typed ? t('No note or book has those letters. Try fewer, or make a note.') : t('There are no notes or books yet. Type a name to make a note.');
}

function goList({ field, list, chosen, choose, hint, say, readLater, close }: Frame) {
  const recent = readUsed();
  const now = typeof book === 'undefined' ? null : book;
  const here = [source?.shown() ?? '', now ? BOOK + now.id : ''];
  let everything: All = { rows: [], owner: null };
  let items: Item[] = [];
  /** What waits for a read: the best match to open, or a note to make, asked for on this row. */
  let waits: { for: 'open' | 'make'; at?: string } | null = null;
  /** What was typed for a note since it was asked for. */
  let kept = keepWords();
  let looksAgain: ReturnType<typeof setTimeout> | undefined;

  const tell = make('div', 'go-tell');
  const told = make('p', '', '', { role: 'status' });
  const again = make('button', '', t('Try again'), { type: 'button' });
  tell.append(told, again);
  list.before(tell);

  const parts = () => (noted() ? [notes, books] : [books]);
  const fresh = () => parts().every(({ state }) => state === 'known');
  const ready = () => parts().every(({ had, state }) => had || state === 'failed' || state === 'slow');

  function sayState() {
    const wrong = trouble();
    const some = ready() && items.some(({ kind }) => kind !== 'make');
    const text = wrong || (some ? '' : fresh() ? none(!!field.value.trim()) : t('Reading the notes and books…'));
    if (again.matches(':focus') && !wrong) field.focus({ preventScroll: true }); // the button goes
    again.hidden = !wrong;
    tell.hidden = !text;
    if (told.textContent === text) return;
    told.setAttribute('role', parts().some(({ state }) => state === 'failed') ? 'alert' : 'status');
    told.textContent = text;
  }

  /** `stay`: nothing was typed, so the same row stays chosen, and a list that is the same is left alone. */
  function draw(stay = false) {
    const before = items;
    const at = before[chosen()]?.id;
    items = ready() ? listed(everything, field.value, recent, here, now?.hub ?? null) : [];
    if (!stay || JSON.stringify(items) !== JSON.stringify(before)) {
      list.replaceChildren(...drawList(items, !!field.value.trim(), recent));
      choose(stay ? Math.max(0, items.findIndex(({ id }) => id === at)) : 0);
    }
    sayState();
    readLater(() => (items.length ? t('{n} found', { n: items.filter(({ kind }) => kind !== 'make').length }) : ''));
  }

  function took() {
    everything = all(noted() ? notes.had?.rows ?? null : null, books.had, shelves(), source?.key ?? String);
    const on = items[chosen()]?.id;
    draw(true);
    if (waits && on === undefined) waits.at = items[chosen()]?.id; // asked for before there were rows
    if (waits?.for === 'open' && ready()) {
      letGo();
      const best = items[chosen()];
      if (best?.kind !== 'make' && parts().every(({ had }) => had)) pick(best);
    } else if (waits?.for === 'make') {
      if (parts().some(({ state }) => state === 'failed') || (on !== undefined && on !== waits.at)) letGo();
      else if (fresh()) { letGo(); startNote(); }
    }
  }
  const leftOver = () => { const words = kept.field.value.trim(); return words && t('Kept for the note: “{words}”.', { words }); };
  function letGo() {
    waits = null;
    choose(chosen());
  }

  function leave(id: string, go: () => unknown) {
    close();
    hush(['Enter']);
    (async () => { await go(); })().catch((err: unknown) => { failed(id, t('Go to a note or book'), err, 'go to'); });
  }
  /** Makes a note of the name typed, once it is known that nothing else goes by it. */
  function startNote() {
    const title = field.value.trim();
    if (!noted() || notes.state === 'failed') { say(t('No note can be made till the notes are read.')); return; }
    if (books.state === 'failed') { say(t('No note can be made till the books are read.')); return; }
    if (!fresh()) {
      waits = { for: 'make', at: items[chosen()]?.id };
      choose(chosen());
      return;
    }
    const owner = title ? everything.owner!(title) : undefined;
    if (!owner || owner.by === 'title') {
      const words = kept;
      kept = keepWords();
      leave('a new note', () => source!.start(title, words));
      return;
    }
    choose(Math.max(0, items.findIndex(({ id }) => id === owner.id)));
    const said = owner.by === 'book' ? t('There is a book called “{name}”. Enter opens it.', { name: owner.title }) : t('“{name}” is an old name of {title}. Enter opens it.', { name: title, title: owner.title });
    say([said, leftOver()].filter(Boolean).join(' '));
  }
  function pick(item: Item | undefined) {
    if (!item) return;
    const { kind, id } = item;
    if (kind === 'make') { startNote(); return; }
    went(id);
    leave(id, () => (kind === 'book' ? openBook(id.slice(BOOK.length)) : source!.open(id)));
  }

  list.addEventListener('click', (e) => {
    const el = (e.target as Element).closest('.palette-row');
    if (el && e.detail < 2) pick(items[[...list.querySelectorAll('.palette-row')].indexOf(el)]);
  });
  again.addEventListener('click', () => {
    for (const part of parts()) if (part.state !== 'known') part.read();
    took();
  });
  hint([['↑ ↓', t('Move')], ['Enter', t('Open')], ...(noted() ? [[withKeys('Shift+Enter', MAC), t('Make a new note')] satisfies [string, string]] : []), ['Esc', t('Close')]]);

  changed = took;
  books.read();
  if (noted()) notes.read().then(() => { if (changed === took) looksAgain = setTimeout(() => { if (notes.state === 'known') notes.read(); }, LOOK_AGAIN); });
  everything = all(noted() ? notes.had?.rows ?? null : null, books.had, shelves(), source?.key ?? String);
  return {
    typed() { waits = null; draw(); },
    size: () => items.length,
    why: (index: number) => {
      if (waits?.for === 'open') return t('The best match opens as soon as the list is here.');
      return waits && items[index]?.id === waits.at ? t('The note is made as soon as the notes and books are read. What you type goes in it.') : leftOver();
    },
    keeps: () => (waits?.for === 'make' ? kept : null),
    enter(e: KeyboardEvent) {
      if (waits?.for === 'make' && kept.field.value) kept.put('\n');
      else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) startNote();
      else if (plain(e) && !ready()) { waits = { for: 'open' }; choose(-1); } else if (plain(e)) pick(items[chosen()]);
    },
    stops: () => [field, ...(again.checkVisibility() ? [again] : [])],
    gone() {
      clearTimeout(looksAgain);
      changed = () => {};
      const words = kept.field.value.trim();
      if (words) toast(t('No note was made. What you typed for it: “{words}”.', { words }));
    },
  };
}

/** `key`: the one it has now, if any. */
export const goTo = (key: () => string | null): Opener => ({
  id: 'go', words: () => t('Go to a note or book'),
  show: () => { openOver({ id: 'go', box: 'go-to', name: t('Go to a note or book'), key: key(), list: 'listbox' }, goList); },
});

/** The hoard hands in its notes, and then tells of what the writer goes to by any other way. */
export function takeNotes(from: Notes): Went {
  source = from;
  hand(from);
  return { note: went, book: (id) => { went(BOOK + id); }, renamed: (from, to) => { keepUsed(readUsed().map((id) => (id === from ? to : id))); } };
}
