// Undo and redo kept to the text the writer is in. The engine has one history for the whole window,
// so the last change it holds may be the open book's while the writer is in the page column, or the
// column's while they are in the book: a page's, a note's in its editor, or a comment's in its box.
// Taken back from the other side, a change goes unseen, the page is saved without it and the caret
// jumps after it.
//
// The rule, for the page beside a book and on the Notes screen alike (places.ts): Ctrl+Z and Ctrl+Y,
// and the Edit menu's Undo and Redo, change only text the keyboard is in, or the page while the
// keyboard is on the side that shows it. The engine says what it is about to change: the undo's
// beforeinput is sent there.
//   Asked for on the page's side, a change of the page's goes ahead, and its line is brought into view.
//   A change made elsewhere stays, and the writer is told so.
//   Asked for in the notes' other parts (notes-parts.ts: the list of pages, its filter, rows and menus,
//   the page menu, the divider, the Notes screen's edge and its Books | Notes switch), only the letters
//   typed in that same field go. Any other change stays, and the writer is told where it was made.
//   Asked for while writing elsewhere, the notes' changes are taken out of the history, their words
//   kept, and the undo goes on to what the writer made where they are. A note's editor has a history
//   of its own as well, which it keeps.
//   Asked for with the keyboard nowhere, a change of the notes' in sight stays, and the writer is
//   told. One of the book's is NEO's to answer, and so is one asked for in a box of NEO's own.
//   With no book open (the shelf, the Notes screen) there is nothing of the book's to go on to: a
//   change of the notes' stays, and so does one of a book closed since, which the engine still holds.
// NEO's undo of moves and cuts (app/undo.js) hears the same keys on the document. It does not hear
// them from the notes' other parts, nor from the page's side where they are not typing.
import { EditorView } from '@codemirror/view';
import type { HtmlEditor } from '../../note-editor/index.ts';
import type { NotesParts } from './notes-parts.ts';
import type { Place } from './places.ts';

interface UndoOptions {
  pane: {
    /** Where the page stands now. */
    readonly place: Place;
    /** Whether what is said on the page is there for the writer. */
    seen(): boolean;
    /** What the page shows, which holds everything in it that takes typing. */
    root: HTMLElement;
    parts: NotesParts;
    /** Where the list says things: the writer may have it open with the page column closed. */
    listStatus: HTMLElement;
  };
  bookOpen(): boolean;
  /** The marks drawn again on the lines as they are. */
  redraw(): void;
  /** Where the page says things. */
  pageStatus: HTMLElement;
}

const isBox = (at: Element | null) => at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement;
const isWriting = (at: Element | null) => isBox(at)
  || (at instanceof HTMLElement && at.isContentEditable);

/** Whether any of it is in the window: the column and the left pane slide out past the edge when they close, and a closed book has no size. */
function inWindow(element: Element): boolean {
  const { left, right, width } = element.getBoundingClientRect();
  return width > 0 && right > 0 && left < innerWidth;
}

/** Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y, by the letter, as NEO reads them. */
export const asksUndo = (e: KeyboardEvent) => (e.ctrlKey || e.metaKey) && !e.altKey && ['z', 'y'].includes(e.key.toLowerCase());

/** A note's own undo or redo, which a note that is only read makes too when it is asked for beside its text. */
export function noteHistory(editor: HtmlEditor, command: 'undo' | 'redo') {
  const { readOnly } = editor.view.state;
  if (readOnly) editor.setReadOnly(false);
  editor.run(command);
  if (readOnly) editor.setReadOnly(true);
}

/** Taken out of the document and put back as it stood, which drops what the engine could undo in it. */
export function lift(element: HTMLElement) {
  const scrolled = [...element.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft)
    .map((e) => ({ e, top: e.scrollTop, left: e.scrollLeft }));
  const { parentNode, nextSibling } = element;
  element.remove();
  parentNode?.insertBefore(element, nextSibling);
  for (const { e, top, left } of scrolled) e.scrollTo({ top, left, behavior: 'instant' });
}

/** The line a note's editor has its caret in, which it keeps to itself while the keyboard is elsewhere. */
function editorLine(editor: EditorView): Element | undefined {
  // of no height, on the line's foot, after the last of its words
  const caret = editor.coordsAtPos(editor.state.selection.main.head);
  return caret ? [...editor.contentDOM.querySelectorAll('.cm-line')].find((line) => line.getBoundingClientRect().bottom >= caret.top) : undefined;
}

