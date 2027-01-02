// One press does one thing. What it does can take the keyboard to another place, or bring
// something else under the pointer, so the rest of the press goes nowhere, wherever it lands.

import { EditorView } from '@codemirror/view';
import { revealed } from './state.ts';

/** Whether a key types a letter or a sign, and is not held with one that gives an order. */
export const printed = (event: KeyboardEvent): boolean => !event.ctrlKey && !event.metaKey && !event.altKey && [...event.key].length === 1;

/**
 * Has a button answer a press, but for the rest of a double one. That one either began here and is
 * answered, or it began in the text, and what it did there has brought the button under the pointer.
 */
export function onPress(button: HTMLElement, answer: (event: MouseEvent) => void): void {
  button.addEventListener("click", (event) => { if (event.detail < 2) answer(event); });
}

const PARTS = ["keydown", "keyup", "mousedown", "mouseup", "click", "dblclick"] as const;

/**
 * Drops what is still to come of the press being answered, until the next one: the repeats of a
 * key that goes on being held, and all but the first of a double click, which the system counts.
 * For some milliseconds it can drop Enter and Space pressed again too.
 */
export function dropRest({ dom }: { dom: HTMLElement }, again = 0): void {
  const { defaultView: window } = dom.ownerDocument;
  const until = performance.now() + again;
  const drop = (event: KeyboardEvent | MouseEvent): void => {
    const { type, detail, repeat, key } = event as KeyboardEvent;
    if (detail > 1 || repeat || (/^(Enter| )$/.test(key) && performance.now() < until)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (type.endsWith("down")) for (const part of PARTS) window?.removeEventListener(part, drop, true);
  };
  for (const type of PARTS) window?.addEventListener(type, drop, true);
}

/** How far a hand strays, in pixels, while it holds a button or clicks it again. */
const STRAY = 4;
const near = (a: MouseEvent, b: MouseEvent): boolean => Math.abs(a.clientX - b.clientX) <= STRAY && Math.abs(a.clientY - b.clientY) <= STRAY;

/** Does something once the button that is going down has been moved with, and not where it comes up again before. */
export function onDrag({ dom }: EditorView, first: MouseEvent, answer: () => void): void {
  const window = dom.ownerDocument.defaultView!;
  const move = (event: MouseEvent): void => {
    const held = event.type === "mousemove" && event.buttons % 2 === 1;
    if (held && near(first, event)) return;
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", move, true);
    if (held) answer();
  };
  window.addEventListener("mousemove", move, true);
  window.addEventListener("mouseup", move, true);
}

/** Whether what is selected is no longer where the button was pressed. While it is, the press needs no help. */
function moved(view: EditorView, { clientX: x, clientY: y }: MouseEvent): boolean {
  const { from, to } = view.state.selection.main;
  const pos = view.posAtCoords({ x, y }, false);
  return pos < from || pos > to;
}

/** Another press on the letter that the press before it left the caret at, wherever that is now. */
function pressAtCaret(view: EditorView, { detail }: MouseEvent): void {
  const { from, assoc } = view.state.selection.main;
  const side = assoc < 0 ? -1 : 1;
  // CodeMirror keeps the selection's lines drawn, so the caret has a place also off the screen
  const caret = view.coordsAtPos(from, side);
  if (!caret) return;
  // in right-to-left text the letter is on the other side; one written as an entity, `&amp;`, has no place of its own
  const letter = view.coordsForChar(side < 0 ? from - 1 : from);
  const clientX = letter ? (letter.left + letter.right) / 2 : caret.left + side;
  const View = view.dom.ownerDocument.defaultView!;
  view.contentDOM.dispatchEvent(new View.MouseEvent("mousedown", { bubbles: true, cancelable: true, detail, clientX, clientY: (caret.top + caret.bottom) / 2 }));
}

/**
 * A press on the text can shut what is open as HTML above it, and move the words from under the
 * pointer. While they are gone from there, a hand that strays as it holds the button starts no
 * drag, and the rest of a double or triple click goes to the text, at the caret. The first click
 * goes on as ever, as the rest of the app may wait for one.
 */
function keepToFirst(view: EditorView, first: MouseEvent): void {
  const window = view.dom.ownerDocument.defaultView!;
  const parts = ["mousedown", "mousemove", "click"] as const;
  // a hand strays from its latest press, which can be some way from the first
  let last = first;
  const rest = (event: MouseEvent): void => {
    // untrusted is the press that pressAtCaret makes
    if (!event.isTrusted) return;
    if (event.type === "mousedown") last = event;
    // a press elsewhere is no part of this one, and one on a note since closed goes to what is there now
    if (!view.dom.isConnected || (last === event && (event.detail < 2 || !near(first, event)))) {
      for (const part of parts) window.removeEventListener(part, rest, true);
    } else if (event.detail !== 1 && near(last, event) && moved(view, last)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (last === event) pressAtCaret(view, event);
    }
  };
  for (const part of parts) window.addEventListener(part, rest, true);
}

/** Watches a press on the note's text while a block is open as HTML, which the press may shut. */
export const heldPress = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.detail === 1 && !event.button && !event.shiftKey && view.state.field(revealed, false)) keepToFirst(view, event);
    return false;
  },
});
