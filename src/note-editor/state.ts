// State shared by the drawing and the editing halves of live mode.

import { Annotation, StateEffect, StateField, type EditorState, type Transaction } from '@codemirror/state';
import { typedInPlace } from './incremental.ts';
import { parseModel, type Model, type Range } from './model.ts';

/** Marks a change the editor built itself, which the filter lets through. */
export const trusted = Annotation.define<boolean>();

/** One stretch a transaction replaced, and what with. */
export interface Raw extends Range {
  text: string;
}

export function rawChanges(tr: Transaction): Raw[] {
  const out: Raw[] = [];
  tr.changes.iterChanges((from, to, _a, _b, insert) => out.push({ from, to, text: insert.sliceString(0, insert.length, "\n") }));
  return out;
}

/** The next model: moved along for plain typing, otherwise read again. */
function follow(model: Model, tr: Transaction): Model {
  const source = tr.state.sliceDoc();
  const [only, ...more] = rawChanges(tr);
  return (only && !more.length && typedInPlace(model, source, only.from, only.to, only.text)) || parseModel(source);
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
