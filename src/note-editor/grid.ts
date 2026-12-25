// Reads one table's source into rows and cells, so that a cell can be typed into and every
// byte around it left alone. The parser moves stray words out of a table and guesses at
// ends that are missing; a table it did that to has no grid, and is changed as HTML.

import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { isBlockTag, type Elem, type Model, type Range } from './model.ts';

type P5Node = DefaultTreeAdapterMap["node"];
type P5Element = DefaultTreeAdapterMap["element"];

/** One cell. The range is what lies between its tags, counted from the table's start. */
export interface Cell extends Range {
  /** Where its own tags start and end. With no end tag it ends where its words do. */
  start: number;
  end: number;
  index: number;
  tag: string;
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  /** Would also cover a row put in under the last one it covers. */
  grows: boolean;
  /** In the headings: the thead, or a first row of nothing but th. */
  heading: boolean;
  /** Holds paragraphs, a list or another table, not one run of words. */
  blocks: boolean;
  /** Its words, for naming. */
  text: string;
}

/** A row's own tags. With no end tag the last two are both where the next tag starts. */
export interface Row extends Range {
  openTo: number;
  closeFrom: number;
}

export interface Grid {
  cells: Cell[];
  /** Each row, or null for one the source has no tag for. */
  rows: (Row | null)[];
  /** Which cell covers each place, by row and column. */
  at: number[][];
}

const children = (node: P5Node): P5Node[] => ("childNodes" in node ? node.childNodes : []);
const elements = (node: P5Node): P5Element[] => children(node).filter((c): c is P5Element => "tagName" in c);

const textOf = (node: P5Node): string => ("value" in node ? node.value : children(node).map(textOf).join(""));
const holdsBlocks = (node: P5Node): boolean => elements(node).some((c) => isBlockTag(c.tagName) || holdsBlocks(c));

/** A colspan or rowspan, within what a table can have. */
function span(node: P5Element, name: string, most: number): number {
  const value = Number.parseInt(node.attrs.find((a) => a.name === name)?.value ?? "1", 10);
  // rowspan="0" runs to the end of its rows
  if (value === 0 && name === "rowspan") return most;
  return Math.min(Math.max(value || 1, 1), most);
}

/** The table's rows, each group kept apart because a rowspan ends with its group. */
function groupsOf(table: P5Element): { head: boolean; rows: P5Element[] }[] {
  return elements(table)
    .filter((c) => c.tagName === "thead" || c.tagName === "tbody" || c.tagName === "tfoot")
    .map((group) => ({ head: group.tagName === "thead", rows: elements(group).filter((c) => c.tagName === "tr") }));
}

/** Where an element and its content are, or null where the source does not say. */
function placeOf(node: P5Element): Row | null {
  const loc = node.sourceCodeLocation;
  if (!loc?.startTag) return null;
  return { from: loc.startOffset, openTo: loc.startTag.endOffset, closeFrom: loc.endTag?.startOffset ?? loc.endOffset, to: loc.endOffset };
}

interface Reading extends Grid {
  /** False once a cell was found where the source cannot say it is. */
  plain: boolean;
}

function addRow(grid: Reading, tr: P5Element, row: number, rowsLeft: number, inHead: boolean): void {
  const cells = elements(tr).filter((c) => c.tagName === "td" || c.tagName === "th");
  const covered = (grid.at[row] ??= []);
  const heading = inHead || (row === 0 && cells.length > 0 && cells.every((c) => c.tagName === "th"));
  grid.rows.push(placeOf(tr));
  let col = 0;
  for (const node of cells) {
    const place = placeOf(node);
    if (!place || place.openTo < (grid.cells.at(-1)?.to ?? 0) || place.closeFrom < place.openTo) {
      grid.plain = false;
      return;
    }
    while (covered[col] !== undefined) col++;
    const index = grid.cells.length;
    const down = span(node, "rowspan", Infinity);
    const cell: Cell = {
      start: place.from, from: place.openTo, to: place.closeFrom, end: place.to, index, tag: node.tagName, row, col, heading,
      rowSpan: Math.min(down, rowsLeft), grows: down > rowsLeft, colSpan: span(node, "colspan", 1000),
      blocks: holdsBlocks(node), text: textOf(node).replace(/\s+/g, " ").trim(),
    };
    grid.cells.push(cell);
    for (let r = row; r < row + cell.rowSpan; r++) {
      const line = (grid.at[r] ??= []);
      for (let c = col; c < col + cell.colSpan; c++) line[c] ??= index;
    }
  }
}

function read(source: string): Grid | null {
  const [table] = parseFragment(source, { sourceCodeLocationInfo: true }).childNodes;
  // words the parser moved out stand before the table, and an end it guessed at has no tag
  if (!table || !("tagName" in table) || table.tagName !== "table") return null;
  const loc = table.sourceCodeLocation;
  if (loc?.startOffset !== 0 || loc.endTag?.endOffset !== source.length) return null;
  const grid: Reading = { cells: [], rows: [], at: [], plain: true };
  let row = 0;
  for (const { head, rows } of groupsOf(table)) {
    for (const [i, tr] of rows.entries()) addRow(grid, tr, row++, rows.length - i, head);
  }
  return grid.plain && grid.cells.length ? { cells: grid.cells, rows: grid.rows, at: grid.at } : null;
}