/** A paragraph longer than the window is scrolled to the caret in it, if that is out of sight. */
function toCaret(page: Element) {
  const { left, top, height } = getSelection()!.getRangeAt(0).getBoundingClientRect();
  if (height && !page.contains(document.elementFromPoint(left, top + height / 2))) page.closest('.hoard-col-scroll')?.scrollBy(0, top - innerHeight / 2);
}

/** The line an undo has just changed, brought into view. */
export function showChange(target: Element) {
  // an editor scrolls to it itself in the next frame, but only to the caret's own place, and stops under the toolbar
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const editor = EditorView.findFromDOM(target as HTMLElement);
    const at = isBox(target) ? target : editor ? editorLine(editor) : getSelection()?.focusNode;
    const line = at instanceof Element ? at : at?.parentElement;
    if (!line || !target.contains(line)) return;
    line.scrollIntoView({ block: 'nearest' });
    if (!editor && !isBox(target)) toCaret(target);
  }));
}

/** On a line of words from here, which are kept in sight however far down the page is read (style.css). */
const IN_SIGHT = 'hoard-in-sight';

export function keepUndoApart({ pane, bookOpen, redraw, pageStatus }: UndoOptions) {
  const { root, parts } = pane;

  // The engine drops the changes of every editable element that leaves the document. All of
  // the notes' go at once, as the undo asked for next is not announced and could be another's.
  function forgetNotes() {
    lift(root);
    parts.fields().forEach(lift);
    // the marks' ranges went with the lines
    redraw();
  }

  // what was last said, and where: it stands until the next change
  let said: { line: HTMLElement; words: string } | null = null;
  function say(line: HTMLElement, words: string) {
    unsay();
    line.textContent = words;
    line.classList.add(IN_SIGHT);
    said = { line, words };
  }
  function unsay() {
    if (!said) return;
    said.line.classList.remove(IN_SIGHT);
    // words put there since are not from here
    if (said.line.textContent === said.words) said.line.textContent = '';
    said = null;
  }

  /** Where a change was made, as the writer would look for it with the keyboard at `at`, and how to get it back. */
  function where(at: Element | null, target: Element, undo: boolean): string {
    const { page, words } = pane.place;
    const inBook = !!target.closest('#chapters');
    if (inBook && !bookOpen()) return 'in a book that is closed now.';
    const spot = page.contains(at) ? 'outside this page.'
      : page.contains(target) ? 'on the page.'
      : parts.holds(target) ? words.inTheList
      : inBook ? 'in the book.' : 'somewhere else.';
    return `${spot} Click where you made it to ${undo ? 'undo it' : 'put it back'}.`;
  }

  /** What becomes of a change asked for with the keyboard at `at`. */
  function ruling(at: Element | null, target: Element): 'goes' | 'stays' | 'passed over' {
    const { page } = pane.place;
    const onPage = page.contains(target);
    if (page.contains(at)) return onPage ? 'goes' : 'stays';
    if (parts.keyboard()) return at === target ? 'goes' : 'stays';
    const ofNotes = onPage || parts.holds(target);
    if (!bookOpen()) return ofNotes || !inWindow(target) ? 'stays' : 'goes';
    if (!ofNotes) return 'goes';
    return isWriting(at) || !inWindow(onPage ? root : target) ? 'passed over' : 'stays';
  }

  window.addEventListener('beforeinput', (e) => {
    if (!e.inputType.startsWith('history')) unsay();
    if (!e.inputType.startsWith('history') || !(e.target instanceof Element)) return;
    const { target } = e;
    const at = document.activeElement;
    const undo = e.inputType === 'historyUndo';
    const does = ruling(at, target);
    if (does === 'goes') {
      unsay();
      if (pane.place.page.contains(at)) showChange(target);
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (does === 'passed over') {
      forgetNotes();
      document.execCommand(undo ? 'undo' : 'redo');
      return;
    }
    // the left pane comes out for the keyboard, but a row only pressed there keeps its place after the pane has closed
    const line = parts.inList(parts.keyboard()) && (parts.inList(document.activeElement) || inWindow(pane.place.side)) ? pane.listStatus : pageStatus;
    if (line === pageStatus && !pane.seen()) return;
    say(line, `${undo ? 'Nothing was undone: the last change' : 'Nothing was put back: the last change undone'} was made ${where(at, target, undo)}`);
  }, true);

  window.addEventListener('keydown', (e) => {
    const at = document.activeElement;
    if (asksUndo(e) && (parts.keyboard() || (pane.place.page.contains(at) && !isWriting(at)))) e.stopPropagation();
  }, true);
}
