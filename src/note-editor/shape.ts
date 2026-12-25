// Adding and taking out a table's rows and columns, as edits to its source. A new row or
// column copies how its neighbour is laid out and tagged, and nothing else of it. Whatever is
// worked out here is then held to one rule, and an undo of it to the same (guard.ts): the
// table is what it was with one whole row or column more or less, every other cell to the letter.

import { above, below, readGrid, type Cell, type Grid } from './grid.ts';
import type { Range } from './model.ts';
import type { Change } from './patch.ts';

export type Act = "row-below" | "row-above" | "column-after" | "column-before" | "remove-row" | "remove-column" | "remove-table";

/** What is in the way of one: the headings stay first, a joined cell lies across, or the source leaves out a tag it needs. */
export type Bar = "heading" | "joined" | "odd";

/** The empty line a table leaves in its place. */
export const LINE = "<p></p>";

const columns = (grid: Grid): number => grid.cells.reduce((most, c) => Math.max(most, c.col + 1), 0);
/** The first row under the headings, or one past the last where there is none. */
const firstOfBody = (grid: Grid): number => grid.cells.find((c) => !c.heading)?.row ?? grid.rows.length;
/** Where a row added under a cell goes, as the number it will have. */
const under = (grid: Grid, cell: Cell): number => (cell.heading ? firstOfBody(grid) : cell.row + cell.rowSpan);

/** Whether an act is one to offer at a cell. The table itself goes where its last row or column would. */
export function offers(grid: Grid, cell: Cell, act: Act): boolean {
  const lastRow = new Set(grid.cells.filter((c) => !c.heading).map((c) => c.row)).size === (cell.heading ? 0 : 1);
  const lastColumn = columns(grid) === 1;
  if (act === "remove-table") return lastRow || lastColumn;
  return !(act === "remove-row" && lastRow) && !(act === "remove-column" && lastColumn);
}

const joined = (across: boolean): Bar | null => (across ? "joined" : null);

/** What bars a new row between two others, copied from one of them. */
function rowBar(grid: Grid, line: number, like: number): Bar | null {
  if (!grid.rows[like]) return "odd";
  return joined(grid.cells.some((c) => c.row < line && c.row + c.rowSpan + (c.grows ? 1 : 0) > line));
}

/** What bars a new column in front of a line, with one of the columns beside it. A row that falls short of a cell joined down past it would take the new cell too far left. */
function columnBar(grid: Grid, line: number, beside: number): Bar | null {
  if (grid.cells.some((c) => c.col < line && c.col + c.colSpan > line)) return "joined";
  return grid.at.some((at) => at[beside] !== undefined && Object.keys(at.slice(0, line)).length < line) ? "odd" : null;
}

/** What is in the way of an act at a cell, or null. */
export function barred(grid: Grid, cell: Cell, act: Act): Bar | null {
  const { row, col } = cell;
  if (cell.heading && (act === "row-above" || act === "remove-row")) return "heading";
  switch (act) {
    case "row-below": return rowBar(grid, under(grid, cell), cell.heading ? Math.min(under(grid, cell), grid.rows.length - 1) : under(grid, cell) - 1);
    case "row-above": return rowBar(grid, row, row);
    case "column-after": return columnBar(grid, col + cell.colSpan, col + cell.colSpan - 1);
    case "column-before": return columnBar(grid, col, col);
    case "remove-row": return grid.rows[row] ? joined(grid.cells.some((c) => c.rowSpan > 1 && c.row <= row && row < c.row + c.rowSpan)) : "odd";
    case "remove-column": return joined(grid.cells.some((c) => c.colSpan > 1 && c.col <= col && col < c.col + c.colSpan));
    default: return null;
  }
}

const isSpace = (letter: string | undefined): boolean => letter !== undefined && " \t\r\n\f".includes(letter);

function spaceBefore(source: string, pos: number): string {
  let from = pos;
  while (isSpace(source[from - 1])) from--;
  return source.slice(from, pos);
}

function spaceAfter(source: string, pos: number): string {
  let to = pos;
  while (isSpace(source[to])) to++;
  return source.slice(pos, to);
}

/** A row or cell with its tags, and whether it has an end tag. */
interface Whole extends Range {
  closed: boolean;
}

const wholeCell = (cell: Cell): Whole => ({ from: cell.start, to: cell.end, closed: cell.end > cell.to });
const wholeRow = (grid: Grid, row: number): Whole | null => {
  const at = grid.rows[row];
  return at ? { from: at.from, to: at.to, closed: at.to > at.closeFrom } : null;
};

