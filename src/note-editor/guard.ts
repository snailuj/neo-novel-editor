// Keeps an edit made through a table cell inside that cell. The note editor's own check
// (filter.ts) counts tags that do not match, which cannot tell that two cells were joined
// or one was lost, so each of these edits is held against the table itself: the same rows
// and cells after it as before, no other byte changed, and no tag left open in the cell. One
// that puts in or takes out a row or column is held to being just that (shape.ts).
//
// The rule for undo and redo: one writes only where the cells its edit stood on certainly are
// (keep-place.ts says when that is), and otherwise the note is not touched at all. Words stand
// on their own cell, and a row or column on every cell of the rows it is in and beside. A cell
// not known to be there is not certain.

import { historyField, invertedEffects, redo, undo } from '@codemirror/commands';
import { Compartment, EditorState, MapMode, StateEffect, StateField, Transaction, type Extension, type StateEffectType } from '@codemirror/state';
import { defects } from './balance.ts';
import { tableAround } from './cell-state.ts';
import { cellStarting, keepsToCell, readGrid, type CellInNote } from './grid.ts';
import { unheld } from './held-undo.ts';
import { follow, tablesIn, type Tables } from './keep-place.ts';
import { parseModel, type Model, type Range } from './model.ts';
import { madeNow, passed, wasPassed, written, writtenOver } from './outside.ts';
import { footing, LINE, oneLineApart } from './shape.ts';
import { modelField, rawChanges, readable, reshape, throughCell, type Raw } from './state.ts';

/** How many faults a cell's tags had before an edit, which undoing the edit may bring back. */
const faultsBefore = StateEffect.define<number>();

// HTML view keeps no model, and its undo reaches the same edits
const modelOf = (state: EditorState): Model => state.field(modelField, false) ?? parseModel(readable(state));
const cellBefore = ({ startState }: Transaction, start: number): CellInNote | null => cellStarting(modelOf(startState), start);

/** A cell the writer took out, by the note it was last in and where it started there. */
type TakenOut = { was: Tables; start: number };

/**
 * Each cell typed into, or that a row or column went in or out beside, by a number of its own:
 * where it starts now, or -1 for good once a change from outside left that uncertain. One the
 * writer took out is not lost, since undoing that brings it back.
 */
type Typed = ReadonlyMap<number, number | TakenOut>;

/** Names the cell of an edit in the history, which knows it only by a place that moves with the text. Between which of its cells a row or column goes is a name below zero (standsOn). */
const cellNamed = StateEffect.define<number>();
/** Names the cells an edit took out. Undoing that one edit brings them back, and nothing else does, however like them another row may be. */
const tookOut = StateEffect.define<readonly number[]>();
let names = 0;

export const effectsOf = <T>(tr: Transaction, kind: StateEffectType<T>): T[] =>
  tr.effects.flatMap((e) => (e.is(kind) ? [e.value] : []));

const goesBack = (tr: Transaction): boolean => tr.isUserEvent("undo") || tr.isUserEvent("redo");

/** Finds cells of one note or several in the note as it is now, reading each note once. */
function finder(state: EditorState): (was: Tables, start: number) => number | null {
  const finds = new Map<Tables, ReturnType<typeof follow>>();
  return (was, start) => {
    if (!finds.has(was)) finds.set(was, follow(was, modelOf(state)));
    return finds.get(was)!(start)?.from ?? null;
  };
}

/** After a change from outside each cell is looked for again, as the caret's is; the writer's own only moves them, or takes them out. */
function moveOn(typed: Typed, tr: Transaction): Typed {
  const outside = tr.annotation(Transaction.addToHistory) === false && !effectsOf(tr, throughCell).length;
  const find = finder(tr.state);
  let was: Tables | undefined;
  const before = () => (was ??= tablesIn(modelOf(tr.startState)));
  const back = effectsOf(tr, tookOut).flat();
  const next = (name: number, at: number | TakenOut): number | TakenOut => {
    if (typeof at !== "number") return (back.includes(name) ? find(at.was, at.start) : null) ?? at;
    if (at < 0) return at;
    if (outside) return find(before(), at) ?? -1;
    return tr.changes.mapPos(at, -1, MapMode.TrackBefore) ?? { was: before(), start: at };
  };
  return new Map([...typed].map(([name, at]) => [name, next(name, at)]));
}

