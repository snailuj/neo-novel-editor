// Which table cell holds the caret. It is worked out from the note's own selection and kept
// nowhere else, so an undo or a change from outside moves the caret between cells simply by
// moving the selection.

import { EditorState, Facet, StateEffect, StateField, type Extension } from '@codemirror/state';
import { keymap, type EditorView, type KeyBinding } from '@codemirror/view';
import { filledIn, lockOf, type Filled, type Lock } from './filled.ts';
import { readGrid, type Cell, type Grid } from './grid.ts';
import type { Elem, Model, Range } from './model.ts';
import { modelField, showsSource } from './state.ts';
import { statusCells } from './status-cell.ts';

export interface Place {
  table: Elem;
  grid: Grid;
  cell: Cell;
  /** What lies between the cell's tags, in the note. */
  from: number;
  to: number;
  lock: Lock | null;
  /** How the librarian fills this table in from other notes, or null where it does not. */
  filled: Filled | null;
}

export const gridOf = (model: Model, table: Elem): Grid | null => readGrid(model.source.slice(table.from, table.to));

/** The table around a place, its own edges left out. */
export const tableAround = (model: Model, from: number, to = from): Elem | null =>
  model.blocks.find((b) => b.tag === "table" && b.from < from && to < b.to) ?? null;

/** Whether tables show as tables here, and not as their source or in a note that cannot change. */
export const typedInto = (state: EditorState, table: Range): boolean => !state.readOnly && !showsSource(state, table);

/** The table cell that holds a stretch of the note. */
export function placeOf(state: EditorState, from: number, to: number): Place | null {
  const model = state.field(modelField);
  const table = tableAround(model, from, to);
  const grid = table && typedInto(state, table) ? gridOf(model, table) : null;
  const cell = grid?.cells.find((c) => table!.from + c.from <= from && to <= table!.from + c.to);
  if (!table || !grid || !cell) return null;
  const filled = filledIn(model, table);
  return { table, grid, cell, from: table.from + cell.from, to: table.from + cell.to, lock: lockOf(cell, filled, grid, state.facet(statusCells) !== null), filled };
}

/** True while a cell has the caret, so the note's own keys stand aside. */
const inCell = Facet.define<boolean, boolean>({ combine: (values) => values.includes(true) });

const placeAt = (state: EditorState): Place | null => placeOf(state, state.selection.main.from, state.selection.main.to);

export const placeField = StateField.define<Place | null>({
  create: placeAt,
  update: (place, tr) => (tr.docChanged || tr.selection || tr.effects.length ? placeAt(tr.state) : place),
  provide: (field) => inCell.from(field, (place) => place !== null),
});

const NONE: readonly KeyBinding[] = [];

/** Keys for the note's text, which do nothing while the caret is in a cell. */
export const outsideCells = (bindings: readonly KeyBinding[]): Extension =>
  keymap.compute([inCell], (state) => (state.facet(inCell) ? NONE : bindings));

/** Gives the caret's cell the keyboard, wherever the focus was. */
export const enterCell = StateEffect.define<null>();

/** The small editor in the caret's cell, by the note's own editor. */
export const cellEditors = new WeakMap<EditorView, EditorView>();

/** The editor that commands and the focus belong to: the caret's cell, or the note itself. */
export const editorAtCaret = (note: EditorView): EditorView => cellEditors.get(note) ?? note;

/** The words of a cell, without the line breaks and indents a file lays its tags out with. */
export function wordsIn(content: string): Range {
  const lead = /^(?:[ \t\f]*[\r\n])+[ \t\f]*/.exec(content)?.[0].length ?? 0;
  const trail = /[ \t\f]*(?:[\r\n][ \t\f]*)+$/.exec(content.slice(lead))?.[0].length ?? 0;
  return { from: lead, to: content.length - trail };
}
