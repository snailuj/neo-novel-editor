// Undo and redo kept to the side the caret is in. The engine has one history for the whole
// window, so the last change it holds may be the open book's while the writer is in the wiki
// pane, or the pane's while they are in the book: a page's, a note's in its editor, or a
// comment's in its box. Taken back from the other side, a change goes unseen, the page is
// saved without it and the caret jumps after it.
//
// The engine says which side it is about to change: the undo's beforeinput is sent there.
//   Asked for in the pane, a change of the book's stays, and the writer is told where it is.
//   Asked for elsewhere, the pane's changes are taken out of the history, their words kept,
//   and the undo goes on to what the writer made where they are. A note's editor has a
//   history of its own as well, which it keeps.

interface UndoOptions {
  root: HTMLElement;
  /** The marks drawn again on the lines as they are. */
  redraw(): void;
  tell(text: string): void;
}

const isWriting = (at: Element | null) => at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement
  || (at instanceof HTMLElement && at.isContentEditable);

/** Whether any of it is in the window: the side pane slides out past the edge when it closes. */
function inWindow(root: HTMLElement): boolean {
  const { left, right, width } = root.getBoundingClientRect();
  return width > 0 && right > 0 && left < innerWidth;
}

export function keepUndoApart({ root, redraw, tell }: UndoOptions) {
  // The engine drops the changes of every editable element that leaves the document. All of
  // the pane's go at once, as the undo asked for next is not announced and could be another's.
  function forgetPane() {
    const scrolled = [...root.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft)
      .map((e) => ({ e, top: e.scrollTop, left: e.scrollLeft }));
    const { parentNode, nextSibling } = root;
    root.remove();
    parentNode?.insertBefore(root, nextSibling);
    for (const { e, top, left } of scrolled) e.scrollTo({ top, left, behavior: 'instant' });
    // the marks' ranges went with the lines
    redraw();
  }

  window.addEventListener('beforeinput', (e) => {
    if (!e.inputType.startsWith('history') || !(e.target instanceof Node)) return;
    const at = document.activeElement;
    const fromPane = root.contains(at);
    const toPane = root.contains(e.target);
    const undo = e.inputType === 'historyUndo';
    if (fromPane && !toPane) {
      e.preventDefault();
      e.stopImmediatePropagation();
      tell(undo
        ? 'Nothing was undone: the last change was made outside this page. Click where you made it to undo it.'
        : 'Nothing was put back: the last change undone was made outside this page. Click where you made it to put it back.');
    } else if (!fromPane && toPane && (isWriting(at) || !inWindow(root))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      forgetPane();
      document.execCommand(undo ? 'undo' : 'redo');
    }
  }, true);
}
