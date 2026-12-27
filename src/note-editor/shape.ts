// Adding and taking out a table's rows and columns, as edits to its source. A new row or
// column copies how its neighbour is laid out and tagged, and nothing else of it. Whatever is
// worked out here is then held to one rule, and an undo of it to the same (guard.ts): the
// table is what it was with one whole row or column more or less, every other cell to the letter.

import { above, below, readGrid, type Cell, type Grid, type Tagged } from './grid.ts';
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

/** Up to the end of the headings' own group, from their last row. */
const GROUP_END = /^(?:\s|<!--[^]*?-->)*<\/thead\s*>/i;

/** What bars a row under a cell. The first one under some headings would be one of them, where the end of their group is left out. */
function belowBar(grid: Grid, cell: Cell): Bar | null {
  const { source, cells, rows } = grid;
  const line = under(grid, cell);
  const alone = cell.heading && line === rows.length;
  const bar = rowBar(grid, line, cell.heading && !alone ? line : line - 1);
  if (bar || !alone) return bar;
  return /<thead\b/i.test(source.slice(0, cells[0]!.start)) && !GROUP_END.test(source.slice(rows.at(-1)!.end)) ? "odd" : null;
}

/** A tag that ends the words in front of it, where they have no end tag. */
const ENDS = /^\s*<(?:t(?:[dhr]|body|foot)|\/t(?:r|able|body|head|foot))\b/i;

/** What goes with a row or column, each with the cell before it. */
const pieces = ({ cells, rows }: Grid, { row, col }: Cell, act: Act): [Tagged, Cell | undefined][] =>
  act === "remove-row" ? [[rows[row]!, cells.findLast((c) => c.row < row)]] : cells.filter((c) => c.col === col).map((c) => [c, cells[c.index - 1]]);

/** What bars taking out a row or column: something behind it that would become words of an unended cell before it. */
const outBar = (grid: Grid, cell: Cell, act: Act): Bar | null =>
  pieces(grid, cell, act).some(([{ start, to, end }, before]) => end > to && before?.to === start && !ENDS.test(grid.source.slice(end))) ? "odd" : null;

/** What is in the way of an act at a cell, or null. */
export function barred(grid: Grid, cell: Cell, act: Act): Bar | null {
  const { row, col } = cell;
  if (cell.heading && (act === "row-above" || act === "remove-row")) return "heading";
  switch (act) {
    case "row-below": return belowBar(grid, cell);
    case "row-above": return rowBar(grid, row, row);
    case "column-after": return columnBar(grid, col + cell.colSpan, col + cell.colSpan - 1);
    case "column-before": return columnBar(grid, col, col);
    case "remove-row": return grid.rows[row] ? joined(grid.cells.some((c) => c.rowSpan > 1 && c.row <= row && row < c.row + c.rowSpan)) ?? outBar(grid, cell, act) : "odd";
    case "remove-column": return joined(grid.cells.some((c) => c.colSpan > 1 && c.col <= col && col < c.col + c.colSpan)) ?? outBar(grid, cell, act);
    default: return null;
  }
}

/** The space in a source in front of a place, or behind it. */
function space(source: string, pos: number, way: 1 | -1 = -1): string {
  let end = pos;
  while (" \t\r\n\f".includes(source[way > 0 ? end : end - 1] ?? "none")) end += way;
  return way > 0 ? source.slice(pos, end) : source.slice(end, pos);
}

const ahead = (source: string, { start }: Tagged, text: string): Change => ({ from: start, to: start, insert: text + space(source, start) });

/** Puts something behind a row or cell, as far from it as that is from the one before. After one with no end tag that room would be more of its words, so there it comes last. */
function behind(source: string, { start, to, end }: Tagged, text: string): Change {
  const room = space(source, start);
  return { from: end, to: end, insert: end > to ? room + text : text + room };
}

/** Takes out a row or cell and the space before it. With none there, the space behind it goes, unless that is what parts two others. */
function without(source: string, { start, to, end }: Tagged, wordsEnd: number): Change {
  const closed = end > to;
  const from = closed ? Math.max(start - space(source, start).length, wordsEnd) : start;
  const parts = /<\/t[dhr]\s*>$/i.test(source.slice(Math.max(start - 12, 0), start));
  return { from, to: closed && from === start && !parts ? end + space(source, end, 1).length : end, insert: "" };
}

/** An empty cell with the tag of another, as that is written. */
function emptyLike(source: string, cell: Cell | undefined): string {
  const tag = cell ? source.slice(cell.start + 1, cell.start + 1 + cell.tag.length) : "td";
  return `<${tag}></${tag}>`;
}

