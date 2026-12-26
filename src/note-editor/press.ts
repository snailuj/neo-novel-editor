// One press does one thing. What it does can take the keyboard to another place, or bring
// something else under the pointer, so the rest of the press goes nowhere, wherever it lands.

import type { EditorView } from '@codemirror/view';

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
