// Tables the librarian fills in from other notes, between two comments of its own
// (src/librarian/tables). It reads a changed cell back into the note it came from, but not
// a heading or a page's name: one of those changed stops it from filling in the table.

import { isMapping, loadYaml } from '../librarian/frontmatter.ts';
import type { Cell } from './grid.ts';
import type { Elem, Model } from './model.ts';
import type { Bar } from './shape.ts';

/** Why a cell is not typed into. */
export type Lock = "name" | "heading" | "blocks";

/** What the caret's cell has to say for itself, under the table. */
export const LOCKED: Record<Lock, string> = {
  name: "This name comes from another note. Rename that note to change it.",
  heading: "The librarian writes these headings, so they are locked.",
  blocks: "This cell holds a list or paragraphs. Change it with Edit HTML.",
};
export const EMPTY = "Left empty, this cell changes nothing in the other note.";
export const MARKED = "The other note keeps plain words. With bold or italic here, the librarian leaves this whole table alone.";

/** Why some of the buttons for rows and columns are off. */
export const BARRED: Record<Bar | "filled", string> = {
  heading: "The heading row stays while the table does.",
  joined: "Joined cells cross here. Change those with Edit HTML.",
  odd: "The HTML of this table is unusual here. Change it with Edit HTML.",
  filled: "The librarian sets the rows and columns of this table.",
};

export interface Filled {
  /** The column of page names, or -1 where there is none to go by. */
  page: number;
}

const OPEN = /^<!-- hoard-table(?=\s)/;
const CLOSE = /^<!-- \/hoard-table(?=\s)/;

/** Where the spec in an opening marker puts the page names. */
function pageColumn(marker: string): number {
  try {
    const spec = loadYaml(marker.slice(marker.indexOf("\n") + 1, -"-->".length));
    return isMapping(spec) && Array.isArray(spec["columns"]) ? spec["columns"].indexOf("page") : -1;
  } catch (err) {
    console.warn("hne: the settings of a filled-in table did not read, so its names are not locked", err);
    return -1;
  }
}

const seen = new Map<string, number>();

const inHumanCallout = (elem: Elem | null): boolean =>
  !!elem && ((elem.tag === "blockquote" && elem.attrs["data-callout"]?.toLowerCase() === "human") || inHumanCallout(elem.parent));

/** What the librarian's markers say of a table, or null for one that stands between none. */
export function filledIn(model: Model, table: Elem): Filled | null {
  const text = (c: { from: number; to: number } | undefined) => (c ? model.source.slice(c.from, c.to) : "");
  const marks = model.comments.filter((c) => OPEN.test(text(c)) || CLOSE.test(text(c)));
  const marker = text(marks.findLast((c) => c.to <= table.from));
  if (!OPEN.test(marker) || !CLOSE.test(text(marks.find((c) => c.from >= table.to))) || inHumanCallout(table.parent)) return null;
  let page = seen.get(marker);
  if (page === undefined) seen.set(marker, (page = pageColumn(marker)));
  return { page };
}

export function lockOf(cell: Cell, filled: Filled | null): Lock | null {
  if (filled && cell.heading) return "heading";
  if (filled && cell.col === filled.page) return "name";
  return cell.blocks ? "blocks" : null;
}
