// Undo and redo kept to the side the caret is in. The engine has one history for the whole
// window, so the last change it holds may be the open book's while the writer is in the page
// column, or the column's while they are in the book: a page's, a note's in its editor, or a
// comment's in its box. Taken back from the other side, a change goes unseen, the page is
// saved without it and the caret jumps after it.
//
// The engine says which side it is about to change: the undo's beforeinput is sent there.
//   Asked for in the column, a change of the book's stays, and the writer is told where it is.
//   Asked for elsewhere, the column's changes are taken out of the history, their words kept,
//   and the undo goes on to what the writer made where they are. A note's editor has a
//   history of its own as well, which it keeps.
// With no book open (the shelf, the Notes screen) there is no other side to go on to: a change of
// the page's asked for while writing elsewhere stays, and so does one of a book closed since, which
// the engine still holds. The page is not taken out.
import type { Place } from './places.ts';

interface UndoOptions {
  /** Where the page stands now. */
  place(): Place;
  bookOpen(): boolean;
  /** What the page shows, which holds everything in it that takes typing. */
  root: HTMLElement;
  /** The marks drawn again on the lines as they are. */
  redraw(): void;
  tell(text: string): void;
}

const isWriting = (at: Element | null) => at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement
  || (at instanceof HTMLElement && at.isContentEditable);

/** Whether any of it is in the window: the column slides out past the edge when it closes. */
function inWindow(root: Element): boolean {
  const { left, right, width } = root.getBoundingClientRect();
  return width > 0 && right > 0 && left < innerWidth;
}

export function keepUndoApart({ place, bookOpen, root, redraw, tell }: UndoOptions) {
  // The engine drops the changes of every editable element that leaves the document. All of
  // the column's go at once, as the undo asked for next is not announced and could be another's.
  function forgetColumn() {
    const scrolled = [...root.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft)
      .map((e) => ({ e, top: e.scrollTop, left: e.scrollLeft }));
    const { parentNode, nextSibling } = root;
    root.remove();
    parentNode?.insertBefore(root, nextSibling);
    for (const { e, top, left } of scrolled) e.scrollTo({ top, left, behavior: 'instant' });
    // the marks' ranges went with the lines
    redraw();
  }

  /** Why a change stays that was made where the writer is not, and `where`, if they can get there. */
  const kept = (undo: boolean, where: string) => tell(`${undo ? 'Nothing was undone: the last change' : 'Nothing was put back: the last change undone'} was made ${where}`);

  window.addEventListener('beforeinput', (e) => {
    if (!e.inputType.startsWith('history') || !(e.target instanceof Element)) return;
    const at = document.activeElement;
    const { page } = place();
    const fromPage = page.contains(at);
    const toPage = page.contains(e.target);
    const undo = e.inputType === 'historyUndo';
    const stay = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const back = `Click where you made it to ${undo ? 'undo it' : 'put it back'}.`;
    if (!bookOpen() && !inWindow(e.target)) {
      stay();
      if (fromPage) kept(undo, 'in a book that is closed now.');
    } else if (fromPage && !toPage) {
      stay();
      kept(undo, `outside this page. ${back}`);
    } else if (!fromPage && toPage && (isWriting(at) || !inWindow(root))) {
      stay();
      if (!bookOpen()) {
        kept(undo, `on the page. ${back}`);
        return;
      }
      forgetColumn();
      document.execCommand(undo ? 'undo' : 'redo');
    }
  }, true);
}
