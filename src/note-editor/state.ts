// State shared by the drawing and the editing halves of live mode.

import { Annotation, Facet, MapMode, StateEffect, StateField, type EditorState, type Transaction } from '@codemirror/state';
import { extent } from './chain.ts';
import { typedInCell, typedInPlace } from './incremental.ts';
import { parseModel, type Model, type Range } from './model.ts';

/** Marks a change the editor built itself, which the filter lets through. */
export const trusted = Annotation.define<boolean>();

/** On while nothing is typed in a note that may still change, so that its task boxes tick. */
export const ticksOnly = Facet.define<boolean, boolean>({ combine: (values) => values.includes(true) });

/** Whether a task box answers: where the note is typed in, and where it is only read. Not where it may not change. */
export const mayTick = (state: EditorState): boolean => !state.readOnly || state.facet(ticksOnly);

/** The note as it is read: a byte order mark would be words before the head, so it is a space there. The file keeps it. */
export const readable = (state: EditorState): string => state.sliceDoc().replace(/^\uFEFF/, " ");

/** Marks an edit as made through one table cell, by where that cell's content starts, or -1 once that place is gone. */
export const throughCell = StateEffect.define<number>({ map: (start, changes) => (start < 0 ? -1 : (changes.mapPos(start, -1, MapMode.TrackDel) ?? -1)) });

/** Marks an edit that puts in or takes out a table's row or column, or takes the table out, with what is said of it. */
export const reshape = StateEffect.define<string>();

/** One stretch a transaction replaced, and what with. */
export interface Raw extends Range {
  text: string;
}

export function rawChanges(tr: Transaction): Raw[] {
  const out: Raw[] = [];
  tr.changes.iterChanges((from, to, _a, _b, insert) => out.push({ from, to, text: insert.sliceString(0, insert.length, "\n") }));
  return out;
}

/** The next model: moved along for plain typing or an edit in a table cell, otherwise read again. */
function follow(model: Model, tr: Transaction): Model {
  const source = readable(tr.state);
  const changes = rawChanges(tr);
  const [cell, ...others] = new Set(tr.effects.filter((e) => e.is(throughCell)).map((e) => e.value as number));
  if (cell !== undefined) return (!others.length && typedInCell(model, source, changes, cell)) || model.read(source);
  const [only, ...more] = changes;
  return (only && !more.length && typedInPlace(model, source, only.from, only.to, only.text)) || model.read(source);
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

/** Whether a block is one whose source is showing. */
export function showsSource(state: EditorState, block: Range): boolean {
  const open = state.field(revealed);
  return !!open && open.from < block.to && open.to > block.from;
}

/** True while the cursor is in a block whose source is showing, its ends included. */
export function inSource(state: EditorState): boolean {
  const open = state.field(revealed, false);
  const { from, to } = state.selection.main;
  return !!open && from >= open.from && to <= open.to;
}

/** What was where text is composed beside a link, to be put back as that is settled (compose.ts). */
export interface Stood extends Range {
  /** The source that stood there. */
  source: string;
  /** The words composed over, counted from its start. */
  words: Range;
  /** The caret was held in a link (mend.ts), or a writer selected the words, and for what. */
  hold: { all: boolean } | null;
}

/** Text an input method is still rewriting. */
export interface Composed extends Range {
  /** Beside a link the text is let be until it is done, and settled then. */
  stood: Stood | null;
}

export const setComposed = StateEffect.define<Composed | null>();

export const composing = (tr: Transaction): boolean => tr.isUserEvent("input.type.compose");

/** True when a change from `from` to `to` is one more to the text being composed. */
export const goesOn = (was: Composed | null, tr: Transaction, from: number, to: number): boolean =>
  was !== null && composing(tr) && was.from <= from && to <= was.to;

function movedAlong(was: Composed, tr: Transaction): Composed {
  const along = <R extends Range>(range: R): R => ({ ...range, from: tr.changes.mapPos(range.from, -1), to: tr.changes.mapPos(range.to, 1) });
  return along({ ...was, stood: was.stood && along(was.stood) });
}

export const composed: StateField<Composed | null> = StateField.define<Composed | null>({
  create: () => null,
  update(was, tr) {
    for (const effect of tr.effects) if (effect.is(setComposed)) return effect.value;
    const { from, to } = tr.state.selection.main;
    // No one says when text that is not to be settled is done: leaving it, or any other edit, ends it.
    if (!tr.docChanged) return was && (was.stood || (was.from <= from && to <= was.to)) ? was : null;
    const { before, after } = extent(tr.changes);
    if (was && goesOn(was, tr, before.from, before.to)) return movedAlong(was, tr);
    if (composing(tr)) return { ...after, stood: null };
    // A change elsewhere leaves it be. One to the text itself, such as an undo, has the last word.
    return was?.stood && !tr.changes.touchesRange(was.stood.from, was.stood.to) ? movedAlong(was, tr) : null;
  },
});
