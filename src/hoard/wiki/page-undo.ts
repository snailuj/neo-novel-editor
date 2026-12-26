// Undo and redo kept to the text the writer is in. The engine has one history for the whole window,
// so the last change it holds may be the open book's while the writer is in the page column, or the
// column's while they are in the book: a page's, a note's in its editor, or a comment's in its box.
// Taken back from the other side, a change goes unseen, the page is saved without it and the caret
// jumps after it.
//
// The rule: Ctrl+Z and Ctrl+Y, and the Edit menu's Undo and Redo, change only text the keyboard is
// in, or the page while the keyboard is on the column that shows it. The engine says what it is
// about to change: the undo's beforeinput is sent there.
//   Asked for in the column, a change of the page's goes ahead, and its line is brought into view if
//   the keyboard was not in the text (on Back, say). A change made elsewhere stays, and the writer is
//   told so.
//   Asked for in the notes' other parts (notes-parts.ts: the Pages tab, its filter, rows and menus,
//   the page menu, the divider), only the letters typed in that same field go. Any other change
//   stays, and the writer is told where it was made.
//   Asked for while writing elsewhere, the notes' changes are taken out of the history, their words
//   kept, and the undo goes on to what the writer made where they are. A note's editor has a history
//   of its own as well, which it keeps.
//   Asked for with the keyboard nowhere, a change of the notes' in sight stays, and the writer is
//   told. One of the book's is NEO's to answer, and so is one asked for in a box of NEO's own.
// NEO's undo of moves and cuts (app/undo.js) hears the same keys on the document. It does not hear
// them from the notes' other parts, nor from the column where they are not typing.
import type { NotesParts } from './notes-parts.ts';

interface UndoOptions {
  /** The page column, which itself holds the keyboard after a click on one of its buttons. */
  column: HTMLElement;
  /** What it shows, which holds everything in it that takes typing. */
  root: HTMLElement;
  parts: NotesParts;
  /** The marks drawn again on the lines as they are. */
  redraw(): void;
  tell(text: string): void;
  /** The same, said in the Pages tab, which the writer may have open with the column closed. */
  tellInList(text: string): void;
}

const isBox = (at: Element | null) => at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement;
const isWriting = (at: Element | null) => isBox(at)
  || (at instanceof HTMLElement && at.isContentEditable);

/** Whether any of it is in the window: the column and the left pane slide out past the edge when they close. */
function inWindow(element: Element): boolean {
  const { left, right, width } = element.getBoundingClientRect();
  return width > 0 && right > 0 && left < innerWidth;
}

/** Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y, by the letter, as NEO reads them. */
const asksUndo = (e: KeyboardEvent) => (e.ctrlKey || e.metaKey) && !e.altKey && ['z', 'y'].includes(e.key.toLowerCase());

/** Taken out of the document and put back as it stood. */
function lift(element: HTMLElement) {
  const scrolled = [...element.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft)
    .map((e) => ({ e, top: e.scrollTop, left: e.scrollLeft }));
  const { parentNode, nextSibling } = element;
  element.remove();
  parentNode?.insertBefore(element, nextSibling);
  for (const { e, top, left } of scrolled) e.scrollTo({ top, left, behavior: 'instant' });
}

/** The line an undo has just changed, brought into view. (A note's editor does so itself.) */
function showChange(target: Element) {
  requestAnimationFrame(() => {
    const at = isBox(target) ? target : getSelection()?.focusNode;
    const line = at instanceof Element ? at : at?.parentElement;
    if (line && target.contains(line)) line.scrollIntoView({ block: 'nearest' });
  });
}

export function keepUndoApart({ column, root, parts, redraw, tell, tellInList }: UndoOptions) {
  // The engine drops the changes of every editable element that leaves the document. All of
  // the notes' go at once, as the undo asked for next is not announced and could be another's.
  function forgetNotes() {
    lift(root);
    parts.fields().forEach(lift);
    // the marks' ranges went with the lines
    redraw();
  }

  /** Where a change was made, as the writer would look for it from outside the page. */
  function where(target: Element): string {
    if (column.contains(target)) return 'on the page.';
    if (parts.holds(target)) return 'in the Pages tab.';
    return target.closest('#chapters') ? 'in the book.' : 'somewhere else.';
  }

  /** What becomes of a change asked for with the keyboard at `at`. */
  function ruling(at: Element | null, target: Element): 'goes' | 'stays' | 'passed over' {
    const onPage = column.contains(target);
    if (column.contains(at)) return onPage ? 'goes' : 'stays';
    if (parts.keyboard()) return at === target ? 'goes' : 'stays';
    if (!onPage && !parts.holds(target)) return 'goes';
    return isWriting(at) || !inWindow(onPage ? root : target) ? 'passed over' : 'stays';
  }

  window.addEventListener('beforeinput', (e) => {
    if (!e.inputType.startsWith('history') || !(e.target instanceof Element)) return;
    const { target } = e;
    const at = document.activeElement;
    const undo = e.inputType === 'historyUndo';
    const does = ruling(at, target);
    if (does === 'goes') {
      if (column.contains(at) && !target.contains(at)) showChange(target);
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (does === 'passed over') {
      forgetNotes();
      document.execCommand(undo ? 'undo' : 'redo');
      return;
    }
    const kept = `${undo ? 'Nothing was undone: the last change' : 'Nothing was put back: the last change undone'} was made`;
    const back = `Click where you made it to ${undo ? 'undo it' : 'put it back'}.`;
    const say = parts.inList(parts.keyboard()) ? tellInList : tell;
    say(`${kept} ${column.contains(at) ? 'outside this page.' : where(target)} ${back}`);
  }, true);

  window.addEventListener('keydown', (e) => {
    const at = document.activeElement;
    if (asksUndo(e) && (parts.keyboard() || (column.contains(at) && !isWriting(at)))) e.stopPropagation();
  }, true);
}
