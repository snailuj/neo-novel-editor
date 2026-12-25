// Keeps an edit made through a table cell inside that cell. The note editor's own check
// (filter.ts) counts tags that do not match, which cannot tell that two cells were joined
// or one was lost, so each of these edits is held against the table itself: the same rows
// and cells after it as before, no other byte changed, and no tag left open in the cell.

import { invertedEffects } from '@codemirror/commands';
import { EditorState, StateEffect, Transaction, type Extension } from '@codemirror/state';
import { defects } from './balance.ts';
import { readGrid, sameTable, type Cell } from './grid.ts';
import { parseModel } from './model.ts';
import { modelField, rawChanges, trusted } from './state.ts';

/** Marks an edit as made through one cell, by where that cell's content starts. */
export const throughCell = StateEffect.define<number>({ map: (start, changes) => changes.mapPos(start, -1) });

/** How many faults a cell's tags had before an edit, which undoing the edit may bring back. */
const faultsBefore = StateEffect.define<number>();

/** The cell whose content starts at a place in the note, and the table it is in. */
function cellStarting(state: EditorState, start: number): { table: { from: number; to: number }; cell: Cell } | null {
  // HTML view keeps no model, and its undo reaches the same edits
  const { source, blocks } = state.field(modelField, false) ?? parseModel(state.sliceDoc());
  const table = blocks.find((b) => b.tag === "table" && b.from < start && start < b.to);
  const cell = table && readGrid(source.slice(table.from, table.to))?.cells.find((c) => table.from + c.from === start);
  return cell ? { table, cell } : null;
}

/** Whether a change keeps to the cell it says it was made through. */
function keepsTo(tr: Transaction, start: number): boolean {
  const found = cellStarting(tr.startState, start);
  if (!found) return false;
  const { table, cell } = found;
  const [from, to] = [table.from + cell.from, table.from + cell.to];
  const grown = tr.newDoc.length - tr.startState.doc.length;
  if (!rawChanges(tr).every((c) => c.from >= from && c.to <= to)) return false;
  if (!sameTable(tr.startState.sliceDoc(table.from, table.to), tr.newDoc.sliceString(table.from, table.to + grown, "\n"), cell)) return false;
  const allowed = Math.max(defects(tr.startState.sliceDoc(from, to)), ...tr.effects.filter((e) => e.is(faultsBefore)).map((e) => e.value as number));
  return defects(tr.newDoc.sliceString(from, to + grown, "\n")) <= allowed;
}

/** What the history keeps with an edit, so an undo can be held to the same cell. */
function toUndo(tr: Transaction): StateEffect<number>[] {
  const through = tr.effects.filter((e) => e.is(throughCell));
  const faults = through.map((e) => {
    const found = cellStarting(tr.startState, e.value);
    return found ? defects(tr.startState.sliceDoc(found.table.from + found.cell.from, found.table.from + found.cell.to)) : 0;
  });
  return faults.some(Boolean) ? [...through, faultsBefore.of(Math.max(...faults))] : through;
}

/** True when a transaction says it goes through a cell and does not keep to it. */
function strays(tr: Transaction): boolean {
  const starts = new Set(tr.effects.filter((e) => e.is(throughCell)).map((e) => e.value as number));
  if (!tr.docChanged || starts.size === 0 || [...starts].every((start) => keepsTo(tr, start))) return false;
  console.warn("hne: refused an edit in a table cell that would have reached outside it", rawChanges(tr));
  return true;
}

export const cellGuard: Extension = [
  EditorState.transactionFilter.of((tr) => (strays(tr) ? [] : tr)),
  invertedEffects.of(toUndo),
];

/**
 * An undo or redo skips the filters. One that would write outside its cell, because the
 * cell has gone from under it since, is taken back in the same breath: the history moves
 * on past it and the note stays as it is.
 */
export function heldToCell(trs: readonly Transaction[]): readonly Transaction[] {
  const last = trs.at(-1);
  if (!last || !(last.isUserEvent("undo") || last.isUserEvent("redo")) || !strays(last)) return trs;
  const back = last.state.update({
    changes: last.changes.invert(last.startState.doc),
    annotations: [trusted.of(true), Transaction.addToHistory.of(false)],
    filter: false,
  });
  return [...trs, back];
}
