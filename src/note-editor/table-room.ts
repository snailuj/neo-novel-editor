// The room under a table for its buttons (theme.ts), which is there while the table is typed in.

import type { EditorView } from "@codemirror/view";

const OPEN = "hne-table-open";

/** How long the second press of a double click may be in coming. */
const AGAIN_MS = 500;

/**
 * Opens the room as the keyboard comes into the table. The press that takes the keyboard away is most
 * often on the text below, which goes up as the room shuts: so it shuts once no press is under way, and
 * none that would make this one a double click can come.
 */
export function keepRoom(view: EditorView, box: HTMLElement): void {
  const window = box.ownerDocument.defaultView!;
  let pressed = false;
  let timer: number | undefined;
  const shut = (): void => {
    timer = undefined;
    if (pressed || box.contains(box.ownerDocument.activeElement)) return;
    const { bottom } = box.getBoundingClientRect();
    box.classList.remove(OPEN);
    keepStill(box, bottom);
    window.removeEventListener("pointerdown", down, true);
    for (const end of ENDS) window.removeEventListener(end, up, true);
    view.requestMeasure();
  };
  const shutIn = (ms: number): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(shut, ms);
  };
  const down = (): void => {
    pressed = true;
    window.clearTimeout(timer);
    timer = undefined;
  };
  const up = (event: Event): void => {
    // the window's own, and not that of the cell a press takes the keyboard from
    if (event.type === "blur" && event.target !== window) return;
    pressed = false;
    shutIn(AGAIN_MS);
  };
  box.addEventListener("focusin", () => {
    if (box.classList.contains(OPEN)) return;
    box.classList.add(OPEN);
    window.addEventListener("pointerdown", down, true);
    for (const end of ENDS) window.addEventListener(end, up, true);
    view.requestMeasure();
  });
  box.addEventListener("focusout", () => {
    // `up` shuts it after a press
    if (!pressed && timer === undefined) shutIn(0);
  });
}

/** What is read below a table that is out of sight is scrolled back to where it was. `bottom`: where the table ended. */
function keepStill(box: HTMLElement, bottom: number): void {
  let at = box.parentElement;
  while (at && !/auto|scroll/.test(getComputedStyle(at).overflowY)) at = at.parentElement;
  const shut = box.getBoundingClientRect().bottom;
  if (at && bottom <= at.getBoundingClientRect().top) at.scrollTop -= (bottom - shut) / (box.currentCSSZoom ?? 1);
}

const ENDS = ["pointerup", "pointercancel", "blur"] as const;
