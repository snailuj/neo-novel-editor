// The window that turns a page into a book. The page is copied and never changes: the window reads
// it from its file, shows what each heading would become, and has NEO make the book in one step
// (addBook, plugin API 8). What the ticks mean is in picks.ts, what is said of them in says.ts, the
// book's files in draft.ts, and what keeps a page or a book back in safely.ts.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
// One window at a time. Closed -> Saving (the page's own save) -> Reading (the window holds the
// keyboard, unseen, so nothing more is typed in the page; Esc closes it) -> Choosing, or Stopped
// (words not saved, a page that has gone or does not read right: the reason and Close). In Saving
// and Reading a writer who has gone to another page gets no window. Choosing -> Making -> Closed
// with the book open. From Making back to Choosing, with the reason and every pick kept: words of
// the page's are not saved, it has gone, it changed meanwhile (the list is drawn again), words
// would be lost, the book did not save. From Making to Made: the book is there, but not on a shelf or not open, so all
// that is offered is to open it, and a second one cannot be made.
// Repeats: the command does nothing while the window is up or on its way; a part pressed twice
// from on is on again; a level chosen again changes nothing, and another sets its own ticks;
// Make pressed twice makes one book. Esc, Cancel and a press outside close it in Choosing (the
// press outside only while nothing in it has been changed), and none of them in Making.
import { isHtmlNote } from '../../librarian/html-note.ts';
import { count, t, why } from '../say.ts';
import { sayingWhenSlow } from '../slow.ts';
import type { PageAction, ShownPage } from '../wiki/pane.ts';
import type { Listed } from '../wiki/tree.ts';
import { log, type MadeBook } from './made.ts';
import { button, el, newId, openDialog, type Dialog } from './dialog.ts';
import { draftBook } from './draft.ts';
import { hubOf } from './hub.ts';
import { PageError, type Page } from './page.ts';
import { carried, outlineOf, startingTicks, toggled, viewOf, type Outline, type ShownRow, type View } from './picks.ts';
import { readSafely, saveSafely, type PageFile, type Saved } from './safely.ts';
import { changesIn, refusalOf, rowTitle, totalOf } from './says.ts';

/** How long the window waits to say that the page has a book already; an answer later than this is added. */
const MADE_MS = 200;

interface Pane {
  currentPage(): string | null;
  /** Whether the page is in view. */
  seen(): boolean;
  readonly place: { readonly page: HTMLElement };
  addAction(fn: (page: ShownPage) => PageAction | null): void;
}

interface Options {
  pane: Pane;
  /** The words being typed in the page, saved, and whether any are still not. */
  typed: { flush(): Promise<void>; unsaved(id: string): boolean };
  /** A few words on NEO's status line. */
  say(text: string): void;
  /** The books already made from a page, the newest first; none where that cannot be told. */
  madeFrom(id: string): Promise<MadeBook[]>;
  /** Told when a book has been made, or has turned out not to open. */
  made(): Promise<void>;
}

/** What keeps the window from opening on a page, and the words it was found by. */
class Stopped extends Error {
  readonly near: string;
  constructor(message: string, near = '') {
    super(message);
    this.near = near;
  }
}

const reasons = (stop: Stopped) => [stop.message, stop.near && t('It is near these words: “{words}”', { words: stop.near })];

const own = (id: string | null): id is string => !!id?.startsWith('writing/');

