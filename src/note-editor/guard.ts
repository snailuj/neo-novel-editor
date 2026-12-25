// Keeps an edit made through a table cell inside that cell. The note editor's own check
// (filter.ts) counts tags that do not match, which cannot tell that two cells were joined
// or one was lost, so each of these edits is held against the table itself: the same rows
// and cells after it as before, no other byte changed, and no tag left open in the cell.

import { historyField, invertedEffects } from '@codemirror/commands';
import { Compartment, EditorState, MapMode, StateEffect, StateField, Transaction, type Extension, type StateEffectType } from '@codemirror/state';
import { defects } from './balance.ts';
import { cellStarting, keepsToCell, type CellInNote } from './grid.ts';
import { follow } from './keep-place.ts';
import { parseModel, type Model, type Range } from './model.ts';
import { modelField, rawChanges, throughCell } from './state.ts';

/** How many faults a cell's tags had before an edit, which undoing the edit may bring back. */
const faultsBefore = StateEffect.define<number>();

// HTML view keeps no model, and its undo reaches the same edits
const modelOf = (state: EditorState): Model => state.field(modelField, false) ?? parseModel(state.sliceDoc());
const cellBefore = ({ startState }: Transaction, start: number): CellInNote | null => cellStarting(modelOf(startState), start);

/** Where each cell typed into starts now, by a number of its own, or -1 once a change from outside left that uncertain. */
type Typed = ReadonlyMap<number, number>;

/** Names the cell of an edit in the history, which knows it only by a place that moves with the text. */
const cellNamed = StateEffect.define<number>();
let names = 0;

const effectsOf = <T>(tr: Transaction, kind: StateEffectType<T>): T[] =>
  tr.effects.flatMap((e) => (e.is(kind) ? [e.value] : []));

/** After a change from outside each cell is looked for again, as the caret's is; the writer's own only moves them. */
function moveOn(typed: Typed, tr: Transaction): Typed {
  const outside = tr.annotation(Transaction.addToHistory) === false && !effectsOf(tr, throughCell).length;
  const find = outside && typed.size ? follow(modelOf(tr.startState), modelOf(tr.state)) : null;
  const out = new Map<number, number>();
  for (const [name, start] of typed) {
    const now = find ? (find(start)?.from ?? -1) : start < 0 ? -1 : tr.changes.mapPos(start, -1, MapMode.TrackDel);
    // one the writer took out can come back by an undo, at the place the history keeps
    if (now !== null) out.set(name, now);
  }
  return out;
}

const typedCells = StateField.define<Typed>({
  create: () => new Map(),
  update(typed, tr) {
    if (!tr.docChanged) return typed;
    const next = new Map(moveOn(typed, tr));
    for (const start of effectsOf(tr, throughCell)) if (nameAt(next, start) === null) next.set(names++, start);
    return next;
  },
});

const nameAt = (typed: Typed, start: number): number | null => [...typed].find(([, at]) => at === start)?.[0] ?? null;

/** Whether the cell an undo or redo was made in is certainly the one it would write to now. */
function known(tr: Transaction, start: number): boolean {
  const typed = tr.startState.field(typedCells, false);
  const [name] = effectsOf(tr, cellNamed);
  const now = name === undefined ? undefined : typed?.get(name);
  return now === undefined || now === start;
}

const contentOf = ({ table, cell }: CellInNote): Range => ({ from: table.from + cell.from, to: table.from + cell.to });

/** Whether a change keeps to the cell it says it was made through. */
function keepsTo(tr: Transaction, start: number): boolean {
  const found = cellBefore(tr, start);
  const [before, after] = [tr.startState.sliceDoc(), tr.newDoc.sliceString(0, tr.newDoc.length, "\n")];
  if (!found || !known(tr, start) || !keepsToCell(before, after, rawChanges(tr), found)) return false;
  const { from, to } = contentOf(found);
  const allowed = Math.max(defects(before.slice(from, to)), ...effectsOf(tr, faultsBefore));
  return defects(after.slice(from, to + after.length - before.length)) <= allowed;
}

/** What the history keeps with an edit, so an undo can be held to the same cell. */
function toUndo(tr: Transaction): StateEffect<number>[] {
  const [start] = effectsOf(tr, throughCell);
  if (start === undefined || !tr.docChanged) return [];
  const found = cellBefore(tr, start);
  const faults = found ? defects(tr.startState.sliceDoc(contentOf(found).from, contentOf(found).to)) : 0;
  const name = effectsOf(tr, cellNamed)[0] ?? nameAt(tr.state.field(typedCells), start);
  return [throughCell.of(start), ...(name === null ? [] : [cellNamed.of(name)]), ...(faults ? [faultsBefore.of(faults)] : [])];
}

/** True when a transaction says it goes through a cell and does not keep to it. */
function strays(tr: Transaction): boolean {
  const starts = new Set(effectsOf(tr, throughCell));
  if (!tr.docChanged || starts.size === 0 || [...starts].every((start) => keepsTo(tr, start))) return false;
  console.warn("hne: refused an edit in a table cell that would have reached outside it", rawChanges(tr));
  return true;
}

/** Where a refused undo puts the history that goes on without it. */
const stepped = new Compartment();

export const cellGuard: Extension = [
  typedCells,
  stepped.of([]),
  EditorState.transactionFilter.of((tr) => (strays(tr) ? [] : tr)),
  invertedEffects.of(toUndo),
];

/**
 * An undo or redo skips the filters. One that would write outside its cell, because the cell
 * has gone from under it since, never reaches the note: the history alone moves on past it.
 * So the text, what is read of it and the caret stay as they are. The caret stays too where
 * another hand has left nothing of the edit to undo.
 */
export function heldToCell(trs: readonly Transaction[]): readonly Transaction[] {
  const last = trs.at(-1);
  if (!last || !(last.isUserEvent("undo") || last.isUserEvent("redo")) || !effectsOf(last, throughCell).length) return trs;
  if (last.docChanged && !strays(last)) return trs;
  // the edits before it are kept by their places in the text it would have made, so the
  // history is worked out by doing it and taking it back, away from the note
  const back = last.state.update({ changes: last.changes.invert(last.startState.doc), annotations: Transaction.addToHistory.of(false), filter: false });
  const history = back.state.field(historyField);
  return [...trs.slice(0, -1), last.startState.update({ effects: stepped.reconfigure(historyField.init(() => history)), filter: false })];
}
