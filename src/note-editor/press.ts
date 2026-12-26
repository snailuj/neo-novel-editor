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
export function dropRest({ dom }: EditorView, again = 0): void {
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

/** Another press on the text, at the caret that the press before it left, wherever that is now. */
function pressAtCaret(view: EditorView, { detail }: MouseEvent): void {
  const { from, assoc } = view.state.selection.main;
  const side = assoc < 0 ? -1 : 1;
  // CodeMirror keeps the selection's lines drawn, so it has a place also when it has left the screen
  const at = view.coordsAtPos(from, side)!;
  const View = view.dom.ownerDocument.defaultView!;
  const where = { clientX: at.left + side, clientY: (at.top + at.bottom) / 2 };
  view.contentDOM.dispatchEvent(new View.MouseEvent("mousedown", { bubbles: true, cancelable: true, detail, ...where }));
}

/**
 * A press on the text can shut what is open as HTML above it, and move the words from under the
 * pointer. So until the next press elsewhere, a hand that strays while it holds the button starts
 * no drag, and the rest of a double or triple click goes to the text, at the caret.
 */
function keepToFirst(view: EditorView, first: MouseEvent): void {
  const window = view.dom.ownerDocument.defaultView!;
  const parts = ["mousedown", "mousemove", "click"] as const;
  let dragged = false;
  const rest = (event: MouseEvent): void => {
    const { type, detail } = event;
    // untrusted is the press that pressAtCaret makes
    if (!event.isTrusted) return;
    if (type === "mousemove") {
      dragged ||= !near(first, event);
      if (!dragged) event.stopImmediatePropagation();
    } else if (!view.dom.isConnected || (type === "mousedown" && (detail < 2 || !near(first, event)))) {
      for (const part of parts) window.removeEventListener(part, rest, true);
    } else if (detail > 1) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (type === "mousedown") pressAtCaret(view, event);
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
