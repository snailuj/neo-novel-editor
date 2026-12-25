// State shared by the drawing and the editing halves of live mode.

import { Annotation, StateEffect, StateField, type EditorState, type Transaction } from '@codemirror/state';
import { extent } from './chain.ts';
import { typedInPlace } from './incremental.ts';
import { parseModel, type Model, type Range } from './model.ts';

/** Marks a change the editor built itself, which the filter lets through. */
export const trusted = Annotation.define<boolean>();

/** The next model: moved along for plain typing, otherwise read again. */
function follow(model: Model, tr: Transaction): Model {
  const source = tr.state.sliceDoc();
  const changes: [number, number, string][] = [];
  tr.changes.iterChanges((from, to, _a, _b, insert) => changes.push([from, to, insert.sliceString(0, insert.length, "\n")]));
  const [only] = changes;
  return (changes.length === 1 && only && typedInPlace(model, source, ...only)) || parseModel(source);
}

export const modelField = StateField.define<Model>({
  create: (state) => parseModel(state.sliceDoc()),
  update: (model, tr) => (tr.docChanged ? follow(model, tr) : model),
});

export const setPending = StateEffect.define<readonly string[]>();

/** Formats switched on or off with nothing selected, waiting for the next text. */
export const pending = StateField.define<readonly string[]>({
  create: () => [],
  update(marks, tr) {
    for (const effect of tr.effects) if (effect.is(setPending)) return effect.value;
    return tr.docChanged || tr.selection ? [] : marks;
  },
});

export const reveal = StateEffect.define<Range>();

/** The inert block whose source is showing, until the cursor leaves it. */
export const revealed = StateField.define<Range | null>({
  create: () => null,
  update(range, tr) {
    let next = range;
    if (next && tr.docChanged) next = { from: tr.changes.mapPos(next.from, -1), to: tr.changes.mapPos(next.to, 1) };
    for (const effect of tr.effects) if (effect.is(reveal)) next = effect.value;
    if (next && tr.selection) {
      const { from, to } = tr.state.selection.main;
      if (to < next.from || from > next.to) next = null;
    }
    return next;
  },
});

/** True while the cursor is in a block whose source is showing, its ends included. */
export function inSource(state: EditorState): boolean {
  const open = state.field(revealed, false);
  const { from, to } = state.selection.main;
  return !!open && from >= open.from && to <= open.to;
}

/** The link whose words end in text being composed, as it was when that began. */
export interface Around extends Range {
  openTo: number;
  /** What the text took the place of there, or null when that is not to be compared. */
  words: string | null;
  /** Whether the caret stays held in the link afterwards, and for what (mend.ts). */
  hold: { all: boolean } | null;
}

/** Text an input method is still rewriting. */
export interface Composed extends Range {
  /** Beside a link it is let be until it is done, and settled then (compose.ts). */
  settles: boolean;
  link: Around | null;
}

export const setComposed = StateEffect.define<Composed | null>();

export const composing = (tr: Transaction): boolean => tr.isUserEvent("input.type.compose");

/** True when a change from `from` to `to` is one more to the text being composed. */
export const goesOn = (was: Composed | null, tr: Transaction, from: number, to: number): boolean =>
  was !== null && composing(tr) && was.from <= from && to <= was.to;

function movedAlong(was: Composed, tr: Transaction): Composed {
  const { from, to, link } = was;
  const at = (pos: number, side: -1 | 1) => tr.changes.mapPos(pos, side);
  return { ...was, from: at(from, -1), to: at(to, 1), link: link && { ...link, from: at(link.from, 1), openTo: at(link.openTo, -1), to: at(link.to, -1) } };
}

export const composed: StateField<Composed | null> = StateField.define<Composed | null>({
  create: () => null,
  update(was, tr) {
    for (const effect of tr.effects) if (effect.is(setComposed)) return effect.value;
    const { from, to } = tr.state.selection.main;
    // No one says when text that is not to be settled is done: leaving it, or any other edit, ends it.
    if (!tr.docChanged) return was && (was.settles || (was.from <= from && to <= was.to)) ? was : null;
    const { before, after } = extent(tr.changes);
    if (was && goesOn(was, tr, before.from, before.to)) return movedAlong(was, tr);
    if (composing(tr)) return { ...after, settles: false, link: null };
    // A change elsewhere leaves it be. One to the text itself, such as an undo, has the last word.
    return was?.settles && !tr.changes.touchesRange(was.from, was.to) ? movedAlong(was, tr) : null;
  },
});
