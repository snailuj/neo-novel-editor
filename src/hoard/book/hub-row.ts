// The first row of the Pages tab beside a book: the book's hub, the note under projects/ that keeps
// its facts. book.json holds the hub's page id in `hub`, and setHub (plugin API 9) is all that
// changes it. The row is no row of the tree under it, which lists the same note in its folder.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
// What the row is comes from facts read each time it is drawn (hubRow in hub.ts), so none can be
// out of step: the id the open book holds, the list the tree last read, and a hub begun here.
//
//   the row says         | a press, Enter,     | its menu (right-click,  | the hub renamed | its file comes, or goes
//                        | Space               | Shift+F10, the ⋯)       | or moved        |
//   no book open: not    |                     |                         |                 |
//     there              |                     |                         |                 |
//   Choose this book's   | asks which, and     | no menu                 |                 |
//     hub                | opens it            |                         |                 |
//   The hub's name       | opens it beside the | Choose another hub;     | follows (1)     | …is gone, once the list
//                        | book                | Take the hub off (2)    |                 | is read
//   …is gone             | asks which          | the same                |                 | the hub's name again
//   …once it is made     | opens it again      | Choose another hub;     | follows         | the hub's name (3)
//                        |                     | Don't make it the hub   |                 |
//   and, over any of them:
//   asking which: the    | nothing: it is      | nothing                 | the same        | the same
//     notes are read (4) | asked once          |                         |                 |
//   saving               | nothing: it is on   | nothing                 | waits its turn  |
//                        | its way             |                         |                 |
//   not saved: why, and  | as the row says     | the same                | the same        |
//     Try again          |                     |                         |                 |
//   the one picked went  | as the row says     | the same                | the same        | the same
//     as it was: that,   |                     |                         |                 |
//     and Choose another |                     |                         |                 |
//
//   (1) for the open book alone. Another book that has this hub finds it gone when it opens.
//   (2) the link only, and it says so. The way back is to choose it again.
//   (3) and the hub's id is then the book's. A note begun and left with nothing in it never is one.
//   (4) a writer who has gone on in other words by then keeps the keyboard: no list comes up over them,
//       and the row says that it can be pressed again (stayed.ts).
//   A hub on its way is not shown over a note the writer has gone on in since: chosen, it is the book's
//   all the same. Beside one who writes in the book it is shown.
//
// Repeats: opening the hub that is shown changes nothing; the list of hubs is one dialog, so a second
// press cannot reach the row, and one made while its notes are still read is not heard; a second
// choice of the hub it has saves nothing.
//
// The palette has one command for it, "Go to this book's hub", or "Choose this book's hub" where there
// is none to go to: what a press on the row does. A failure is said in the row, which comes into sight for it.
import type { Source } from '../../palette/sources.ts';
import { t, why } from '../say.ts';
import { titleOf } from '../pages/identity.ts';
import { leftAlone } from '../stayed.ts';
import { notesMenu } from '../wiki/notes-parts.ts';
import type { ShownPage } from '../wiki/pane.ts';
import type { Listed } from '../wiki/tree.ts';
import { button, el } from './dialog.ts';
import { hubRow } from './hub.ts';
import { log } from './made.ts';

export interface HubPane {
  currentPage(): string | null;
  shown(): ShownPage | null;
  /** Shown, unless it is no longer `wanted` by the time it is read. */
  open(id: string, words: undefined, wanted: () => boolean): Promise<void>;
  /** What the page shown stands in, and what is beside it. */
  readonly frame: Element;
  /** Whether a note begun under this id still has no file. */
  isBegun(id: string): boolean;
  onShown(fn: (page: ShownPage | null) => void): void;
  onRenamed(fn: (from: string, to: string) => void): void;
  /** Told when a note that was begun has its file. */
  onFiled(fn: (id: string) => void): void;
  readonly place: { openList(): void };
  readonly tree: {
    /** Puts an element between the filter and the pages, `press` being its button. */
    above(element: HTMLElement, press: HTMLElement): void;
    /** Told of the pages each time the tree reads them. */
    onListed(fn: (pages: readonly Listed[]) => void): void;
    refresh(quietly?: boolean): Promise<void>;
  };
}

/** A hub picked for the open book: a note there is, one just begun, which has no file yet, or one whose file went while the list stood open. `left`: the writer went on elsewhere before there was a list, so none came up. */
export type Picked = { id: string; begun: boolean } | { id: string; gone: true } | { left: true };

export interface HubRowOptions {
  pane: HubPane;
  /** Asks the writer which note is to be the hub, and shows it beside the book. Null where none was picked. `read` is called once the notes to pick from are read. */
  choose(read: () => void): Promise<Picked | null>;
}

const SLOW = 1000;

