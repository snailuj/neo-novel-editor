// Moving between cells, into a table and out of it, and putting rows and columns in or out. Every
// move only sets the note's own selection; the cell's editor follows it (cells.ts).

import { cursorDocEnd, cursorDocStart, cursorPageDown, cursorPageUp, isolateHistory } from '@codemirror/commands';
import { EditorState, type Transaction, type TransactionSpec } from '@codemirror/state';
import { EditorView, type KeyBinding, type Rect } from '@codemirror/view';
import { cellEditors, enterCell, gridOf, placeField, typedInto, wordsIn, type Place } from './cell-state.ts';
import { dropSpare, type Edit } from './edits.ts';
import { sound } from './filter.ts';
import { above, below, type Cell, type Grid } from './grid.ts';
import { outOfSight } from './host.ts';
import { openDrawn } from './links.ts';
import { held, takeBack } from './mend.ts';
import { parseCell, type Elem, type Model, type Range, type Run } from './model.ts';
import { moveLeft, moveRight } from './motion.ts';
import { dropRest } from './press.ts';
import { offers, reshaped, type Act } from './shape.ts';
import { inSource, modelField, rawChanges, reshape, setComposed, trusted } from './state.ts';
import { cellsOf, inTheWay, tableBox } from './table-widget.ts';
import { nextUnit, outsideLink, prevUnit, runAfter, runAt, runBefore } from './units.ts';
import { showSource } from './widgets.ts';

/** On from here, or back. */
type Way = 1 | -1;
/** Does the move and says so, or leaves the key to do what it does in any text. */
export type Move = (note: EditorView) => boolean;

/** The line a run of ups and downs keeps to, however short the cells on the way. */
const kept = new WeakMap<EditorView, { at: number; x: number }>();

const middle = (rect: Rect): number => (rect.top + rect.bottom) / 2;

function caretX(note: EditorView, view: EditorView): number | null {
  const goal = kept.get(note);
  const { head } = note.state.selection.main;
  return goal?.at === head ? goal.x : (view.coordsAtPos(view.state.selection.main.head)?.left ?? null);
}

/** Slides the caret along its line to an x on screen. */
function slide(note: EditorView, view: EditorView, x: number | null, within: { from: number; to: number }): void {
  const at = view.coordsAtPos(view.state.selection.main.head);
  if (x === null || !at) return;
  const pos = view.posAtCoords({ x, y: middle(at) }, false);
  view.dispatch({ selection: { anchor: Math.min(Math.max(pos, within.from), within.to) } });
  kept.set(note, { at: note.state.selection.main.head, x });
}

/** Whether the caret is on the last line on screen of a stretch of text, or going back its first. */
function onEdgeLine(view: EditorView, run: { from: number; to: number }, way: Way): boolean {
  // an empty line is one line, though its two sides are measured apart
  if (run.from === run.to) return true;
  const { head, assoc } = view.state.selection.main;
  const caret = view.coordsAtPos(head, assoc < 0 ? -1 : 1);
  const edge = way > 0 ? view.coordsAtPos(run.to, -1) : view.coordsAtPos(run.from, 1);
  return !caret || !edge || (way > 0 ? middle(caret) > edge.top : middle(caret) < edge.bottom);
}

/** Behind the last thing seen, where typing goes on in the same format but not in the same link. */
function endOf(content: string): number {
  const model = parseCell(content);
  const run = model.runs[0];
  return run ? outsideLink(model, prevUnit(model, run, run.to)?.to ?? run.from) : wordsIn(content).to;
}

/** The note's editor, or no more than what it holds. */
type Held = Pick<EditorView, "state">;

/** Where the caret stands at one end of a cell's words. */
function spotIn(note: Held, table: Elem, cell: Cell, end: "start" | "end"): number {
  const from = table.from + cell.from;
  const content = note.state.sliceDoc(from, table.from + cell.to);
  return from + (end === "start" || cell.blocks ? wordsIn(content).from : endOf(content));
}

function toCell(note: EditorView, table: Elem, cell: Cell, end: "start" | "end"): void {
  note.dispatch({ selection: { anchor: spotIn(note, table, cell, end) }, effects: enterCell.of(null), scrollIntoView: true, userEvent: "select" });
}