// The same source is asked about many times for one keystroke: by the guard, the drawing
// and the caret.
const known = new Map<string, Grid | null>();
const KEPT = 40;

/** The cells of a whole `<table>...</table>`, or null where they cannot be told apart safely. */
export function readGrid(source: string): Grid | null {
  let grid = known.get(source);
  if (grid === undefined) {
    grid = read(source);
    keep(source, grid);
  }
  return grid;
}

function keep(source: string, grid: Grid | null): void {
  if (known.size >= KEPT) known.delete(known.keys().next().value!);
  known.set(source, grid);
}

const OPEN = "<table><tr><td>";

/**
 * A table's cells after the words of one changed, or null where that takes the whole table to
 * tell. Reading a thousand rows takes longer than a letter may, so the cell is read alone:
 * what opens and closes within a cell changes nothing outside it.
 */
function retyped(grid: Grid, { index }: { index: number }, content: string): Grid | null {
  const own = grid.cells[index];
  const alone = own && read(`${OPEN}${content}</td></tr></table>`)?.cells;
  if (alone?.length !== 1 || own!.blocks || alone[0]!.blocks || alone[0]!.from !== OPEN.length || alone[0]!.to !== OPEN.length + content.length) return null;
  const moved = own!.from + content.length - own!.to;
  const cells = grid.cells.map((c) => (c.index < index ? c
    : { ...c, ...(c === own ? { text: alone[0]!.text } : { start: c.start + moved, from: c.from + moved }), to: c.to + moved, end: c.end + moved }));
  const rows = grid.rows.map((r, i) => (!r || i < own!.row ? r
    : { ...r, ...(i > own!.row && { from: r.from + moved, openTo: r.openTo + moved }), closeFrom: r.closeFrom + moved, to: r.to + moved }));
  return { cells, rows, at: grid.at };
}

/** The cell covering a row at a column, or the last one before it in a short row. */
function covering(grid: Grid, row: number, col: number): Cell | null {
  const line = grid.at[row];
  if (!line?.length) return null;
  for (let c = Math.min(col, line.length - 1); c >= 0; c--) if (line[c] !== undefined) return grid.cells[line[c]!]!;
  return null;
}

export const above = (grid: Grid, cell: Cell): Cell | null => covering(grid, cell.row - 1, cell.col);
export const below = (grid: Grid, cell: Cell): Cell | null => covering(grid, cell.row + cell.rowSpan, cell.col);

/** What a cell is called aloud: its column's heading, then the first cell of its row. */
export function nameOf(grid: Grid, cell: Cell): string {
  if (cell.heading) return `Heading of column ${cell.col + 1}`;
  const top = covering(grid, 0, cell.col);
  const first = covering(grid, cell.row, 0);
  const column = (top?.heading && top.text) || `Column ${cell.col + 1}`;
  const row = (first !== cell && first?.text) || `row ${cell.row + 1}`;
  return `${column}, ${row}`;
}

const layout = (grid: Grid) => JSON.stringify(grid.cells.map((c) => [c.tag, c.row, c.col, c.rowSpan, c.colSpan, c.blocks]));

/** Whether `after` is `before` with nothing changed but the words of one cell. */
export function sameTable(before: string, after: string, cell: Range & { index: number }): boolean {
  const end = after.length - (before.length - cell.to);
  if (end < cell.from || after.slice(0, cell.from) !== before.slice(0, cell.from) || after.slice(end) !== before.slice(cell.to)) return false;
  const was = readGrid(before);
  const quick = was && !known.has(after) && retyped(was, cell, after.slice(cell.from, end));
  if (quick) {
    keep(after, quick);
    return true;
  }
  const now = readGrid(after);
  const same = now?.cells[cell.index];
  return !!was && !!now && layout(was) === layout(now) && same?.from === cell.from && same.to === end;
}

/** One cell of a table in a note. */
export interface CellInNote {
  table: Elem;
  cell: Cell;
}

/** The cell whose content starts at a place in the note. */
export function cellStarting({ source, blocks }: Model, start: number): CellInNote | null {
  const table = blocks.find((b) => b.tag === "table" && b.from < start && start < b.to);
  const cell = table && readGrid(source.slice(table.from, table.to))?.cells.find((c) => table.from + c.from === start);
  return cell ? { table, cell } : null;
}

/** Whether the changes that made `after` of a note all keep to the words of one cell. */
export function keepsToCell(before: string, after: string, changes: readonly Range[], { table, cell }: CellInNote): boolean {
  const inside = changes.every((c) => c.from >= table.from + cell.from && c.to <= table.from + cell.to);
  return inside && sameTable(before.slice(table.from, table.to), after.slice(table.from, table.to + after.length - before.length), cell);
}
