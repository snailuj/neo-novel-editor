// Keeps the caret in its cell when the table is changed from outside: a merge, a sync, or the
// librarian filling the table in again. Rows may have come or gone above it and other cells
// may read differently, so the cell is found again by its row's words and its column's
// heading. Where that does not settle it the caret leaves the table: a letter in the text
// below is easily moved, one in the wrong cell may never be noticed.

import { ChangeSet, EditorState, type Extension, type Transaction } from '@codemirror/state';
import { gridOf, placeField, type Place } from './cell-state.ts';
import type { Grid } from './grid.ts';
import { throughCell } from './guard.ts';
import type { Model } from './model.ts';
import { difference } from './patch.ts';
import { modelField } from './state.ts';
import { runAfter, runBefore } from './units.ts';

/** Where the i-th of some names went, or null where that cannot be told. */
export function align(was: readonly string[], now: readonly string[], i: number): number | null {
  const most = Math.min(was.length, now.length);
  let head = 0;
  while (head < most && was[head] === now[head]) head++;
  if (i < head) return i;
  let tail = 0;
  while (tail < most - head && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  if (i >= was.length - tail) return i + now.length - was.length;
  const same = now.flatMap((name, n) => (n >= head && n < now.length - tail && name === was[i] ? [n] : []));
  return same.length === 1 ? same[0]! : null;
}

const rowsOf = (grid: Grid, but: number): string[] =>
  grid.at.map((line) => line.map((i, col) => (col === but ? "" : grid.cells[i]!.text)).join("\n"));
const columnOf = (grid: Grid, col: number): string[] => grid.at.map((line) => grid.cells[line[col] ?? -1]?.text ?? "");
const headingsOf = (grid: Grid): string[] => (grid.at[0] ?? []).map((i) => grid.cells[i]!.text);

/** The row that reads differently with every other row as it was, for a cell that still says the same. */
function rowRenamed(was: Grid, now: Grid, row: number, col: number): number | null {
  const [before, after] = [rowsOf(was, -1), rowsOf(now, -1)];
  const own = columnOf(was, col)[row];
  return before.length === after.length && own && own === columnOf(now, col)[row] && before.every((words, i) => i === row || words === after[i]) ? row : null;
}

function cellNow(was: Grid, now: Grid, { row, col }: { row: number; col: number }) {
  const sameWidth = headingsOf(was).length === headingsOf(now).length;
  const column = align(headingsOf(was), headingsOf(now), col) ?? (sameWidth ? col : null);
  if (column === null) return null;
  const line = (sameWidth ? align(rowsOf(was, col), rowsOf(now, column), row) : null) ?? align(columnOf(was, 0), columnOf(now, 0), row)
    ?? (sameWidth && column === col ? rowRenamed(was, now, row, col) : null);
  return line === null ? null : (now.cells[now.at[line]?.[column] ?? -1] ?? null);
}

const tablesOf = (model: Model) => model.blocks.filter((b) => b.tag === "table");

/** Where a place in one text is in another. */
function carried(was: string, now: string, at: number): number {
  const change = difference(was, now);
  return change ? ChangeSet.of(change, was.length).mapPos(at, 1) : at;
}

interface Selected {
  anchor: number;
  head: number;
}

/** The caret in the same cell after a change, or null where that cell is gone. */
function sameCell(tr: Transaction, place: Place, after: Model): Selected | null {
  const before = tr.startState.field(modelField);
  const names = (model: Model) => tablesOf(model).map((t) => headingsOf(gridOf(model, t) ?? { cells: [], at: [] }).join("\n"));
  const tables = tablesOf(before);
  const index = align(names(before), names(after), tables.indexOf(place.table));
  const table = tablesOf(after)[index ?? (tables.length === tablesOf(after).length ? tables.indexOf(place.table) : -1)];
  const grid = table && gridOf(after, table);
  const cell = grid && cellNow(place.grid, grid, place.cell);
  if (!table || !cell) return null;
  const was = before.source.slice(place.from, place.to);
  const now = after.source.slice(table.from + cell.from, table.from + cell.to);
  // two rows can read alike but for this cell, so with a row gone or come its words must agree too
  if (was !== now && grid.at.length !== place.grid.at.length) return null;
  const to = (pos: number) => table.from + cell.from + carried(was, now, pos - place.from);
  const { anchor, head } = tr.startState.selection.main;
  return { anchor: to(anchor), head: to(head) };
}

/** The text nearest to where the table was. */
function outside(tr: Transaction, place: Place, after: Model): Selected {
  const end = tr.changes.mapPos(place.table.to, 1);
  const at = runAfter(after, end)?.from ?? runBefore(after, tr.changes.mapPos(place.table.from, -1))?.to ?? end;
  return { anchor: at, head: at };
}

export const keepPlace: Extension = EditorState.transactionFilter.of((tr) => {
  const place = tr.docChanged && !tr.selection ? tr.startState.field(placeField) : null;
  if (!place || tr.effects.some((e) => e.is(throughCell))) return tr;
  const after = tr.state.field(modelField);
  return [tr, { selection: sameCell(tr, place, after) ?? outside(tr, place, after), sequential: true }];
});
