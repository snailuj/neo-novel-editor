// The rule: a cell is still the same one after a change from outside only when its row is the
// one row in the note with its words under its headings, before the change and after it, or
// when all that changed in the note is the words of one cell or the text in one place around
// the tables, or when every table of the note stands as it was and in the same order, and no
// other has the same source as the cell's own. The caret of any other cell goes to the text
// below its table, where a letter is easily moved: one typed into the wrong cell may never be
// noticed. Undo holds the cells it remembers to the same (guard.ts).

import { ChangeSet, EditorSelection, EditorState, Transaction, type Extension, type SelectionRange } from '@codemirror/state';
import { placeField, tableAround, type Place } from './cell-state.ts';
import { readGrid, type Cell, type Grid } from './grid.ts';
import type { Model, Range } from './model.ts';
import { difference } from './patch.ts';
import { modelField, throughCell } from './state.ts';
import { runAfter, runAt, runBefore } from './units.ts';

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

/** A cell of a note, with its table. */
interface Spot {
  table: Table;
  cell: Cell;
}

/** What is looked at of a note here, which can be kept without the rest of its model. */
export type Tables = { source: string; blocks: readonly (Range & { tag: string })[] };

const tablesOf = ({ blocks }: Tables) => blocks.filter((b) => b.tag === "table");
export const tablesIn = (model: Model): Tables => ({ source: model.source, blocks: tablesOf(model).map(({ tag, from, to }) => ({ tag, from, to })) });

