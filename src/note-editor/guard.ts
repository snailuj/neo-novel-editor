// Keeps an edit made through a table cell inside that cell. The note editor's own check
// (filter.ts) counts tags that do not match, which cannot tell that two cells were joined
// or one was lost, so each of these edits is held against the table itself: the same rows
// and cells after it as before, no other byte changed, and no tag left open in the cell.

import { invertedEffects } from '@codemirror/commands';
import { EditorState, StateEffect, Transaction, type Extension } from '@codemirror/state';
import { defects } from './balance.ts';
import { cellStarting, keepsToCell, type CellInNote } from './grid.ts';
import { parseModel, type Range } from './model.ts';
import { modelField, rawChanges, throughCell, trusted } from './state.ts';

/** How many faults a cell's tags had before an edit, which undoing the edit may bring back. */
const faultsBefore = StateEffect.define<number>();

// HTML view keeps no model, and its undo reaches the same edits
const cellBefore = ({ startState: state }: Transaction, start: number): CellInNote | null =>
  cellStarting(state.field(modelField, false) ?? parseModel(state.sliceDoc()), start);

const contentOf = ({ table, cell }: CellInNote): Range => ({ from: table.from + cell.from, to: table.from + cell.to });

/** Whether a change keeps to the cell it says it was made through. */
function keepsTo(tr: Transaction, start: number): boolean {
  const found = cellBefore(tr, start);
  const [before, after] = [tr.startState.sliceDoc(), tr.newDoc.sliceString(0, tr.newDoc.length, "\n")];
  if (!found || !keepsToCell(before, after, rawChanges(tr), found)) return false;
  const { from, to } = contentOf(found);
  const allowed = Math.max(defects(before.slice(from, to)), ...tr.effects.filter((e) => e.is(faultsBefore)).map((e) => e.value as number));
  return defects(after.slice(from, to + after.length - before.length)) <= allowed;
}

/** What the history keeps with an edit, so an undo can be held to the same cell. */
function toUndo(tr: Transaction): StateEffect<number>[] {
  const through = tr.effects.filter((e) => e.is(throughCell));
  const faults = through.map((e) => {
    const found = cellBefore(tr, e.value);
    if (!found) return 0;
    const { from, to } = contentOf(found);
    return defects(tr.startState.sliceDoc(from, to));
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