/** Up or down into a cell, keeping the x. */
function dropInto(note: EditorView, table: Elem, cell: Cell, way: Way, x: number | null): void {
  toCell(note, table, cell, way > 0 ? "start" : "end");
  const view = cellEditors.get(note);
  if (view) slide(note, view, x, { from: 0, to: view.state.doc.length });
}

/** The cell a table is gone into by, and the end of its words. */
const entry = ({ cells }: Grid, way: Way): [Cell, "start" | "end"] => (way > 0 ? [cells[0]!, "start"] : [cells.at(-1)!, "end"]);

/** The next thing seen in a line, or none at its edge, where there may still be something the page hides. */
function unitPast(state: EditorState, run: Run, pos: number, way: Way): Range | null {
  const model = state.field(modelField);
  const next = (at: number): Range | null => {
    const unit = (way > 0 ? nextUnit : prevUnit)(model, run, at);
    const sign = unit && hidden.find((s) => s.from <= unit.from && unit.to <= s.to);
    return sign ? next(way > 0 ? sign.to : sign.from) : unit;
  };
  const hidden = state.facet(outOfSight).flatMap((spans) => spans(state));
  return next(pos);
}

type Stop = { run: Run } | { table: Elem; grid: Grid };

/** The nearest text past a place that is not the text the place is in, which can be empty. */
const nextText = (model: Model, pos: number, way: Way, own: Run | null = null): Run | null =>
  (way > 0 ? model.runs.find((r) => r.from >= pos && r !== own) : model.runs.findLast((r) => r.to <= pos && r !== own)) ?? null;

/** The nearest text or table past a place, and past the text it is in. */
function nextStop(note: Held, model: Model, pos: number, way: Way, own: Run | null = null): Stop | null {
  const run = nextText(model, pos, way, own);
  const between = (b: Elem) => (way > 0 ? b.from >= pos && (!run || b.to <= run.from) : b.to <= pos && (!run || b.from >= run.to));
  const tables = model.blocks.filter((b) => b.tag === "table" && between(b) && typedInto(note.state, b));
  for (const table of way > 0 ? tables : tables.reverse()) {
    const grid = gridOf(model, table);
    if (grid) return { table, grid };
  }
  return run && { run };
}

/** The cell of a table's first or last row nearest to an x on screen. */
function cellUnder(note: EditorView, { table, grid }: { table: Elem; grid: Grid }, way: Way, x: number | null): Cell {
  const line = (way > 0 ? grid.at[0] : grid.at.at(-1)) ?? [];
  const box = tableBox(note, table);
  const shown = box ? cellsOf(box) : [];
  const beside = (i: number): number => {
    const rect = shown[i]?.getBoundingClientRect();
    return !rect || x === null ? i : Math.max(rect.left - x, x - rect.right, 0);
  };
  return grid.cells[line.toSorted((a, b) => beside(a) - beside(b) || a - b)[0] ?? 0]!;
}

function toText(note: EditorView, run: Run, way: Way, x: number | null = null): void {
  note.dispatch({ selection: { anchor: way > 0 ? run.from : run.to }, scrollIntoView: true, userEvent: "select" });
  slide(note, note, x, run);
}

/** Out of a table, to the text or table past it. With nothing below, beside it, where typing starts a paragraph. */
function leave(note: EditorView, table: Elem, way: Way, x: number | null = null, vertical = false): void {
  const model = note.state.field(modelField);
  const stop = nextStop(note, model, way > 0 ? table.to : table.from, way);
  if (stop && "run" in stop) toText(note, stop.run, way, x);
  else if (stop && vertical) dropInto(note, stop.table, cellUnder(note, stop, way, x), way, x);
  else if (stop) toCell(note, stop.table, ...entry(stop.grid, way));
  else if (way > 0) note.dispatch({ selection: { anchor: table.to }, scrollIntoView: true, userEvent: "select" });
}

const inPlace = (move: (note: EditorView, place: Place) => boolean): Move => (note) => {
  const place = note.state.field(placeField, false);
  return !!place && move(note, place);
};