export function startBookWindow(neo: NeoApiV8, o: Options) {
  // the window is up, or on its way
  let up = false;

  // null once the page has been moved or deleted
  const fileOf = (id: string) => neo.invoke('pages.read', { id }) as Promise<PageFile | null>;
  const gone = () => t('This page has been moved or deleted, so NEO can’t make a book from it.');
  // what was typed in the page put in its file: whether all of it is there
  const allSaved = async (id: string) => {
    const flush = () => o.typed.flush().catch((err: unknown) => { log(`${id}: what was typed did not save: ${why(err)}`); });
    await flush();
    // a word typed during that save is not in it
    if (o.typed.unsaved(id)) await flush();
    return !o.typed.unsaved(id);
  };
  const notSaved = () => t('This page has words that aren’t saved yet, so it can’t become a book. Save them first.');
  // checked against the browser's own reading, so what the list shows is what is on the page
  const readRight = async (id: string): Promise<Page> => {
    const file = await fileOf(id);
    if (!file) throw new Stopped(gone());
    let read: ReturnType<typeof readSafely>;
    try {
      read = readSafely(file, (html) => new DOMParser().parseFromString(html, 'text/html'));
    } catch (err) {
      if (err instanceof PageError && err.code === 'not_a_note') throw new Stopped(t('Only an ordinary note can become a book, and this page is not one.'));
      throw err;
    }
    if ('page' in read) return read.page;
    const wrong = read.misread;
    log(`${id} is not read as a browser reads it, from word ${wrong.at}`);
    throw new Stopped(t('NEO can’t read all of this page safely, so it won’t make a book from it.'), wrong.shown || wrong.read);
  };

  const opened = (opener: HTMLElement | null): Dialog => openDialog({
    title: t('Turn page into book'), opener, otherwise: () => o.pane.place.page, closed: () => { up = false; },
  });

  /** A window with nothing to choose: what it says, and at most one thing to do. */
  function tell(dialog: Dialog, words: string[], action?: { label: string; run(): void }): void {
    const said = el('div', 'hoard-book-said');
    said.id = newId();
    said.setAttribute('role', 'alert');
    const closing = button(`m-cancel ${action ? 'btn-quiet' : 'btn-gold'}`, t('Close'));
    closing.addEventListener('click', () => { dialog.close(); });
    const foot = el('div', 'hoard-book-foot');
    foot.append(closing);
    const act = action && button('btn-gold', action.label);
    if (act) {
      act.addEventListener('click', action.run);
      foot.append(act);
    }
    dialog.box.classList.add('hoard-book-small');
    dialog.box.setAttribute('aria-describedby', said.id);
    dialog.box.replaceChildren(dialog.heading, said, foot);
    dialog.hold(false);
    dialog.guard(false);
    dialog.box.hidden = false;
    said.append(...words.filter(Boolean).map((text) => el('p', '', text)));
    (act ?? closing).focus({ preventScroll: true });
  }

  /** Opens a book; the window goes with it, and stays where the book does not open. */
  async function openBook(dialog: Dialog, id: string): Promise<boolean> {
    dialog.hold(true);
    const there = await neo.open(id);
    dialog.hold(false);
    if (there) dialog.close(false);
    return there;
  }

  /** The book is made and all that is left is to open it. */
  function tellMade(dialog: Dialog, id: string, words: string[]): void {
    let opening = false;
    tell(dialog, words, {
      label: t('Open the book'),
      run: async () => {
        if (opening) return;
        opening = true;
        if (!await openBook(dialog, id)) tellMade(dialog, id, [t('NEO still couldn’t open the book. It is safe in your library.')]);
      },
    });
  }

  function choose(dialog: Dialog, id: string, first: Page): { alreadyMade(books: readonly MadeBook[]): void } {
    let page = first;
    let outline: Outline = outlineOf(page, page.guess);
    let ticks = startingTicks(outline);
    let view: View;
    let busy: 'making' | 'opening' | null = null;
    let paint = () => {};

    const { box } = dialog;
    const about = el('p', 'hoard-book-about', t('Your page stays as it is. The book is a copy with chapters.'));
    about.id = newId();
    box.setAttribute('aria-describedby', about.id);
    const earlier = el('div', 'hoard-book-earlier');
    earlier.hidden = true;

    const form = el('div', 'hoard-book-form');
    const label = el('label', '', t('Book title'));
    const title = el('input');
    title.type = 'text';
    title.id = label.htmlFor = newId();
    title.value = page.title;
    title.autocomplete = 'off';
    const levels = el('div', 'hoard-book-levels');
    form.append(label, title, levels);

    const head = el('div', 'hoard-book-cols');
    const listName = el('h3', '', t('What goes in the book'));
    listName.id = newId();
    const wordsName = el('span', '', t('Words'));
    wordsName.setAttribute('aria-hidden', 'true');
    head.append(listName, wordsName);
    const list = el('ul', 'hoard-book-list');
    list.setAttribute('aria-labelledby', listName.id);

    const way = el('div', 'hoard-book-way');
    const wayLines = el('ul');
    way.append(el('h3', '', t('What changes on the way')), wayLines);

    const alert = el('p', 'hoard-book-alert');
    alert.setAttribute('role', 'alert');
    const total = el('p', 'hoard-book-total');
    total.id = newId();
    total.setAttribute('role', 'status');
    const cancel = button('m-cancel btn-quiet', t('Cancel'));
    const make = button('btn-gold', t('Make the book'));
    make.setAttribute('aria-describedby', total.id);
    const foot = el('div', 'hoard-book-foot');
    foot.append(total, cancel, make);
    box.append(about, earlier, form, head, list, way, alert, foot);

    const lines = (of: readonly string[]) => of.map((line) => el('li', '', line));
    const drawTotal = () => {
      const said = totalOf(view, title.value);
      total.replaceChildren(...said.lines.map((line) => el('span', '', line)));
      make.setAttribute('aria-disabled', String(!said.ready || !!busy));
      // only a title that is missing is the title's fault
      title.setAttribute('aria-invalid', String(!title.value.trim()));
      return said.ready;
    };
    const drawView = () => {
      view = viewOf(outline, ticks);
      paint();
      const changes = changesIn(view.changes);
      wayLines.replaceChildren(...lines(changes.length || !view.totals.chapters ? changes : [t('Nothing. The words go over as they are.')]));
      drawTotal();
    };

    const row = (of: ShownRow) => {
      const item = el('li');
      const line = el('label', `hoard-book-row ${of.kind === 'part' ? 'hoard-book-part' : ''}`);
      line.style.setProperty('--depth', String(of.depth));
      const tick = el('input');
      tick.type = 'checkbox';
      tick.disabled = of.box === 'never';
      const name = el('span', of.title === null ? 'hoard-book-name hoard-book-untitled' : 'hoard-book-name');
      if (of.kind === 'part') name.append(el('span', 'hoard-book-unseen', `${t('Part:')} `));
      name.append(rowTitle(of));
      const reason = refusalOf(of);
      if (reason) name.append(' ', el('span', 'hoard-book-reason', reason));
      const words = el('span', 'hoard-book-words');
      let drawn = -1;
      line.append(tick, name, words);
      item.append(line);
      tick.addEventListener('change', () => {
        dialog.guard(true);
        ticks = toggled(outline, ticks, of.id);
        drawView();
      });
      return {
        item,
        draw(now: ShownRow) {
          tick.checked = now.box === 'on';
          tick.indeterminate = now.box === 'mixed';
          line.classList.toggle('hoard-book-off', now.box === 'off' || now.box === 'never');
          if (now.words === drawn) return;
          drawn = now.words;
          const seen = el('span', '', count(now.words));
          seen.setAttribute('aria-hidden', 'true');
          words.replaceChildren(seen, el('span', 'hoard-book-unseen', t('{n} words', { n: now.words })));
        },
      };
    };
    const drawRows = () => {
      view = viewOf(outline, ticks);
      const rows = view.rows.map(row);
      list.replaceChildren(...rows.map((r) => r.item));
      paint = () => { rows.forEach((r, i) => { r.draw(view.rows[i]!); }); };
      // room for every kind of change there could be, so a tick never moves the row under the pointer
      const most = changesIn(viewOf(outline, new Set(outline.rows.filter((r) => r.kind === 'chapter').map((r) => r.id))).changes).length;
      way.style.setProperty('--lines', String(Math.max(1, most)));
      drawView();
    };

    const drawLevels = () => {
      levels.hidden = page.levels.length < 2;
      if (levels.hidden) {
        levels.replaceChildren();
        return;
      }
      const name = el('span', 'hoard-book-label', t('A new chapter starts at'));
      name.id = newId();
      const choices = el('div', 'hoard-book-choices');
      choices.setAttribute('role', 'radiogroup');
      choices.setAttribute('aria-labelledby', name.id);
      const hint = el('p', 'hoard-book-hint', t('Heading {level} is NEO’s guess. Higher headings become parts.', { level: page.guess ?? 1 }));
      hint.id = newId();
      choices.setAttribute('aria-describedby', hint.id);
      const group = newId();
      for (const { level, count } of page.levels) {
        const choice = el('label', 'fr-choice');
        const radio = el('input');
        radio.type = 'radio';
        radio.name = group;
        radio.checked = level === outline.level;
        radio.addEventListener('change', () => {
          dialog.guard(true);
          outline = outlineOf(page, level);
          ticks = startingTicks(outline);
          drawRows();
          list.scrollTop = 0;
        });
        choice.append(radio, el('span', '', t('Heading {level} ({n})', { level, n: count })));
        choices.append(choice);
      }
      levels.replaceChildren(name, choices, hint);
    };

    const takeAgain = (now: Page) => {
      const level = now.levels.some((l) => l.level === outline.level) ? outline.level : now.guess;
      const next = outlineOf(now, level);
      ticks = level === outline.level ? carried(outline, ticks, next) : startingTicks(next);
      page = now;
      outline = next;
      drawLevels();
      drawRows();
    };

    const setBusy = (now: typeof busy) => {
      busy = now;
      box.setAttribute('aria-busy', String(!!now));
      for (const part of [earlier, form, list, cancel]) part.inert = !!now;
      dialog.hold(!!now);
      make.textContent = now === 'making' ? t('Making the book…') : t('Make the book');
      drawTotal();
    };

    // resolves with what stopped it, or '' once the window has done what it is for
    const makeIt = async (): Promise<string> => {
      const pages = await neo.invoke('pages.list').catch((err: unknown) => { log(`the pages did not list, so the book has no project page: ${why(err)}`); return []; }) as Listed[];
      const hub = hubOf(page.html, pages);
      const chosen = { page, level: outline.level, picked: view.picked };
      const draft = draftBook(page, chosen.level, chosen.picked, { madeFrom: id, title: title.value.trim(), ...(hub !== undefined && { hub }) });
      // read only now, so a word typed since the window came up is in the file, or stops the book
      if (!await allSaved(id)) return notSaved();
      const file = await fileOf(id);
      if (!file) return gone();
      let saved: Saved<Awaited<ReturnType<typeof neo.addBook>>>;
      try {
        saved = await saveSafely(chosen, draft, file.html, (whole) => neo.addBook(whole));
      } catch (err) {
        log(`${id}: the book did not save: ${why(err)}`);
        return t('The book could not be saved, so nothing was made. Your choices are still here to try again.');
      }
      if ('changed' in saved) {
        takeAgain(await readRight(id));
        return t('This page changed while you were choosing. Look at the list again.');
      }
      if ('lost' in saved) {
        const { lost } = saved;
        log(`${id}: words would be missing from ${lost.chapterId ?? 'the book'} (${lost.row ?? 'no row'}), ${lost.at} letters in, so no book was made`);
        return t('NEO stopped, because some words would not have reached the book. Nothing was made.');
      }
      const { made } = saved;
      o.made().catch((err: unknown) => { log(why(err)); });
      if (!made.shelved) tellMade(dialog, made.id, [t('The book was made, but it isn’t on a shelf. Open it, then File > Reshelve a Book… puts it there. If your File menu doesn’t have it, turn on “Pen names and bound shelves” in Options first.')]);
      else if (!await openBook(dialog, made.id)) tellMade(dialog, made.id, [t('The book was made and is on your shelf, but NEO couldn’t open it.')]);
      return '';
    };

    make.addEventListener('click', async () => {
      if (busy) return;
      if (!drawTotal()) {
        if (!title.value.trim()) title.focus();
        return;
      }
      alert.textContent = '';
      setBusy('making');
      const slow = () => { total.replaceChildren(el('span', '', t('Still making the book. The disk is slow to answer.'))); };
      const stopped = await sayingWhenSlow(makeIt(), slow).catch((err: unknown) => {
        if (err instanceof Stopped) {
          tell(dialog, reasons(err));
          return '';
        }
        log(`${id}: ${why(err)}`);
        return t('NEO couldn’t read the page: {why}. Nothing was made.', { why: why(err) });
      });
      if (!stopped) return;
      setBusy(null);
      alert.textContent = stopped;
      alert.scrollIntoView({ block: 'nearest' });
    });
    cancel.addEventListener('click', () => { dialog.close(); });
    title.addEventListener('input', () => { dialog.guard(true); drawTotal(); });

    drawLevels();
    drawRows();
    box.hidden = false;
    title.focus({ preventScroll: true });
    return {
      alreadyMade([book]) {
        if (!book || !earlier.hidden || !earlier.isConnected) return;
        const again = button('hoard-book-open', t('Open it'));
        again.addEventListener('click', async () => {
          if (busy) return;
          alert.textContent = '';
          setBusy('opening');
          if (await openBook(dialog, book.id)) return;
          setBusy(null);
          again.focus();
          alert.textContent = t('NEO couldn’t open “{title}”. It may have been moved or deleted.', { title: book.title });
          await o.made();
        });
        earlier.append(el('p', '', t('You already made a book from this page: {title}.', { title: book.title })), again);
        earlier.hidden = false;
      },
    };
  }

  async function start(id: string, opener: HTMLElement | null): Promise<void> {
    if (up) return;
    up = true;
    const books = o.madeFrom(id);
    let dialog: Dialog | undefined;
    // the writer has gone to another page, and a window for the one they left would be a surprise
    const left = () => o.pane.currentPage() !== id;
    try {
      const saved = await sayingWhenSlow(allSaved(id), () => { o.say(t('Still saving this page…')); });
      if (left()) {
        up = false;
        return;
      }
      if (!saved) throw new Stopped(notSaved());
      // closed from here on, all that follows is done out of sight and comes to nothing
      dialog = opened(opener);
      const page = await sayingWhenSlow(readRight(id), () => { o.say(t('Still reading this page…')); });
      const soon = await Promise.race([books, new Promise<null>((resolve) => { setTimeout(resolve, MADE_MS, null); })]);
      if (left()) {
        dialog.close();
        return;
      }
      const chosen = choose(dialog, id, page);
      chosen.alreadyMade(soon ?? []);
      if (!soon) books.then(chosen.alreadyMade).catch((err: unknown) => { log(why(err)); });
    } catch (err) {
      if (!(err instanceof Stopped)) log(`${id}: ${why(err)}`);
      if (dialog && left()) {
        dialog.close();
        return;
      }
      tell(dialog ?? opened(opener), err instanceof Stopped ? reasons(err)
        : [t('NEO couldn’t read this page, so it can’t make a book from it: {why}.', { why: why(err) })]);
    }
  }

  o.pane.addAction((page) => (own(page.id) && isHtmlNote(page.html)
    ? { label: t('Turn into book…'), value: 'book', run: (id, from) => { start(id, from).catch((err: unknown) => { log(why(err)); }); } } : null));
  neo.addCommand('turn-into-book', async () => {
    // one window at a time, as NEO's own are
    if (document.querySelector('.modal-backdrop:not([hidden])')) return;
    const id = o.pane.seen() ? o.pane.currentPage() : null;
    if (own(id)) return start(id, document.activeElement as HTMLElement | null);
    const first = t('Open a page from your writing folder first.');
    // the shelf has no status line
    if (neo.book() || neo.notes().isOpen()) o.say(first);
    else if (!up) {
      up = true;
      tell(opened(document.activeElement as HTMLElement | null), [first]);
    }
  });

  return {
    /** For tests and the console. */
    state: () => ({ up }),
  };
}
