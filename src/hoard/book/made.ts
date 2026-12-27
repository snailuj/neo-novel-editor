// The books already made from a page: asked of the main half (book/main.ts), and the quiet line
// under the page's bar that names the newest.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
// None -> Shown, once the main half names a book made from the page in view. Shown -> Opening while
// its button works, then None (the book is open and the page has gone, or stands beside its own
// book: Beside, the words alone), or Shown again saying that the book did not open. Another page, or
// the book gone -> None. The line is drawn after the page, which never waits for it, and an answer
// that comes after a later question is dropped.
import { t, why } from '../say.ts';
import type { ShownPage } from '../wiki/pane.ts';
import { button, el } from './dialog.ts';
import type { MadeBook } from './main.ts';

export type { MadeBook };

/** A line in the library's own log (neo-errors.log), where it can be found again. */
export const log = (message: string) => { (window as { neo?: { logError?(line: string): void } }).neo?.logError?.(`hoard: book: ${message}`); };

interface Pane {
  shown(): ShownPage | null;
  onShown(fn: (page: ShownPage | null) => void): void;
  /** Holds the page; its bar comes first. */
  readonly root: HTMLElement;
  readonly place: { readonly page: HTMLElement };
}

/** `say` puts a few words on NEO's status line. */
export function startMadeLine(neo: NeoApiV8, pane: Pane, say: (text: string) => void) {
  const line = el('div', 'hoard-book-became');
  line.hidden = true;
  const words = el('p');
  words.setAttribute('role', 'status');
  const open = button('hoard-book-open', t('Open the book'));
  line.append(words, open);
  pane.root.firstElementChild!.after(line);

  // the page asked about last, and which question that was
  let about: string | null = null;
  let asked = 0;
  let book: MadeBook | null = null;

  const madeFrom = (id: string) => (neo.invoke('book.made-from', { id }) as Promise<MadeBook[]>).catch((err: unknown) => {
    log(`the books made from ${id} did not read: ${why(err)}`);
    return [];
  });

  const draw = (now: MadeBook | null, said?: string) => {
    book = now;
    // the button goes with the line, and the keyboard with it
    if (!now && line.contains(document.activeElement)) pane.place.page.focus({ preventScroll: true });
    line.hidden = !now;
    if (!now) return;
    const beside = neo.book()?.id === now.id;
    if (beside && document.activeElement === open) pane.place.page.focus({ preventScroll: true });
    open.hidden = beside;
    open.setAttribute('aria-disabled', 'false');
    const text = said ?? (beside
      ? t('This page became the book you have open. Changes here don’t reach it.')
      : t('This page became a book, {title}. Changes here don’t reach the book.', { title: now.title }));
    if (words.textContent !== text) words.textContent = text;
  };

  const ask = async (said?: string) => {
    const id = pane.shown()?.id ?? null;
    const mine = ++asked;
    if (id !== about) draw(null);
    about = id;
    if (!id?.startsWith('writing/')) return;
    const [newest] = await madeFrom(id);
    if (mine === asked) draw(newest ?? null, said);
  };

  open.addEventListener('click', async () => {
    if (!book || open.getAttribute('aria-disabled') === 'true') return;
    const { id, title } = book;
    open.setAttribute('aria-disabled', 'true');
    if (await neo.open(id)) open.setAttribute('aria-disabled', 'false');
    else {
      await ask(t('NEO couldn’t open {title}. Try again in a moment.', { title }));
      if (line.hidden) say(t('That book is no longer in your library.'));
    }
  });

  // a page is drawn again after each save, which makes no book
  pane.onShown((page) => { if ((page?.id ?? null) !== about) return ask(); });
  for (const event of ['book-open', 'book-close', 'column-open', 'notes-open'] as const) neo.on(event, () => ask());
  window.addEventListener('focus', () => { ask().catch((err: unknown) => { log(why(err)); }); });

  return { madeFrom, ask };
}
