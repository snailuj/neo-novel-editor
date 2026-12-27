// CodeMirror holds an Enter back for a frame on Android, in case the keyboard is still changing
// the page round it, and forgets it when anything else happens within that frame
// (`delayAndroidKey` in @codemirror/view 6.44, and `update`, which clears it). A frame is long
// enough for the next letter when the phone is busy, and the two lines are then one. In Chrome
// the keyboard changes no page but an EditContext, which Enter leaves alone, so here Enter does
// its work at once. While a word is being composed it is left to CodeMirror, because an
// EditContext does not take a change of its text well then.

import type { Extension } from '@codemirror/state';
import { runScopeHandlers, ViewPlugin, type EditorView } from '@codemirror/view';
import { PHONE } from './phone.ts';

class EnterNow {
  private readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
    // on the way in, because CodeMirror's own listener takes the key before any handler sees it
    view.contentDOM.addEventListener("keydown", this.press, true);
  }

  destroy(): void {
    this.view.contentDOM.removeEventListener("keydown", this.press, true);
  }

  private readonly press = (event: KeyboardEvent): void => {
    const { view } = this;
    // a table cell's editor is inside the note's, and has its own
    if (event.key !== "Enter" || event.target !== view.contentDOM || !("editContext" in view.contentDOM && view.contentDOM.editContext)) return;
    if (event.isComposing || view.compositionStarted || !runScopeHandlers(view, event, "editor")) return;
    // CodeMirror passes over a key that is already dealt with
    event.preventDefault();
  };
}

export const enterNow: Extension = PHONE ? ViewPlugin.fromClass(EnterNow) : [];
