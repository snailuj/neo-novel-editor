// Moving between cells, into a table and out of it. Every move only sets the note's own
// selection; the cell's editor follows it (cells.ts).

import { cursorDocEnd, cursorDocStart, cursorPageDown, cursorPageUp } from '@codemirror/commands';
import type { EditorView, Rect } from '@codemirror/view';
import { cellEditors, enterCell, gridOf, placeField, typedInto, wordsIn, type Place } from './cell-state.ts';
import { above, below, type Cell, type Grid } from './grid.ts';
import { noteHost } from './host.ts';
import { linkAt } from './links.ts';
import { parseCell, type Elem, type Model, type Run } from './model.ts';
import { inSource, modelField } from './state.ts';
import { cellsOf, tableBox } from './table-widget.ts';
import { nextUnit, prevUnit, runAfter, runAt, runBefore } from './units.ts';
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
  const { head, assoc } = view.state.selection.main;
  const caret = view.coordsAtPos(head, assoc < 0 ? -1 : 1);
  const edge = way > 0 ? view.coordsAtPos(run.to, -1) : view.coordsAtPos(run.from, 1);
  return !caret || !edge || (way > 0 ? middle(caret) > edge.top : middle(caret) < edge.bottom);
}

/** Behind the last thing seen, where typing goes on in the same format. */
function endOf(content: string): number {
  const model = parseCell(content);
  const run = model.runs[0];
  return run ? (prevUnit(model, run, run.to)?.to ?? run.from) : wordsIn(content).to;
}

function toCell(note: EditorView, table: Elem, cell: Cell, end: "start" | "end"): void {
  const from = table.from + cell.from;
  const content = note.state.sliceDoc(from, table.from + cell.to);
  const at = end === "start" || cell.blocks ? wordsIn(content).from : endOf(content);
  note.dispatch({ selection: { anchor: from + at }, effects: enterCell.of(null), scrollIntoView: true, userEvent: "select" });
}

/** Up or down into a cell, keeping the x. */
function dropInto(note: EditorView, table: Elem, cell: Cell, way: Way, x: number | null): void {
  toCell(note, table, cell, way > 0 ? "start" : "end");
  const view = cellEditors.get(note);
  if (view) slide(note, view, x, { from: 0, to: view.state.doc.length });
}

type Stop = { run: Run } | { table: Elem; grid: Grid };

/** The nearest text or table past a place. */
function nextStop(note: EditorView, model: Model, pos: number, way: Way): Stop | null {
  const run = way > 0 ? runAfter(model, pos) : runBefore(model, pos);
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
  else if (stop) toCell(note, stop.table, way > 0 ? stop.grid.cells[0]! : stop.grid.cells.at(-1)!, way > 0 ? "start" : "end");
  else if (way > 0) note.dispatch({ selection: { anchor: table.to }, scrollIntoView: true, userEvent: "select" });
}

const inPlace = (move: (note: EditorView, place: Place) => boolean): Move => (note) => {
  const place = note.state.field(placeField, false);
  return !!place && move(note, place);
};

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
    const model = view.state.field(modelField);
    const { head, empty } = view.state.selection.main;
    const run = runAt(model, head);
    if (!empty || (run && (way > 0 ? nextUnit : prevUnit)(model, run, head))) return false;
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

/** Enter goes down a cell, as filling in a column does. In the last row it stays, so a second press makes no paragraph. */
const enter = inPlace((note, place) => {
  if (place.lock === "blocks") showSource(note, place.table.from, place.table.to - place.table.from);
  else {
    const next = below(place.grid, place.cell);
    if (next) toCell(note, place.table, next, "end");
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
  const href = box ? linkAt(cellsOf(box)[place.cell.index]!.querySelector("[data-href]")) : null;
  if (href !== null) note.state.facet(noteHost).openLink(href, false);
  return href !== null;
});

/** The strip under the table, for a keyboard. */
const toStrip = inPlace((note, { table }) => {
  tableBox(note, table)?.querySelector<HTMLElement>(".hne-table-more")?.focus();
  return true;
});

/** What each key does in a cell before anything else gets it. */
export const cellMoves: readonly (readonly [string, Move])[] = [
  ["Tab", inPlace(step(1, "end"))],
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

/** An arrow at the edge of the text next to a table goes in, instead of over it. */
const inward = (way: Way, vertical: boolean): Move => (note) => {
  const { head, empty } = note.state.selection.main;
  if (!empty || inSource(note.state)) return false;
  const model = note.state.field(modelField);
  const run = runAt(model, head);
  const more = run && (vertical ? !onEdgeLine(note, run, way) : !!(way > 0 ? nextUnit : prevUnit)(model, run, head));
  const stop = more ? null : nextStop(note, model, run ? (way > 0 ? run.to : run.from) : head, way);
  if (!stop || "run" in stop) return false;
  const x = vertical ? caretX(note, note) : null;
  if (vertical) dropInto(note, stop.table, cellUnder(note, stop, way, x), way, x);
  else toCell(note, stop.table, way > 0 ? stop.grid.cells[0]! : stop.grid.cells.at(-1)!, way > 0 ? "start" : "end");
  return true;
};

export const textMoves = [
  { key: "ArrowUp", run: inward(-1, true) },
  { key: "ArrowDown", run: inward(1, true) },
  { key: "ArrowLeft", run: inward(-1, false) },
  { key: "ArrowRight", run: inward(1, false) },
];