const typedCells = StateField.define<Typed>({
  create: () => new Map(),
  update(typed, tr) {
    if (!tr.docChanged) return typed;
    const next = new Map(moveOn(typed, tr));
    const named = namesOf(next);
    for (const start of new Set(leaves(tr))) if (start >= 0 && !named.has(start)) next.set(names++, start);
    return next;
  },
});

/** The name of each cell that has one, by where it starts. */
const namesOf = (typed: Typed): Map<number | TakenOut, number> => new Map([...typed].map(([name, at]) => [at, name]));

/** Where the cells start that a row or column written in some stretches of a note stands on, and behind how many of them each stretch is, as a number below zero. */
function standsOn(model: Model, parts: readonly Range[]): number[] {
  const table = model.blocks.find((b) => b.tag === "table" && b.from <= parts[0]!.from && parts.at(-1)!.to <= b.to);
  const grid = table && readGrid(model.source.slice(table.from, table.to));
  if (!grid) return [];
  const own = parts.map(({ from, to }) => ({ from: from - table.from, to: to - table.from }));
  const cells = footing(grid, own);
  return [...cells.map((c) => table.from + c.from), ...new Set(own.map((part) => ~cells.filter((c) => c.start < part.from).length))];
}

/** Where the cells start, in the note an edit leaves, that undoing it would stand on. */
function leaves(tr: Transaction): number[] {
  if (!effectsOf(tr, reshape).length) return effectsOf(tr, throughCell);
  const parts: Range[] = [];
  tr.changes.iterChanges((_from, _to, from, to) => { parts.push({ from, to }); });
  return standsOn(modelOf(tr.state), parts);
}

/**
 * Whether the cells an edit stands on are certainly those it would write by now. The writer's
 * own are, made where the caret is. An undo or redo goes by the names kept with it: a cell with
 * none, or one that is not where it would write, is not certain.
 */
function known(tr: Transaction, starts: readonly number[]): boolean {
  if (!goesBack(tr)) return true;
  const typed = tr.startState.field(typedCells, false);
  const places = [...new Set(effectsOf(tr, cellNamed).map((name) => (name < 0 ? name : typed?.get(name))))];
  return places.length === starts.length && places.every((at, i) => at === starts[i]);
}

const contentOf = ({ table, cell }: CellInNote): Range => ({ from: table.from + cell.from, to: table.from + cell.to });

/** Whether a change keeps to the cell it says it was made through. */
function keepsTo(tr: Transaction, start: number): boolean {
  const found = cellBefore(tr, start);
  const [before, after] = [tr.startState.sliceDoc(), tr.newDoc.sliceString(0, tr.newDoc.length, "\n")];
  if (!found || !known(tr, [start]) || !keepsToCell(before, after, rawChanges(tr), found)) return false;
  const { from, to } = contentOf(found);
  const allowed = Math.max(defects(before.slice(from, to)), ...effectsOf(tr, faultsBefore));
  return defects(after.slice(from, to + after.length - before.length)) <= allowed;
}

/** Whether a table goes and leaves an empty line, or comes back in the place of that line. */
function swapsLine(model: Model, { from, to, text }: Raw): boolean {
  if (text === LINE) return model.blocks.some((b) => b.tag === "table" && b.from === from && b.to === to);
  return readGrid(text) !== null && model.source.slice(from, to) === LINE && model.runs.some((r) => r.block.from === from && r.block.to === to);
}

/** Whether an edit that says it does so puts in or takes out one row, column or table, beside the cells it was made beside. */
function keepsShape(tr: Transaction): boolean {
  const [model, changes] = [modelOf(tr.startState), rawChanges(tr)];
  const table = tableAround(model, changes[0]!.from, changes.at(-1)!.to);
  const end = (table?.to ?? 0) + tr.newDoc.length - tr.startState.doc.length;
  const kept = table
    ? oneLineApart(model.source.slice(table.from, table.to), tr.newDoc.sliceString(table.from, end, "\n"), changes.map((c) => ({ ...c, from: c.from - table.from, to: c.to - table.from })))
    : changes.length === 1 && swapsLine(model, changes[0]!);
  return kept && known(tr, standsOn(model, changes));
}

/** The undos and redos that were not let through. Doing one again would write what it never took out, so that goes through no cell there is. */
const refused = new WeakSet<Transaction>();