const asksMenu = (e: KeyboardEvent) => e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey);

export function startHubRow(neo: NeoApiV9, { pane, choose }: HubRowOptions) {
  const box = el('div', 'hoard-hub');
  const line = el('div', 'hoard-hub-line');
  const row = button('hoard-hub-name', '');
  const name = el('span', 'hoard-hub-title');
  const words = el('span', 'hoard-hub-words');
  row.append(name, ' ', words);
  const more = button('hoard-hub-more', '');
  more.setAttribute('aria-label', t('Change this book’s hub'));
  more.setAttribute('aria-haspopup', 'menu');
  more.append(Object.assign(el('span', '', '⋯'), { ariaHidden: 'true' }));
  line.append(row, more);
  const status = el('p', 'hoard-status');
  status.setAttribute('role', 'status');
  const alert = el('p', 'hoard-alert');
  alert.setAttribute('role', 'alert');
  const again = button('hoard-again', t('Try again'));
  again.hidden = true;
  box.append(line, status, alert, again);
  box.hidden = true;
  pane.tree.above(box, row);

  // the ids of the library's pages as the tree last read them; null until it has
  let pages: ReadonlySet<string> | null = null;
  // the hub begun for each book, till it has its file and the book has its id
  const begun = new Map<string, string>();
  let saving = false;
  let asking = false;
  // what Try again does
  let retry: (() => Promise<void>) | null = null;

  const facts = () => {
    const book = neo.book();
    return book && { book, row: hubRow({ hub: book.hub, pages, begun: begun.get(book.id) ?? null }) };
  };

  const draw = () => {
    const now = facts();
    box.hidden = !now;
    if (!now) return;
    const { state, id } = now.row;
    row.dataset['state'] = state;
    if (name.textContent !== now.row.name) name.textContent = now.row.name;
    if (words.textContent !== now.row.words) words.textContent = now.row.words;
    row.title = state === 'none' ? '' : now.row.name;
    if (id && pane.shown()?.id === id) row.setAttribute('aria-current', 'page');
    else row.removeAttribute('aria-current');
    if (saving) row.setAttribute('aria-busy', 'true');
    else row.removeAttribute('aria-busy');
    more.hidden = state === 'none';
  };

  /** Whether the row is in sight. A left pane that is shut stands off the screen, and the browser counts it as visible there. */
  const inSight = () => box.checkVisibility() && !!box.closest('.open');
  /** The row in sight, with the keyboard, after something that shut the left pane over it. */
  const backToRow = () => {
    pane.place.openList();
    row.focus();
  };

  const say = (text: string, failed = '', then: typeof retry = null, does = t('Try again')) => {
    status.textContent = text;
    alert.textContent = failed;
    retry = then;
    if (failed && !inSight()) pane.place.openList();
    // the button goes from under the keyboard, so the row takes it
    if (!then && document.activeElement === again) row.focus();
    again.textContent = does;
    again.hidden = !then;
  };

  /** The open book's hub saved as `id`, one save after another. */
  let turn: Promise<void> = Promise.resolve();
  const save = (id: string | null, said = ''): Promise<void> => {
    const bookId = neo.book()?.id;
    turn = turn.then(async () => {
      const book = neo.book();
      if (!book || book.id !== bookId) return;
      if ((book.hub ?? null) === id) { say(said); return; }
      saving = true;
      draw();
      try {
        await neo.setHub(id);
        if (neo.book()?.id === bookId) say(said);
      } catch (err) {
        log(`${bookId}: its hub ${id ?? '(none)'} did not save: ${why(err)}`);
        if (neo.book()?.id === bookId) say('', t('The book’s hub was not saved: {why}.', { why: why(err) }), () => save(id, said));
      } finally {
        saving = false;
        draw();
      }
    });
    return turn;
  };

  // a hub begun has its file: it is the book's from now on, or once the book is open again
  const settle = async (bookId: string) => {
    const id = begun.get(bookId);
    if (!id || neo.book()?.id !== bookId || pane.isBegun(id)) return;
    begun.delete(bookId);
    if (pages?.has(id)) await save(id);
    else draw();
  };

  /** What was picked; notes that are long in coming are spoken of. */
  const pick = async () => {
    asking = true;
    const slow = setTimeout(() => { say(t('Reading your notes…')); }, SLOW);
    const read = () => { clearTimeout(slow); say(''); };
    try {
      return await choose(read);
    } finally {
      read();
      asking = false;
    }
  };
  const ask = async () => {
    if (saving || asking) return;
    say('');
    const bookId = neo.book()?.id;
    const seen = inSight();
    const picked = await pick();
    if (!bookId || neo.book()?.id !== bookId) return;
    if (!picked) {
      if (seen && !inSight()) backToRow(); // on a phone the pane goes as the list comes up over it
      return;
    }
    if ('left' in picked) say(t('Your notes are read now. Press again to choose the hub.'));
    else if ('gone' in picked) {
      say('', t('{title} was not made this book’s hub: its note is gone.', { title: titleOf(picked.id) }), ask, t('Choose another'));
      await pane.tree.refresh(true);
    } else if (picked.begun) {
      begun.set(bookId, picked.id);
      draw();
    } else {
      begun.delete(bookId);
      await save(picked.id);
    }
  };

  const open = async (id: string) => {
    await pane.open(id, undefined, leftAlone(pane.frame));
    // it may have gone since the list was read: the list says so
    if (pane.shown()?.id !== id) await pane.tree.refresh(true);
  };

  /** Goes to the open book's hub, or asks for one. */
  const go = async () => {
    const now = facts();
    if (!now || saving) return;
    const { state, id } = now.row;
    if (state === 'none' || state === 'gone') await ask();
    else await open(id!);
  };

  const takeOff = async () => {
    const now = facts();
    if (!now || saving) return;
    const { state, name: was } = now.row;
    if (state === 'begun') {
      begun.delete(now.book.id);
      say(t('{title} won’t be this book’s hub.', { title: was }));
      draw();
      return;
    }
    await save(null, state === 'gone' ? t('This book has no hub now.') : t('{title} is no longer this book’s hub. The note is still in your library.', { title: was }));
  };

  // NEO's menu closes an unpinned left pane as it goes, so the tab is shown again for what was chosen
  const menu = async (from: HTMLElement, x: number, y: number) => {
    const now = facts();
    if (!now || now.row.state === 'none' || saving) return;
    const choice = await notesMenu(x, y, [
      { label: t('Choose another hub…'), value: 'choose' },
      { label: now.row.state === 'begun' ? t('Don’t make it the hub') : t('Take the hub off this book'), value: 'off' },
    ], { from });
    if (choice === null) return;
    backToRow();
    if (choice === 'choose') await ask();
    else await takeOff();
  };

  const failed = (what: string) => (err: unknown) => {
    log(`${what}: ${why(err)}`);
    say('', t('That did not work: {why}. Try again.', { why: why(err) }));
  };
  row.addEventListener('click', () => { go().catch(failed('the hub did not open')); });
  again.addEventListener('click', () => {
    const now = retry;
    say('');
    now?.().catch(failed('the hub did not save again'));
  });
  line.addEventListener('contextmenu', (e) => {
    if (row.dataset['state'] === 'none') return;
    e.preventDefault();
    menu(row, e.clientX, e.clientY).catch(failed('the menu of the hub'));
  });
  line.addEventListener('keydown', (e) => {
    if (!asksMenu(e) || row.dataset['state'] === 'none') return;
    e.preventDefault();
    menu(e.target as HTMLElement, 0, 0).catch(failed('the menu of the hub'));
  });
  more.addEventListener('click', () => {
    const at = more.getBoundingClientRect();
    menu(more, at.left, at.bottom).catch(failed('the menu of the hub'));
  });

  pane.tree.onListed((listed) => {
    pages = new Set(listed.map(({ id }) => id));
    draw();
  });
  pane.onShown((page) => {
    const bookId = neo.book()?.id;
    const id = bookId && begun.get(bookId);
    // gone from with nothing in it, it is no note
    if (id && page?.id !== id && !pane.isBegun(id) && !pages?.has(id)) begun.delete(bookId);
    draw();
  });
  pane.onFiled(async (id) => {
    pages = new Set([...pages ?? [], id]);
    for (const [bookId, of] of begun) if (of === id) await settle(bookId);
    draw();
  });
  pane.onRenamed((from, to) => {
    for (const [bookId, id] of begun) if (id === from) begun.set(bookId, to);
    if (pages?.has(from)) pages = new Set([...pages, to].filter((id) => id !== from));
    if (neo.book()?.hub === from) save(to).catch(failed('the hub did not take its new name'));
    else draw();
  });
  neo.on('book-open', async ({ bookId }) => {
    say('');
    draw();
    await settle(bookId);
  });
  neo.on('book-close', () => {
    say('');
    box.hidden = true;
  });
  neo.on('rendered', draw);
  neo.on('book-change', draw);
  draw();

  const command: Source = () => {
    const state = facts()?.row.state;
    const goes = state === 'here' || state === 'begun';
    return [{
      id: 'hoard/hub', words: goes ? t('Go to this book’s hub') : t('Choose this book’s hub'), key: null, place: 'book',
      blocked: state ? null : t('Open a book first.'), run: go,
    }];
  };
  window.NeoPalette?.add(command);

  return { go, ask };
}