const ahead = (source: string, { from }: Whole, text: string): Change => ({ from, to: from, insert: text + spaceBefore(source, from) });

/** Puts something behind a row or cell, as far from it as that is from the one before. After one with no end tag that room would be more of its words, so there it comes last. */
function behind(source: string, { from, to, closed }: Whole, text: string): Change {
  const space = spaceBefore(source, from);
  return { from: to, to, insert: closed ? space + text : text + space };
}

/** Takes out a row or cell and the space before it, or the space behind it where that before is words of a cell with no end tag. */
function without(source: string, { from, to, closed }: Whole, wordsEnd: number): Change {
  const start = closed ? Math.max(from - spaceBefore(source, from).length, wordsEnd) : from;
  return { from: start, to: closed && start === from ? to + spaceAfter(source, to).length : to, insert: "" };
}

/** An empty cell with the tag of another, as that is written. */
function emptyLike(source: string, cell: Cell | undefined): string {
  const tag = cell ? source.slice(cell.start + 1, cell.start + 1 + cell.tag.length) : "td";
  return `<${tag}></${tag}>`;
}

const covering = (grid: Grid, row: number, col: number): Cell | undefined => grid.cells[grid.at[row]?.[col] ?? -1];

/** An empty row for the body, laid out as another. */
function rowLike(source: string, grid: Grid, row: number): string {
  const { from, closeFrom, to } = grid.rows[row]!;
  const tag = source.slice(from + 1, from + 3);
  const first = grid.cells.find((c) => c.row === row);
  const space = first ? spaceBefore(source, first.start) : "";
  const cells = Array.from({ length: columns(grid) }, (_, col) => {
    const cell = covering(grid, row, col);
    return space + emptyLike(source, cell?.heading ? undefined : cell);
  });
  return `<${tag}>${cells.join("")}${to > closeFrom ? spaceBefore(source, closeFrom) : ""}</${tag}>`;
}

function newRow(source: string, grid: Grid, cell: Cell, act: Act): Change {
  const line = act === "row-above" ? cell.row : under(grid, cell);
  if (act === "row-above" || (cell.heading && grid.rows[line])) return ahead(source, wholeRow(grid, line)!, rowLike(source, grid, line));
  const last = wholeRow(grid, line - 1)!;
  // under headings that stand alone, past the end of their group too
  const end = cell.heading ? (/^\s*<\/thead\s*>/i.exec(source.slice(last.to))?.[0].length ?? 0) : 0;
  return behind(source, { ...last, to: last.to + end, closed: last.closed || end > 0 }, rowLike(source, grid, line - 1));
}

/** An empty cell for one row of a new column, or null for a row that ends before it. */
function newCell(source: string, grid: Grid, row: number, line: number, beside: number): Change | null {
  const next = covering(grid, row, beside);
  if (!next) return null;
  const td = [covering(grid, row, line - 1), covering(grid, row, line)].find((c) => c?.tag === "td");
  const text = emptyLike(source, next.heading ? next : (td ?? next));
  const own = grid.cells.filter((c) => c.row === row);
  const before = own.findLast((c) => c.col < line);
  if (before) return behind(source, wholeCell(before), text);
  if (own[0]) return ahead(source, wholeCell(own[0]), text);
  const at = grid.rows[row]!.openTo;
  return { from: at, to: at, insert: text };
}

/** What comes out for a column: its cell in each row that has one of its own there. */
const oldColumn = (source: string, grid: Grid, col: number): Change[] =>
  grid.cells.filter((c) => c.col === col).map((c) => without(source, wholeCell(c), grid.cells[c.index - 1]?.end ?? 0));

/** Where the caret goes when its row or column has gone. */
function nearest(grid: Grid, cell: Cell, act: Act): Cell {
  if (act === "remove-row") return below(grid, cell) ?? above(grid, cell) ?? grid.cells.find((c) => c.row !== cell.row)!;
  return covering(grid, cell.row, cell.col + 1) ?? covering(grid, cell.row, cell.col - 1) ?? grid.cells.find((c) => c.col !== cell.col)!;
}

/** An edit to a table, and the caret after it: in a cell that stays, or in one that a change brings, at a place in what it inserts. */
export interface Reshaped {
  changes: Change[];
  to?: Cell;
  into?: { change: Change; at: number };
}

/** Where the words of the cells in some new source go. */
const inside = (text: string): number[] => [...text.matchAll(/<\/t[dh]>/gi)].map((m) => m.index);

