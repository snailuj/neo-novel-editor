// The notes for "Go to a note or book" (palette/go-to.ts): their names, how one is opened or made, and
// which was gone to last, by whatever way. With a book open a note stands beside it and the caret stays
// in the book. Without one it is shown on the Notes screen, as a row of the list there shows it, and
// its title has the keyboard, as after a link. A note made has it in its text, in either place, with
// what the writer typed since they asked for it (new-note.ts). The New Note command starts one the same way.
import { key } from '../../librarian/links.ts';
import type { NamesAnswer } from '../names/types.ts';
import type { startWikiPane } from './pane.ts';

type Pane = Pick<ReturnType<typeof startWikiPane>, 'currentPage' | 'letGo' | 'onRenamed' | 'onShown' | 'open' | 'place' | 'root' | 'seen' | 'shown' | 'start'>;

export function startGoTo(neo: NeoApiV7, pane: Pane) {
  const shown = () => (pane.seen() ? pane.currentPage() : null);
  /** The Notes screen, where the shelf shows. */
  const arrive = () => { (window as unknown as { NeoNotes?: { arrive(): void } }).NeoNotes?.arrive(); };
  neo.addCommand('new-note', () => {
    arrive();
    return pane.start();
  });
  const went = window.NeoPalette?.notes({
    names: (since) => neo.invoke('pages.names', since === undefined ? {} : { since }) as Promise<NamesAnswer>,
    key,
    shown,
    async open(id) {
      if (id === shown() && !pane.letGo()) return; // the writer is back where they were
      arrive();
      const { page, closePage } = pane.place;
      const opening = pane.open(id);
      const onNotes = !closePage;
      if (onNotes) page.focus({ preventScroll: true });
      await opening;
      if (onNotes && document.activeElement === page && pane.shown()) pane.root.querySelector<HTMLElement>('.hoard-wiki-title')!.focus();
    },
    leave: (back) => { pane.letGo(back); },
    start(title, kept) {
      arrive();
      return pane.start({ title, folder: 'inbox' }, kept);
    },
  });
  if (!went) return;
  // one with no file yet counts too: it may have one by the next time, and is no row till then
  pane.onShown((page) => { if (page) went.note(page.id); });
  pane.onRenamed(went.renamed);
  neo.on('book-open', ({ bookId }) => { went.book(bookId); });
}