const GONE: Partial<Record<Act, string>> = { "remove-row": "Row removed.", "remove-column": "Column removed.", "remove-table": "Table removed." };

/**
 * Puts in or takes out a row or column by the caret's cell, or takes out the table, as one step of
 * its own. False where that cannot be. The caret goes to a column of a new row. The keyboard goes
 * with it, but not from a button that a key pressed: there the same key can press it again.
 */
export function alter(note: EditorView, act: Act, col = 0, byKey = false): boolean {
  const { state } = note;
  const place = state.field(placeField, false);
  if (!place || !offers(place.grid, place.cell, act) || inTheWay(place, act)) return false;
  const { table, grid, cell } = place;
  const { changes: edits, to, into } = reshaped(state.sliceDoc(table.from, table.to), grid, cell, act, col);
  const changes = state.changes(edits.map((c) => ({ ...c, from: table.from + c.from, to: table.from + c.to })));
  const anchor = to ? changes.mapPos(spotIn(note, table, to, "end"), -1) : changes.mapPos(table.from + into!.change.from, -1) + into!.at;
  const said = GONE[act] ?? (byKey ? `${act.startsWith("row") ? "Row" : "Column"} added. Press Esc to type in it.` : "");
  const tr = state.update({
    changes,
    selection: { anchor },
    // with the table goes the line under it that would say so
    effects: [reshape.of(said), ...(act === "remove-table" ? [EditorView.announce.of(said)] : byKey ? [] : [enterCell.of(null)])],
    annotations: [trusted.of(true), isolateHistory.of("full")],
    scrollIntoView: !byKey,
    userEvent: act in GONE ? "delete.table" : "input.table",
  });
  // said again, the caret's place is what the history has a redo go to
  note.dispatch([tr, tr.state.update({ selection: tr.newSelection })]);
  return tr.docChanged;
}

/** Along the row to the next cell and on to the next row, out of the table past the last one. */
const step = (way: Way, end: "start" | "end") => (note: EditorView, { table, grid, cell }: Place): boolean => {
  const next = grid.cells[cell.index + way];
  if (next) toCell(note, table, next, end);
  else leave(note, table, way);
  return true;
};

/** Left or right: through the cell's words first. A cell that is not typed into is crossed in one press. */
const across = (way: Way) => inPlace((note, place) => {
  const view = cellEditors.get(note);
  if (view && !place.lock) {
    const { head, empty } = view.state.selection.main;
    const run = runAt(view.state.field(modelField), head);
    if (!empty || (run && unitPast(view.state, run, head, way))) return false;
  }
  return step(way, way > 0 ? "start" : "end")(note, place);
});

const updown = (way: Way) => inPlace((note, place) => {
  const view = cellEditors.get(note);
  if (view && !place.lock && !onEdgeLine(view, { from: 0, to: view.state.doc.length }, way)) return false;
  const x = caretX(note, view ?? note);
  const next = (way > 0 ? below : above)(place.grid, place.cell);
  if (next) dropInto(note, place.table, next, way, x);
  else leave(note, place.table, way, x, true);
  return true;
});

/** Whether the caret's row, the lowest one of a joined cell, holds nothing to see. */
const inBlank = (note: EditorView, { table, grid, cell }: Place): boolean => grid.at[cell.row + cell.rowSpan - 1]!.every((i) =>
  /^(?:\s|&nbsp;|<br\s*\/?>)*$/i.test(note.state.sliceDoc(table.from + grid.cells[i]!.from, table.from + grid.cells[i]!.to)));

/** On past the last row: into a new one, or, from one left blank, to the text, and the blank row goes if the body has others. False where no row can be added. One press does one of these, however long it is held. */
function pastEnd(note: EditorView, place: Place, col: number): boolean {
  if (inBlank(note, place)) {
    alter(note, "remove-row");
    leave(note, note.state.field(placeField)!.table, 1);
  } else if (!alter(note, "row-below", col)) return false;
  dropRest(note);
  return true;
}

const tab = inPlace((note, place) => (place.cell.index === place.grid.cells.length - 1 && pastEnd(note, place, 0)) || step(1, "end")(note, place));

