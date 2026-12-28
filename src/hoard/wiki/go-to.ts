// The notes for "Go to a note or book" (palette/go-to.ts): their names, how one is opened or made, and
// which was gone to last, by whatever way. With a book open a note stands beside it and the caret stays
// in the book. Without one it is shown on the Notes screen, as a row of the list there shows it, and
// its title has the keyboard, as after a link. A note made has it in its text, in either place, with
// what the writer typed since they asked for it.
import { EditorView } from '@codemirror/view';
import { key } from '../../librarian/links.ts';
import type { NamesAnswer } from '../names/types.ts';
import { t } from '../say.ts';
import type { startWikiPane } from './pane.ts';

type Pane = Pick<ReturnType<typeof startWikiPane>, 'currentPage' | 'onRenamed' | 'onShown' | 'open' | 'place' | 'root' | 'seen' | 'shown' | 'start'>;

/** As if typed there now: a line at each Enter, and a link where one is typed. */
function typeOn(root: HTMLElement, text: string) {
  const editor = text && root.querySelector<HTMLElement>('.hoard-note-editor .cm-editor');
  const view = editor && EditorView.findFromDOM(editor);
  if (!view || view.state.readOnly) return;
  for (const letter of text) view.dispatch({ ...view.state.replaceSelection(letter), userEvent: 'input.type', scrollIntoView: true });
}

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
      if (id === shown()) return; // the writer is back where they were
      arrive();
      const { page, closePage } = pane.place;
      const opening = pane.open(id);
      const onNotes = !closePage;
      if (onNotes) page.focus({ preventScroll: true });
      await opening;
      if (onNotes && document.activeElement === page && pane.shown()) pane.root.querySelector<HTMLElement>('.hoard-wiki-title')!.focus();
    },
    async start(title, ahead) {
      arrive();
      let id: string | undefined; // not currentPage(), which is of a note with a file
      await pane.start({ title, folder: 'inbox', shown: () => { id = pane.shown()?.id; return ahead.settled(); } });
      if (id && pane.shown()?.id === id) typeOn(pane.root, ahead.text());
      // the writer may have gone elsewhere meanwhile; else what stood in the way is where the note would be
      else if (ahead.waiting()) throw new Error(pane.root.querySelector('.hoard-wiki-status')?.textContent || t('the note did not show'));
    },
  });
  if (!went) return;
  // one with no file yet counts too: it may have one by the next time, and is no row till then
  pane.onShown((page) => { if (page) went.note(page.id); });
  pane.onRenamed(went.renamed);
  neo.on('book-open', ({ bookId }) => { went.book(bookId); });
}