/** What the history keeps with an edit, so an undo can be held to the same cells. */
function toUndo(tr: Transaction): StateEffect<unknown>[] {
  if (!tr.docChanged) return [];
  if (refused.has(tr)) return [ofTable(tr) ? throughCell.of(-1) : passed];
  const [was, now] = [tr.startState.field(typedCells), tr.state.field(typedCells)];
  const out = [...was.keys()].filter((name) => typeof was.get(name) === "number" && typeof now.get(name) !== "number");
  return [...madeNow(tr), ...(out.length ? [tookOut.of(out)] : []), ...stoodOn(tr, namesOf(now))];
}

function stoodOn(tr: Transaction, named: ReturnType<typeof namesOf>): StateEffect<unknown>[] {
  const starts = leaves(tr);
  if (effectsOf(tr, reshape).length) return [reshape.of(""), ...starts.map((at) => cellNamed.of(named.get(at) ?? at))];
  const [start] = starts;
  if (start === undefined) return [];
  const found = cellBefore(tr, start);
  const faults = found ? defects(tr.startState.sliceDoc(contentOf(found).from, contentOf(found).to)) : 0;
  const name = effectsOf(tr, cellNamed)[0] ?? named.get(start);
  return [throughCell.of(start), ...(name === undefined ? [] : [cellNamed.of(name)]), ...(faults ? [faultsBefore.of(faults)] : [])];
}

const ofTable = (tr: Transaction): boolean => effectsOf(tr, throughCell).length + effectsOf(tr, reshape).length > 0;

/** Whether an edit made in the HTML is all in tables, whose rows and cells may stand for others by now. */
const inRows = (tr: Transaction): boolean =>
  tr.docChanged && rawChanges(tr).every(({ from, to }) => tableAround(modelOf(tr.startState), from, to));

/** True when a transaction says it goes through a cell, or changes a table's shape, and does not keep to that. */
function strays(tr: Transaction): boolean {
  if (!tr.docChanged || !ofTable(tr)) return false;
  if (effectsOf(tr, reshape).length ? keepsShape(tr) : [...new Set(effectsOf(tr, throughCell))].every((start) => keepsTo(tr, start))) return false;
  console.warn("hne: refused an edit in a table that would have reached outside its cell, row or column", rawChanges(tr));
  return true;
}

/** Where a refused undo puts the history that goes on without it. */
const stepped = new Compartment();

export const cellGuard: Extension = [
  typedCells,
  written,
  stepped.of([]),
  EditorState.transactionFilter.of((tr) => (strays(tr) ? [] : tr)),
  invertedEffects.of(toUndo),
];

/**
 * An undo or redo skips the filters. One that would write outside its cell, because the cell
 * has gone from under it since, never reaches the note: the history alone moves on past it.
 * So the text, what is read of it and the caret stay as they are. The caret stays too where
 * another hand has left nothing of the edit to undo. One outside a table that would write
 * over what came from outside (outside.ts) is passed over in the same way.
 */
export function heldToCell(trs: readonly Transaction[]): readonly Transaction[] {
  const last = trs.at(-1);
  if (!last || !goesBack(last)) return trs;
  const inTable = ofTable(last);
  if (!(inTable ? !last.docChanged || strays(last) : wasPassed(last) || (writtenOver(last) && !inRows(last)))) return trs;
  const past = passedOver(last);
  // a step elsewhere in the note is as if it had gone from the history, so the press does the next one
  const next: Transaction[] = [];
  if (!inTable) (last.isUserEvent("undo") ? undo : redo)({ state: past.state, dispatch: (tr) => { next.push(tr); } });
  // which may be one that the page holds, as if it had been the first
  return [...trs.slice(0, -1), past, ...heldToCell(unheld(next))];
}

/** In place of an undo or redo that is not to be done: the history alone goes on without it. */
function passedOver(last: Transaction): Transaction {
  refused.add(last);
  // the edits before it are kept by their places in the text it would have made, so the
  // history is worked out by doing it and taking it back, away from the note
  const back = last.state.update({ changes: last.changes.invert(last.startState.doc), annotations: Transaction.addToHistory.of(false), filter: false });
  const history = back.state.field(historyField);
  return last.startState.update({ effects: stepped.reconfigure(historyField.init(() => history)), filter: false });
}