function read(model: Tables): Table[] {
  return tablesOf(model).flatMap((b) => {
    const grid = readGrid(model.source.slice(b.from, b.to));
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

type Columns = (a: Table, b: Table) => [number, number][] | null;

/** The columns of two tables with the same headings, in pairs, or null where they are not the same. */
const sameColumns: Columns = (a, b) =>
  a.heads.length === b.heads.length && a.heads.every((h, i) => h === b.heads[i]) ? a.heads.map((_, i) => [i, i]) : null;

/** The columns two tables share where one has been given more, or others in between, or null where that cannot be. */
const sharedColumns: Columns = (a, b) => {
  const [few, many] = a.heads.length <= b.heads.length ? [a, b] : [b, a];
  const once = (table: Table, head: string | null) => head !== null && table.heads.filter((h) => h === head).length === 1;
  if (!few.heads.every((h) => once(few, h) && once(many, h))) return null;
  return few.heads.map((h) => [a.heads.indexOf(h), b.heads.indexOf(h)]);
};

/** The rows with some words, and the same ones as a row, in the columns they have in common. */
function alike(tables: readonly Table[], own: Row, columns: Columns): Row[] {
  return tables.flatMap((table) => {
    const shared = columns(own.table, table);
    if (!shared?.some(([col]) => at(own, col))) return [];
    return table.grid.at.flatMap((_, row) => (shared.every(([a, b]) => at(own, a) === at({ table, row }, b)) ? [{ table, row }] : []));
  });
}

const spots = (tables: readonly Table[]): Spot[] => tables.flatMap((table) => table.grid.cells.map((cell) => ({ table, cell })));
const heldBy = ({ table, cell }: Spot): string => table.held[cell.index]!;

/** What a note holds between its tables, and before and after them. */
function around(model: Tables): string[] {
  const { source } = model;
  const tables = tablesOf(model);
  return [0, ...tables.map((b) => b.to)].map((from, i) => source.slice(from, tables[i]?.from));
}

/** The cells before and after in pairs, where no more than the words of one or the text in one place changed, and which cell that was. */
function oneChanged(old: Tables, model: Tables, before: readonly Table[], after: readonly Table[]): { now: Spot[]; changed: number } | null {
  const [was, now] = [spots(before), spots(after)];
  const texts = around(model);
  const moved = around(old).filter((text, i) => text !== texts[i]).length;
  const lies = ({ table, cell }: Spot, tables: readonly Table[]) => [tables.indexOf(table), cell.row, cell.col, cell.rowSpan, cell.colSpan].join();
  if (was.length !== now.length || was.some((spot, i) => lies(spot, before) !== lies(now[i]!, after))) return null;
  const changed = was.flatMap((spot, i) => (heldBy(spot) === heldBy(now[i]!) ? [] : [i]));
  return changed.length + moved > 1 ? null : { now, changed: changed[0] ?? -1 };
}

/**
 * Whether a table that starts at a place in the old note is certainly the one in its place now,
 * whatever became of the text: every table is as it was, to the letter and in order, and its
 * own source is there once. Of two alike either may have been moved past text that also changed.
 */
function standing(old: Tables, model: Tables): (from: number) => boolean {
  const sources = (m: Tables) => tablesOf(m).map((b) => m.source.slice(b.from, b.to));
  const [was, now] = [sources(old), sources(model)];
  if (was.length !== now.length || was.some((source, i) => source !== now[i])) return () => false;
  return (from) => {
    const own = was[tablesOf(old).findIndex((b) => b.from === from)];
    return was.filter((source) => source === own).length === 1;
  };
}

/** Whether a row has words in some cell but one, and so is known without it. */
const namedWithout = ({ table, cell }: Spot, but: Cell): boolean =>
  table.grid.at[cell.row]!.some((i) => i !== but.index && table.held[i]);

/** The one cell that has a cell's row's words around it, or null where there are none or several, before or after. */
function byWords(before: readonly Table[], after: readonly Table[], { table, cell }: Spot): Spot | null {
  const own = { table, row: cell.row };
  const columns = alike(after, own, sameColumns).length ? sameColumns : sharedColumns;
  const [only, ...more] = alike(after, own, columns);
  if (!only || more.length || alike(before, only, (a, b) => sameColumns(a, b) ?? columns(a, b)).length !== 1) return null;
  const column = columns(table, only.table)!.find(([col]) => col === cell.col)?.[1] ?? -1;
  const found = only.table.grid.cells[only.table.grid.at[only.row]![column] ?? -1];
  return found ? { table: only.table, cell: found } : null;
}

/** Finds the cells of one note in a later version of it: where the cell whose words start at a place is now, if that is certain. */
export function follow(was: Tables, now: Tables): (start: number) => Range | null {
  const [before, after] = [read(was), read(now)];
  const one = oneChanged(was, now, before, after);
  const stands = standing(was, now);
  const [all, present] = [spots(before), spots(after)];
  const range = ({ table, cell }: Spot): Range => ({ from: table.from + cell.from, to: table.from + cell.to });
  return (start) => {
    const index = all.findIndex(({ table, cell }) => table.from + cell.from === start);
    const own = all[index];
    if (!own) return null;
    if (one) {
      const other = one.changed < 0 ? null : all[one.changed]!;
      const ownRow = other?.table === own.table && other.cell.row === own.cell.row;
      return ownRow && !namedWithout(own, other.cell) ? null : range(one.now[index]!);
    }
    if (stands(own.table.from)) return range(present[index]!);
    const found = byWords(before, after, own);
    return found && range(found);
  };
}

/**
 * A selection moved along with a change, or a caret where another hand wrote over all the words
 * around it: CodeMirror moves its two ends past each other then, so that it would hold the
 * other hand's words, and a letter typed over it is an error.
 */
const uncrossed = (range: SelectionRange): SelectionRange => (range.from > range.to ? EditorSelection.cursor(range.to) : range);

/** Mends a selection that a change, or an undo of one, has left crossed. */
export function heldUncrossed(trs: readonly Transaction[]): readonly Transaction[] {
  const last = trs.at(-1);
  const main = last?.newSelection.main;
  if (!last || !main || uncrossed(main) === main) return trs;
  return [...trs, last.state.update({ selection: EditorSelection.create([uncrossed(main)]), annotations: Transaction.addToHistory.of(false), filter: false })];
}

/** The caret's selection in the same cell after a change, or null where that cell cannot be told. */
function inSameCell(tr: Transaction, place: Place, after: Model): EditorSelection | null {
  const before = tr.startState.field(modelField);
  const cell = follow(before, after)(place.from);
  if (!cell) return null;
  const change = difference(before.source.slice(place.from, place.to), after.source.slice(cell.from, cell.to));
  const { anchor, head } = tr.startState.selection.main;
  const mapped = uncrossed(EditorSelection.single(anchor - place.from, head - place.from).map(ChangeSet.of(change ?? [], place.to - place.from, "\n")).main);
  return EditorSelection.single(cell.from + mapped.anchor, cell.from + mapped.head);
}

/** The text nearest to a stretch of the note as it was, never in a table. */
function outside(tr: Transaction, { from, to }: Range, after: Model): EditorSelection {
  const end = tr.changes.mapPos(to, 1);
  const text = runAfter(after, end)?.from ?? runBefore(after, tr.changes.mapPos(from, -1))?.to;
  return EditorSelection.single(text ?? tableAround(after, end)?.to ?? end);
}

/** Where the selection goes, or null where it may simply move with the text around it. */
function placed(tr: Transaction): EditorSelection | null {
  const place = tr.startState.field(placeField);
  if (place) {
    const after = tr.state.field(modelField);
    return inSameCell(tr, place, after) ?? outside(tr, place.table, after);
  }
  if (tr.annotation(Transaction.addToHistory) !== false) return null;
  // the text an end of the selection was in can be gone, and a table come in its place
  const [{ main }, now, before, after] = [tr.startState.selection, tr.newSelection.main, tr.startState.field(modelField), tr.state.field(modelField)];
  const inTable = (["anchor", "head"] as const).some((end) => tableAround(after, now[end]) && !tableAround(before, main[end]));
  // one that has come between the ends would go with the next letter typed
  const within = (model: Model, { from, to }: Range) => tablesOf(model).filter((b) => from < b.to && b.from < to).length;
  return inTable || within(after, now) > within(before, main) || (runAt(before, main.head) && !runAt(after, now.head)) ? outside(tr, main, after) : null;
}

export const keepPlace: Extension = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.selection || tr.effects.some((e) => e.is(throughCell))) return tr;
  const selection = placed(tr);
  return selection ? [tr, { selection, sequential: true }] : tr;
});