const covering = (grid: Grid, row: number, col: number): Cell | undefined => grid.cells[grid.at[row]?.[col] ?? -1];

/** An empty row for the body, laid out as another. */
function rowLike(source: string, grid: Grid, row: number): string {
  const { start, to, end } = grid.rows[row]!;
  const tag = source.slice(start + 1, start + 3);
  const first = grid.cells.find((c) => c.row === row);
  const room = first ? space(source, first.start) : "";
  const cells = Array.from({ length: columns(grid) }, (_, col) => {
    const cell = covering(grid, row, col);
    return room + emptyLike(source, cell?.heading ? undefined : cell);
  });
  return `<${tag}>${cells.join("")}${end > to ? space(source, to) : ""}</${tag}>`;
}

function newRow(source: string, grid: Grid, cell: Cell, act: Act): Change {
  const line = act === "row-above" ? cell.row : under(grid, cell);
  if (act === "row-above" || (cell.heading && grid.rows[line])) return ahead(source, grid.rows[line]!, rowLike(source, grid, line));
  const last = grid.rows[line - 1]!;
  // under headings that stand alone, past the end of their group too
  const more = cell.heading ? (GROUP_END.exec(source.slice(last.end))?.[0].length ?? 0) : 0;
  return behind(source, { ...last, end: last.end + more }, rowLike(source, grid, line - 1));
}

/** An empty cell for one row of a new column, or null for a row that ends before it. */
function newCell(source: string, grid: Grid, row: number, line: number, beside: number): Change | null {
  const next = covering(grid, row, beside);
  if (!next) return null;
  const td = [covering(grid, row, line - 1), covering(grid, row, line)].find((c) => c?.tag === "td");
  const text = emptyLike(source, next.heading ? next : (td ?? next));
  const own = grid.cells.filter((c) => c.row === row);
  const before = own.findLast((c) => c.col < line);
  if (before) return behind(source, before, text);
  if (own[0]) return ahead(source, own[0], text);
  const at = grid.rows[row]!.from;
  return { from: at, to: at, insert: text };
}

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
  const brings = (change: Change, at: number, changes = [change]): Reshaped => ({ changes, into: { change, at } });
  if (act === "remove-table") return brings({ from: 0, to: source.length, insert: LINE }, LINE.indexOf("</"));
  if (act === "remove-row" || act === "remove-column") return { changes: pieces(grid, cell, act).map(([piece, before]) => without(source, piece, before?.end ?? 0)), to: nearest(grid, cell, act) };
  if (act === "row-below" || act === "row-above") {
    const change = newRow(source, grid, cell, act);
    return brings(change, inside(change.insert)[col]!);
  }
  const [line, beside] = act === "column-after" ? [cell.col + cell.colSpan, cell.col + cell.colSpan - 1] : [cell.col, cell.col];
  const cells = grid.rows.map((_, row) => newCell(source, grid, row, line, beside));
  const own = cells[cell.row]!;
  return brings(own, inside(own.insert)[0]!, cells.filter((c) => c !== null));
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

/** The one row or column that some stretches of a table are, each a row or a cell of its own, or none. */
function lineAt(source: string, grid: Grid, parts: readonly Range[]): { way: "row" | "col"; at: number; cells: Set<Cell> } {
  const first = (part: Range) => part.from + space(source, part.from, 1).length;
  const is = (part: Range, { start, end }: Tagged) => first(part) === start && source.slice(part.from, part.to).trim() === source.slice(start, end).trim();
  const row = parts.length === 1 ? grid.rows.findIndex((r) => r && is(parts[0]!, r)) : -1;
  if (row >= 0) return { way: "row", at: row, cells: new Set(grid.cells.filter((c) => c.row === row && !c.heading && c.rowSpan === 1)) };
  const starts = new Map(grid.cells.map((c) => [c.start, c]));
  const cells = parts.map((part) => starts.get(first(part)));
  const at = cells[0]?.col ?? -1;
  const whole = cells.every((c, i) => c?.col === at && c.colSpan === 1 && is(parts[i]!, c));
  return { way: "col", at, cells: new Set(whole ? (cells as Cell[]) : []) };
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
  const { way, at, cells } = lineAt(more, large, parts);
  const covered = way === "row" ? (large.at[at] ?? []) : large.at.flatMap((r) => r[at] ?? []);
  if (!cells.size || covered.some((i) => i !== undefined && !cells.has(large.cells[i]!))) return false;
  return JSON.stringify(large.cells.filter((c) => !cells.has(c)).map((c) => standing(more, c, way, at))) === JSON.stringify(small.cells.map((c) => standing(less, c)));
}
