// State shared by the drawing and the editing halves of live mode.

import { Annotation, StateEffect, StateField, type EditorState, type Transaction } from '@codemirror/state';
import { typedInPlace } from './incremental.ts';
import { parseModel, type Model, type Range } from './model.ts';

/** Marks a change the editor built itself, which the filter lets through. */
export const trusted = Annotation.define<boolean>();

/** The note as it is read: a byte order mark would be words before the head, so it is a space there. The file keeps it. */
const readable = (state: EditorState): string => state.sliceDoc().replace(/^\uFEFF/, " ");

/** The next model: moved along for plain typing, otherwise read again. */
function follow(model: Model, tr: Transaction): Model {
  const source = readable(tr.state);
  const changes: [number, number, string][] = [];
  tr.changes.iterChanges((from, to, _a, _b, insert) => changes.push([from, to, insert.sliceString(0, insert.length, "\n")]));
  const [only] = changes;
  return (changes.length === 1 && only && typedInPlace(model, source, ...only)) || parseModel(source);
}

export const modelField = StateField.define<Model>({
  create: (state) => parseModel(readable(state)),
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
