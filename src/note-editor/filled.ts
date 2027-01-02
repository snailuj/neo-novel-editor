// Tables the librarian fills in from other notes, between two comments of its own
// (src/librarian/tables). It reads a changed cell back into the note it came from, but not
// a heading or a page's name: one of those changed stops it from filling in the table. A draft
// status is chosen and not typed, where the page the note is on has one to give (status-cell.ts).

import { isMapping, loadYaml } from '../librarian/frontmatter.ts';
import type { Cell, Grid } from './grid.ts';
import type { Elem, Model, Range } from './model.ts';
import type { Bar } from './shape.ts';

/** Why a cell is not typed into. */
export type Lock = "name" | "heading" | "blocks" | "choice";

/** What the caret's cell has to say for itself, under the table. */
export const LOCKED: Record<Lock, string> = {
  name: "This name comes from another note. Rename that note to change it.",
  heading: "The librarian writes these headings, so they are locked.",
  blocks: "This cell holds a list or paragraphs. Edit HTML is behind the dots.",
  choice: "Pick another status here. It changes in that note.",
};
export const EMPTY = "Left empty, this cell changes nothing in the other note.";
export const MARKED = "With bold or italic here, the librarian leaves this whole table alone. The other note keeps plain words.";

/** Why some of the buttons for rows and columns are off. */
export const BARRED: Record<Bar | "filled", string> = {
  heading: "The heading row stays while the table does.",
  joined: "Joined cells here. Use Edit HTML.",
  odd: "Unusual HTML here. Use Edit HTML.",
  filled: "The librarian sets the rows and columns of this table.",
};

export interface Filled {
  /** The column of page names, or -1 where there is none to go by. */
  page: number;
  /** The column of draft statuses, or -1 where there is none to go by, or a ruling is waited for. */
  status: number;
  /** How many columns there are to be. */
  columns: number;
  /** Which notes the table is filled in from. */
  where: Record<string, unknown>;
}

const OPEN = /^<!-- hoard-table(?=\s)/;
const CLOSE = /^<!-- \/hoard-table(?=\s)/;
const PENDING = /\spending\s*-->$/;

/** What the spec in an opening marker says. */
function specOf(marker: string): { columns: unknown[]; where: Record<string, unknown> } {
  try {
    const spec = loadYaml(marker.slice(marker.indexOf("\n") + 1, -"-->".length));
    const { columns, where } = isMapping(spec) ? spec : {};
    return { columns: Array.isArray(columns) ? columns : [], where: isMapping(where) ? where : {} };
  } catch (err) {
    console.warn("hne: the settings of a filled-in table did not read, so its names are not locked", err);
    return { columns: [], where: {} };
  }
}

function readMarkers(opening: string, pending: boolean): Filled {
  const { columns, where } = specOf(opening);
  const page = columns.indexOf("page");
  return { page, status: page < 0 || pending ? -1 : columns.indexOf("draft_status"), columns: columns.length, where };
}

/** What each pair of markers said, so that a table whose markers are as they were is filled in as it was. */
const seen = new Map<string, Filled>();

const inHumanCallout = (elem: Elem | null): boolean =>
  !!elem && ((elem.tag === "blockquote" && elem.attrs["data-callout"]?.toLowerCase() === "human") || inHumanCallout(elem.parent));

const textAt = (model: Model, range: Range | undefined) => (range ? model.source.slice(range.from, range.to) : "");
const marksOf = (model: Model) => model.comments.filter((c) => OPEN.test(textAt(model, c)) || CLOSE.test(textAt(model, c)));

/** The librarian's stretch of the note that a place is in, its two markers and all between; null where it is in none. */
export function filledRegion(model: Model, pos: number): Range | null {
  const marks = marksOf(model);
  const at = marks.findIndex((mark, i) => mark.from < pos && pos < (marks[i + 1]?.to ?? 0) && OPEN.test(textAt(model, mark)) && CLOSE.test(textAt(model, marks[i + 1])));
  return at < 0 ? null : { from: marks[at]!.from, to: marks[at + 1]!.to };
}

/** What the librarian's markers say of a table, or null for one that stands between none. */
export function filledIn(model: Model, table: Elem): Filled | null {
  const marks = marksOf(model);
  const marker = textAt(model, marks.findLast((c) => c.to <= table.from));
  const close = textAt(model, marks.find((c) => c.from >= table.to));
  if (!OPEN.test(marker) || !CLOSE.test(close) || inHumanCallout(table.parent)) return null;
  const pending = PENDING.test(close);
  const key = `${pending}${marker}`;
  const filled = seen.get(key) ?? readMarkers(marker, pending);
  seen.set(key, filled);
  return filled;
}

/** `chosen`: the page has a draft status to give, for a cell of plain words. */
export function lockOf(cell: Cell, filled: Filled | null, grid: Grid, chosen = false): Lock | null {
  if (filled && cell.heading) return "heading";
  if (filled && cell.col === filled.page) return "name";
  if (cell.blocks) return "blocks";
  const plain = chosen && cell.col === filled?.status && grid.at[0]!.length === filled.columns;
  return plain && !grid.source.slice(cell.from, cell.to).includes("<") ? "choice" : null;
}
