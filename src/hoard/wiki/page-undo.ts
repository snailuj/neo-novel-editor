// Undo and redo kept to the side the caret is in. The engine has one history for the whole
// window, so the last change it holds may be the open book's while the writer is in a wiki
// page, or the page's while they are in the book. Taken back from the other side, a change
// goes unseen, the page is saved without it and the caret jumps after it.
//
// The engine says which side it is about to change: the undo's beforeinput is sent there.
//   Asked for in the page, a change of the book's stays, and the writer is told where it is.
//   Asked for elsewhere, the page's changes are taken out of the history, their words kept,
//   and the undo goes on to what the writer made where they are.

interface UndoOptions {
  root: HTMLElement;
  body: HTMLElement;
  /** The marks drawn again on the lines as they are. */
  redraw(): void;
  tell(text: string): void;
}

const isWriting = (at: Element | null) => at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement
  || (at instanceof HTMLElement && at.isContentEditable);

/** Whether any of it is in the window: the side pane slides out past the edge when it closes. */
function inWindow(body: HTMLElement): boolean {
  const { left, right, width } = body.getBoundingClientRect();
  return width > 0 && right > 0 && left < innerWidth;
}

export function keepUndoApart({ root, body, redraw, tell }: UndoOptions) {
  // The engine drops the changes of an editable element that leaves the document.
  function forgetPage() {
    const next = body.nextSibling;
    const { parentNode, scrollTop } = body;
    body.remove();
    parentNode?.insertBefore(body, next);
    body.scrollTop = scrollTop;
    // the marks' ranges went with the lines
    redraw();
  }

  window.addEventListener('beforeinput', (e) => {
    if (!e.inputType.startsWith('history') || !(e.target instanceof Node)) return;
    const at = document.activeElement;
    const fromPane = root.contains(at);
    const undo = e.inputType === 'historyUndo';
    if (fromPane && !root.contains(e.target)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      tell(undo
        ? 'Nothing was undone: the last change was made outside this page. Click where you made it to undo it.'
        : 'Nothing was put back: the last change undone was made outside this page. Click where you made it to put it back.');
    } else if (!fromPane && body.contains(e.target) && (isWriting(at) || !inWindow(body))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      forgetPage();
      document.execCommand(undo ? 'undo' : 'redo');
    }
  }, true);
}
