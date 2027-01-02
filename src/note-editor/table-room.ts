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
    box.classList.remove(OPEN);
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
  const up = (): void => {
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

const ENDS = ["pointerup", "pointercancel", "blur"] as const;