/** Enter goes down a cell, as filling in a column does. Where there can be no row to go to it stays, so a second press makes no paragraph. */
const enter = inPlace((note, place) => {
  if (place.lock === "blocks") showSource(note, place.table.from, place.table.to - place.table.from);
  else {
    const next = below(place.grid, place.cell);
    if (next) toCell(note, place.table, next, "end");
    else if (place.cell.row + place.cell.rowSpan === place.grid.at.length) pastEnd(note, place, place.cell.col);
  }
  return true;
});

/** Back to the text: below the table, or above one that ends the note. */
const escape = inPlace((note, { table }) => {
  const model = note.state.field(modelField);
  const under = runAfter(model, table.to);
  const over = runBefore(model, table.from);
  if (under || over) toText(note, (under ?? over)!, under ? 1 : -1);
  else note.dispatch({ selection: { anchor: table.to } });
  return true;
});

/** In a cell that is only read, the link is opened from anywhere in it. */
const openName = inPlace((note, place) => {
  const box = place.lock && tableBox(note, place.table);
  const link = box && cellsOf(box)[place.cell.index]!.querySelector("[data-href], [data-name]");
  return !!link && openDrawn(note, link, false);
});

/** The strip under the table, for a keyboard. */
const toStrip = inPlace((note, { table }) => {
  tableBox(note, table)?.querySelector<HTMLElement>(".hne-table-strip button:not([hidden])")?.focus();
  return true;
});

/** What each key does in a cell before anything else gets it. */
export const cellMoves: readonly (readonly [string, Move])[] = [
  ["Tab", tab],
  ["Shift-Tab", inPlace(step(-1, "end"))],
  ["Enter", enter],
  ["Mod-Enter", openName],
  ["ArrowLeft", across(-1)],
  ["ArrowRight", across(1)],
  ["ArrowUp", updown(-1)],
  ["ArrowDown", updown(1)],
  ["PageUp", cursorPageUp],
  ["PageDown", cursorPageDown],
  ["Mod-Home", cursorDocStart],
  ["Mod-End", cursorDocEnd],
  ["Escape", escape],
  ["Alt-F10", toStrip],
];

const edgeOf = (run: Run | null, head: number, way: Way): number => (run ? (way > 0 ? run.to : run.from) : head);

/** An arrow at the edge of the text next to a table goes in, instead of over it. */
const inward = (way: Way, vertical: boolean): Move => (note) => {
  const { head, empty } = note.state.selection.main;
  if (!empty || inSource(note.state)) return false;
  const model = note.state.field(modelField);
  const run = runAt(model, head);
  const more = run && (vertical ? !onEdgeLine(note, run, way) : !!unitPast(note.state, run, head, way));
  const stop = more ? null : nextStop(note, model, edgeOf(run, head, way), way, run);
  if (!stop || "run" in stop) return false;
  const x = vertical ? caretX(note, note) : null;
  if (vertical) dropInto(note, stop.table, cellUnder(note, stop, way, x), way, x);
  else toCell(note, stop.table, ...entry(stop.grid, way));
  return true;
};

/** Whether a table is the next thing past a place in the text. */
function tableNext(model: Model, pos: number, way: Way, own: Run | null): boolean {
  const text = nextText(model, pos, way, own);
  const block = way > 0 ? model.blocks.find((b) => b.from >= pos) : model.blocks.findLast((b) => b.to <= pos);
  return block?.tag === "table" && (!text || (way > 0 ? block.to <= text.from : text.to <= block.from));
}

/** The caret in the text next to a table: its line, or null beside a table that has none, and the edge of that. */
interface Beside {
  model: Model;
  run: Run | null;
  head: number;
  edge: number;
}

function besideTable(state: EditorState, way: Way): Beside | null {
  const { head, empty } = state.selection.main;
  if (!empty || state.readOnly || inSource(state) || state.field(placeField, false)) return null;
  const model = state.field(modelField);
  const run = runAt(model, head);
  const edge = edgeOf(run, head, way);
  if (run && unitPast(state, run, head, way)) return null;
  return tableNext(model, edge, way, run) ? { model, run, head, edge } : null;
}

