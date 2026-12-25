// Chrome on Android. There CodeMirror takes typed and composed text in through an EditContext,
// a copy of the note's source that the keyboard rewrites, and it is on Android only that it does
// (`observer.editContext` in @codemirror/view 6.44). The page hears of no composition, and text
// put elsewhere than the keyboard put it is soon doubled or lost. So on a phone all text goes
// where it is addressed. Other Android browsers read the page a frame late, and are treated alike.

import { Facet } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/** The same test CodeMirror makes. */
export const PHONE = /Android\b/.test(navigator.userAgent);

/** Where the state finds the view it is shown in, which is made after it. */
export const shownIn = Facet.define<{ view: EditorView | null }, { view: EditorView | null }>({
  combine: (values) => values[0] ?? { view: null },
});
