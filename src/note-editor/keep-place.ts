// The rule: a cell is still the same one after a change from outside only when its row is the
// one row in the note with its words under its headings, before the change and after it, or
// when all that changed in the note's tables is the words of one cell. The caret of any other
// cell goes to the text below its table, where a letter is easily moved: one typed into the
// wrong cell may never be noticed. Undo holds the cells it remembers to the same (guard.ts).

import { ChangeSet, EditorSelection, EditorState, type Extension, type Transaction } from '@codemirror/state';
import { gridOf, placeField, tableAround, type Place } from './cell-state.ts';
import type { Cell, Grid } from './grid.ts';
import type { Model, Range } from './model.ts';
import { difference } from './patch.ts';
import { modelField, throughCell } from './state.ts';
import { runAfter, runBefore } from './units.ts';

interface Table {
  from: number;
  grid: Grid;
  /** What each cell holds, tags and all: two links can read alike and go to different pages. */
  held: string[];
  /** Each column's heading, or null where the first row is not one of headings. */
  heads: (string | null)[];
}

interface Row {
  table: Table;
  row: number;
}

/** A cell of a note, and where it is among them all. */
interface Spot {
  table: Table;
  cell: Cell;
}

function read(model: Model): Table[] {
  return model.blocks.filter((b) => b.tag === "table").flatMap((b) => {
    const grid = gridOf(model, b);
    if (!grid) return [];
    const held = grid.cells.map((c) => model.source.slice(b.from + c.from, b.from + c.to).replace(/\s+/g, " ").trim());
    const heads = Array.from({ length: Math.max(...grid.at.map((line) => line.length)) }, (_, col) => {
      const top = grid.at[0]![col];
      return top !== undefined && grid.cells[top]!.heading ? held[top]! : null;
    });
    return [{ from: b.from, grid, held, heads }];
  });
}

const at = ({ table, row }: Row, col: number): string => table.held[table.grid.at[row]?.[col] ?? -1] ?? "";

/** The columns two tables share, in pairs, or null where one has not all the headings of the other. */
function columns(a: Table, b: Table): [number, number][] | null {
  if (a.heads.length === b.heads.length && a.heads.every((h, i) => h === b.heads[i])) return a.heads.map((_, i) => [i, i]);
  const [few, many] = a.heads.length <= b.heads.length ? [a, b] : [b, a];
  const once = (table: Table, head: string | null) => head !== null && table.heads.filter((h) => h === head).length === 1;
  if (!few.heads.every((h) => once(few, h) && once(many, h))) return null;
  return few.heads.map((h) => [a.heads.indexOf(h), b.heads.indexOf(h)]);
}

/** The rows with some words, and the same ones, under the headings they share with a row. */
function alike(tables: readonly Table[], own: Row): Row[] {
  return tables.flatMap((table) => {
    const shared = columns(own.table, table);
    if (!shared?.some(([col]) => at(own, col))) return [];
    return table.grid.at.flatMap((_, row) => (shared.every(([a, b]) => at(own, a) === at({ table, row }, b)) ? [{ table, row }] : []));
  });
}

const spots = (tables: readonly Table[]): Spot[] => tables.flatMap((table) => table.grid.cells.map((cell) => ({ table, cell })));
const heldBy = ({ table, cell }: Spot): string => table.held[cell.index]!;

/** The cells before and after in pairs, where no more than the words of one changed, and which that was. */
function oneChanged(before: readonly Table[], after: readonly Table[]): { now: Spot[]; changed: number } | null {
  const [was, now] = [spots(before), spots(after)];
  const lies = ({ table, cell }: Spot, tables: readonly Table[]) => [tables.indexOf(table), cell.row, cell.col, cell.rowSpan, cell.colSpan].join();
  if (was.length !== now.length || was.some((spot, i) => lies(spot, before) !== lies(now[i]!, after))) return null;
  const changed = was.flatMap((spot, i) => (heldBy(spot) === heldBy(now[i]!) ? [] : [i]));
  return changed.length > 1 ? null : { now, changed: changed[0] ?? -1 };
}

/** Whether a row has words in some cell but one, and so is known without it. */
const namedWithout = ({ table, cell }: Spot, but: Cell): boolean =>
  table.grid.at[cell.row]!.some((i) => i !== but.index && table.held[i]);

/** Finds the cells of one note in a later version of it: where the cell whose words start at a place is now, if that is certain. */
export function follow(was: Model, now: Model): (start: number) => Range | null {
  const [before, after] = [read(was), read(now)];
  const one = oneChanged(before, after);
  const all = spots(before);
  const range = ({ table, cell }: Spot): Range => ({ from: table.from + cell.from, to: table.from + cell.to });
  return (start) => {
    const index = all.findIndex(({ table, cell }) => table.from + cell.from === start);
    const own = all[index];
    if (!own) return null;
    const { table, cell } = own;
    if (one) {
      const other = one.changed < 0 ? null : all[one.changed]!;
      const ownRow = other?.table === table && other.cell.row === cell.row;
      return ownRow && !namedWithout(own, other.cell) ? null : range(one.now[index]!);
    }
    const [only, ...more] = alike(after, { table, row: cell.row });
    if (!only || more.length || alike(before, only).length !== 1) return null;
    const column = columns(table, only.table)!.find(([col]) => col === cell.col)?.[1];
    const found = only.table.grid.cells[only.table.grid.at[only.row]![column ?? -1] ?? -1];
    return found ? range({ table: only.table, cell: found }) : null;
  };
}

/** The caret's selection in the same cell after a change, or null where that cell cannot be told. */
function inSameCell(tr: Transaction, place: Place, after: Model): EditorSelection | null {
  const before = tr.startState.field(modelField);
  const cell = follow(before, after)(place.from);
  if (!cell) return null;
  const change = difference(before.source.slice(place.from, place.to), after.source.slice(cell.from, cell.to));
  const { anchor, head } = tr.startState.selection.main;
  const mapped = EditorSelection.single(anchor - place.from, head - place.from).map(ChangeSet.of(change ?? [], place.to - place.from)).main;
  return EditorSelection.single(cell.from + mapped.anchor, cell.from + mapped.head);
}

/** The text nearest to where the table was, never in another table. */
function outside(tr: Transaction, place: Place, after: Model): EditorSelection {
  const end = tr.changes.mapPos(place.table.to, 1);
  const text = runAfter(after, end)?.from ?? runBefore(after, tr.changes.mapPos(place.table.from, -1))?.to;
  return EditorSelection.single(text ?? tableAround(after, end)?.to ?? end);
}

export const keepPlace: Extension = EditorState.transactionFilter.of((tr) => {
  const place = tr.docChanged && !tr.selection ? tr.startState.field(placeField) : null;
  if (!place || tr.effects.some((e) => e.is(throughCell))) return tr;
  const after = tr.state.field(modelField);
  return [tr, { selection: inSameCell(tr, place, after) ?? outside(tr, place, after), sequential: true }];
});
