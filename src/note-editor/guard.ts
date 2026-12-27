// Keeps an edit made through a table cell inside that cell. The note editor's own check
// (filter.ts) counts tags that do not match, which cannot tell that two cells were joined
// or one was lost, so each of these edits is held against the table itself: the same rows
// and cells after it as before, no other byte changed, and no tag left open in the cell.
//
// The rule for undo and redo: one writes only where the cell its edit was made in certainly is
// (keep-place.ts says when that is), and otherwise the note is not touched at all. A cell not
// known to be there is not certain.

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

/** A cell the writer took out, by the note it was last in and where it started there. */
interface TakenOut {
  was: Model;
  start: number;
}

/**
 * Each cell typed into, by a number of its own: where it starts now, or -1 for good once a
 * change from outside left that uncertain. One the writer took out is not lost, since undoing
 * that brings it back.
 */
type Typed = ReadonlyMap<number, number | TakenOut>;

/** Names the cell of an edit in the history, which knows it only by a place that moves with the text. */
const cellNamed = StateEffect.define<number>();
let names = 0;

const effectsOf = <T>(tr: Transaction, kind: StateEffectType<T>): T[] =>
  tr.effects.flatMap((e) => (e.is(kind) ? [e.value] : []));

const goesBack = (tr: Transaction): boolean => tr.isUserEvent("undo") || tr.isUserEvent("redo");

/** Finds cells of one note or several in the note as it is now, reading each note once. */
function finder(state: EditorState): (was: Model, start: number) => number | null {
  const finds = new Map<Model, ReturnType<typeof follow>>();
  return (was, start) => {
    if (!finds.has(was)) finds.set(was, follow(was, modelOf(state)));
    return finds.get(was)!(start)?.from ?? null;
  };
}

/** After a change from outside each cell is looked for again, as the caret's is; the writer's own only moves them, or takes them out. */
function moveOn(typed: Typed, tr: Transaction): Typed {
  const outside = tr.annotation(Transaction.addToHistory) === false && !effectsOf(tr, throughCell).length;
  const find = finder(tr.state);
  let was: Model | undefined;
  const before = () => (was ??= modelOf(tr.startState));
  const next = (at: number | TakenOut): number | TakenOut => {
    if (typeof at !== "number") return (goesBack(tr) ? find(at.was, at.start) : null) ?? at;
    if (at < 0) return at;
    if (outside) return find(before(), at) ?? -1;
    return tr.changes.mapPos(at, -1, MapMode.TrackBefore) ?? { was: before(), start: at };
  };
  return new Map([...typed].map(([name, at]) => [name, next(at)]));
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

/**
 * Whether an edit's cell is certainly the one it would write to now. The writer's own is, made
 * where the caret is. An undo or redo goes by the name kept with it: a cell with none, or one
 * that is not where it would write, is not certain.
 */
function known(tr: Transaction, start: number): boolean {
  if (!goesBack(tr)) return true;
  const typed = tr.startState.field(typedCells, false);
  const names = effectsOf(tr, cellNamed);
  return names.length > 0 && names.every((name) => typed?.get(name) === start);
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

/** The undos and redos that were not let through. Doing one again would write what it never took out, so that goes through no cell there is. */
const refused = new WeakSet<Transaction>();

/** What the history keeps with an edit, so an undo can be held to the same cell. */
function toUndo(tr: Transaction): StateEffect<number>[] {
  if (refused.has(tr)) return [throughCell.of(-1)];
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
  if (!last || !goesBack(last) || !effectsOf(last, throughCell).length) return trs;
  if (last.docChanged && !strays(last)) return trs;
  refused.add(last);
  // the edits before it are kept by their places in the text it would have made, so the
  // history is worked out by doing it and taking it back, away from the note
  const back = last.state.update({ changes: last.changes.invert(last.startState.doc), annotations: Transaction.addToHistory.of(false), filter: false });
  const history = back.state.field(historyField);
  return [...trs.slice(0, -1), last.startState.update({ effects: stepped.reconfigure(historyField.init(() => history)), filter: false })];
}