/** The edit that takes the caret's line with it where that is an empty paragraph and not the last text on its side of the table. */
function leaveLine({ model, run }: Beside, way: Way, to: number): Edit {
  const back = way > 0 ? -1 : 1;
  const spare = run && nextText(model, edgeOf(run, to, back), back, run) ? dropSpare(model, run, to) : null;
  return spare && sound(model.source, spare) ? spare : { changes: [], cursor: to };
}

/**
 * What deleting does at the edge of the text next to a table, or null elsewhere. It never takes
 * the table: the caret goes where the arrow would take it, and an empty paragraph it leaves goes,
 * but for the last text on that side of the table. A table is deleted by selecting it.
 */
function erasedBeside(state: EditorState, way: Way): TransactionSpec | null {
  const at = besideTable(state, way);
  // a bracket just typed there is taken back first
  if (!at || (way < 0 && takeBack(at.model, state.field(held), at.head))) return null;
  const stop = nextStop({ state }, at.model, at.edge, way, at.run);
  const into = stop && "table" in stop ? spotIn({ state }, stop.table, ...entry(stop.grid, way)) : null;
  const to = into ?? (way > 0 ? moveRight : moveLeft)(at.model, at.head);
  if (to === at.head) return {};
  const { changes, cursor } = leaveLine(at, way, to);
  return {
    changes,
    selection: { anchor: cursor },
    effects: into === null ? [] : enterCell.of(null),
    annotations: trusted.of(true),
    scrollIntoView: true,
    userEvent: changes.length ? `delete.${way > 0 ? "forward" : "backward"}` : "select",
  };
}

const eraseBeside = (way: Way): Move => (note) => {
  const spec = erasedBeside(note.state, way);
  if (!spec) return false;
  note.dispatch(spec);
  // held to clear the line, it would go on to clear the cell
  dropRest(note);
  return true;
};

/** Whether an edit in the text writes in a table the caret is not in. */
function reachesTable(tr: Transaction, head: number): boolean {
  const changes = rawChanges(tr);
  return tr.startState.field(modelField).blocks.some((b) =>
    b.tag === "table" && (head <= b.from || head >= b.to) && changes.some((c) => c.from < b.to && c.to > b.from));
}

/**
 * Holds every other way to delete with nothing selected to the same, such as a Mac's Cmd and
 * Backspace, or Ctrl and K. One that would reach a table from further off in the text does nothing.
 */
export const keepsTables = EditorState.transactionFilter.of((tr) => {
  const { startState: state } = tr;
  const { head, empty } = state.selection.main;
  // the way made for text composed over other text is no deletion
  if (tr.effects.some((e) => e.is(setComposed))) return tr;
  if (!tr.docChanged || !tr.isUserEvent("delete") || !empty || inSource(state) || state.field(placeField, false)) return tr;
  return erasedBeside(state, tr.isUserEvent("delete.forward") ? 1 : -1) ?? (reachesTable(tr, head) ? [] : tr);
});

/** The same for a phone's keyboard, and for a key the browser takes as one that deletes and the editor does not. */
export const erasesBeside = EditorView.domEventHandlers({
  beforeinput(event, note) {
    const way = /^delete\w*(Backward|Forward)$/.exec(event.inputType)?.[1];
    if (!way || !eraseBeside(way === "Forward" ? 1 : -1)(note)) return false;
    event.preventDefault();
    return true;
  },
});

export const textMoves: readonly KeyBinding[] = [
  { key: "Backspace", run: eraseBeside(-1), shift: eraseBeside(-1) },
  { key: "Mod-Backspace", mac: "Alt-Backspace", run: eraseBeside(-1) },
  { key: "Delete", run: eraseBeside(1) },
  { key: "Mod-Delete", mac: "Alt-Delete", run: eraseBeside(1) },
  { key: "ArrowUp", run: inward(-1, true) },
  { key: "ArrowDown", run: inward(1, true) },
  { key: "ArrowLeft", run: inward(-1, false) },
  { key: "ArrowRight", run: inward(1, false) },
];