/** What an act does at a cell of a table, where nothing bars it. The caret goes to a column of a new row. */
export function reshaped(source: string, grid: Grid, cell: Cell, act: Act, col = 0): Reshaped {
  if (act === "remove-table") {
    const change = { from: 0, to: source.length, insert: LINE };
    return { changes: [change], into: { change, at: LINE.indexOf("</") } };
  }
  if (act === "remove-row") return { changes: [without(source, wholeRow(grid, cell.row)!, grid.cells.findLast((c) => c.row < cell.row)?.end ?? 0)], to: nearest(grid, cell, act) };
  if (act === "remove-column") return { changes: oldColumn(source, grid, cell.col), to: nearest(grid, cell, act) };
  if (act === "row-below" || act === "row-above") {
    const change = newRow(source, grid, cell, act);
    return { changes: [change], into: { change, at: inside(change.insert)[col]! } };
  }
  const [line, beside] = act === "column-after" ? [cell.col + cell.colSpan, cell.col + cell.colSpan - 1] : [cell.col, cell.col];
  const cells = grid.rows.map((_, row) => newCell(source, grid, row, line, beside));
  const change = cells[cell.row]!;
  return { changes: cells.filter((c) => c !== null), into: { change, at: inside(change.insert)[0]! } };
}

/** The cells an edit to a table's rows or columns stands on: all of each row it writes in or has beside it. The stretches are in order. */
export function footing({ cells }: Grid, parts: readonly Range[]): Cell[] {
  const rows = new Set<number | undefined>();
  let i = 0;
  for (const { from, to } of parts) {
    while (i < cells.length && cells[i]!.start < from) i++;
    rows.add(cells[i - 1]?.row);
    for (; i < cells.length && cells[i]!.start < to; i++) rows.add(cells[i]!.row);
    rows.add(cells[i]?.row);
  }
  return cells.filter((c) => rows.has(c.row));
}

/** A cell as it is written and where it stands, the row or column at `gone` left out of the count. */
const standing = (source: string, c: Cell, way?: "row" | "col", gone = 0) =>
  [source.slice(c.start, c.end), c.row - (way === "row" && c.row > gone ? 1 : 0), c.col - (way === "col" && c.col > gone ? 1 : 0), c.rowSpan, c.colSpan];

/** The one row or column that some stretches of a table are, each a row or a cell of its own, or null. */
function lineAt(source: string, grid: Grid, parts: readonly Range[]): { way: "row" | "col"; at: number; cells: Set<Cell> } | null {
  const is = (part: Range, whole: Range) => part.from + spaceAfter(source, part.from).length === whole.from && source.slice(part.from, part.to).trim() === source.slice(whole.from, whole.to).trim();
  const row = parts.length === 1 ? grid.rows.findIndex((r) => r && is(parts[0]!, r)) : -1;
  if (row >= 0) return { way: "row", at: row, cells: new Set(grid.cells.filter((c) => c.row === row && !c.heading && c.rowSpan === 1)) };
  const starts = new Map(grid.cells.map((c) => [c.start, c]));
  const cells = parts.map((part) => starts.get(part.from + spaceAfter(source, part.from).length));
  const at = cells[0]?.col ?? -1;
  const whole = cells.every((c, i) => c?.col === at && c.colSpan === 1 && is(parts[i]!, wholeCell(c)));
  return whole ? { way: "col", at, cells: new Set(cells as Cell[]) } : null;
}

/** Whether the changes that made `after` of a table put in or took out one whole row or column, and every other cell is as it was. */
export function oneLineApart(before: string, after: string, changes: readonly (Range & { text: string })[]): boolean {
  const grew = changes.every((c) => c.from === c.to);
  if (grew === changes.every((c) => c.text === "")) return false;
  const [less, more] = grew ? [before, after] : [after, before];
  const [small, large] = [readGrid(less), readGrid(more)];
  if (!small || !large) return false;
  let moved = 0;
  const parts = changes.map(({ from, to, text }) => {
    const start = from + moved;
    if (grew) moved += text.length;
    return { from: start, to: grew ? start + text.length : to };
  });
  const line = lineAt(more, large, parts);
  if (!line) return false;
  const { way, at, cells } = line;
  const covered = way === "row" ? (large.at[at] ?? []) : large.at.flatMap((r) => r[at] ?? []);
  if (!cells.size || covered.some((i) => i !== undefined && !cells.has(large.cells[i]!))) return false;
  const rest = large.cells.filter((c) => !cells.has(c)).map((c) => standing(more, c, way, at));
  return JSON.stringify(rest) === JSON.stringify(small.cells.map((c) => standing(less, c)));
}
