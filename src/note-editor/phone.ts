// Chrome on Android. There CodeMirror takes typed and composed text in through an EditContext,
// a copy of the note's source that the keyboard rewrites, and it is on Android only that it does
// (`observer.editContext` in @codemirror/view 6.44). The page hears of no composition, and text
// put elsewhere than the keyboard put it is soon doubled or lost. So on a phone all text goes
// where it is addressed. Other Android browsers read the page a frame late, and are treated alike.

import { Facet, type SelectionRange } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { Elem, Model } from './model.ts';
import { WIKI, withoutTypedLinks } from './wiki.ts';

/** The same test CodeMirror makes. */
export const PHONE = /Android\b/.test(navigator.userAgent);

/** Where the state finds the view it is shown in, which is made after it. */
export const shownIn = Facet.define<{ view: EditorView | null }, { view: EditorView | null }>({
  combine: (values) => values[0] ?? { view: null },
});

const plainly = (model: Model, within: (name: Elem) => boolean): Model =>
  PHONE && model.elements.some((e) => e.tag === WIKI && within(e)) ? withoutTypedLinks(model) : model;

/** On a phone, the model for text put or a line cut within one [[Name]], where the keyboard takes its brackets for letters. */
export const forTyping = (model: Model, from: number, to = from): Model =>
  plainly(model, (e) => e.from < from && to < e.to && (from < to || (from !== e.openTo && from !== e.closeFrom)));

/**
 * On a phone, the model for text over a range. Only a selection spares the brackets it takes in from
 * outside. Of any other range the keyboard's word is what is left with all of it gone, brackets too.
 */
export const forTypingOver = (model: Model, from: number, to: number, picked: SelectionRange): Model =>
  from < to && (from !== picked.from || to !== picked.to) ? plainly(model, () => true) : forTyping(model, from, to);

/**
 * On a phone, the model for a Backspace. A word that shrinks as it is composed comes as one too,
 * and goes on in the [[Name]] it was in, so the brackets stay when nothing is left between them.
 */
export const forErasing = (model: Model, pos: number): Model =>
  plainly(model, (e) => e.from + 1 < pos && pos < e.to && pos !== e.openTo);
