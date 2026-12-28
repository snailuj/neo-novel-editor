// Rule: in a table the librarian fills in, the headings and the column its spec calls `page`
// are locked, because it takes neither back from the table; every other table's cells are
// locked only where they hold blocks.

import { describe, expect, it } from './kit.ts';
import { filledIn, lockOf } from '../../../src/note-editor/filled.ts';
import { readGrid } from '../../../src/note-editor/grid.ts';
import { parseModel } from '../../../src/note-editor/model.ts';

const TABLE = "<table>\n<thead>\n<tr><th>Stage</th><th>Page</th></tr>\n</thead>\n<tbody>\n<tr><td>baby</td><td><a href=\"Ebb.html\">Ebb</a></td></tr>\n</tbody>\n</table>";
const OPEN = "<!-- hoard-table\nwhere:\n  project: self\ncolumns: [stage, page]\n-->";
const CLOSE = "<!-- /hoard-table 0123abcd -->";

const locks = (body: string) => {
  const model = parseModel(`<body>\n${body}\n</body>`);
  const table = model.blocks.find((b) => b.tag === "table")!;
  const filled = filledIn(model, table);
  const grid = readGrid(model.source.slice(table.from, table.to))!;
  return grid.cells.map((c) => lockOf(c, filled, grid));
};
const LOCKED = ["heading", "heading", null, "name"];
const FREE = [null, null, null, null];

describe("a table between the librarian's markers", () => {
  it("has its headings and its page column locked, wherever the spec puts that", () => {
    expect(locks(`${OPEN}\n${TABLE}\n${CLOSE}`)).toEqual(LOCKED);
    expect(locks(`<p>a</p>\n${OPEN.replace("columns: [stage, page]", "columns:\n  - stage\n  - page\nsort: page")}\n\n${TABLE}\n${CLOSE}\n<p>b</p>`)).toEqual(LOCKED);
    expect(locks(`${OPEN}\n${TABLE}\n<blockquote><p>note</p></blockquote>\n${CLOSE.replace(" -->", " pending -->")}`)).toEqual(LOCKED);
  });

  it("has only its headings locked where the spec names no page column or does not read", () => {
    for (const spec of ["columns: [stage, tags]", "columns: [stage", "where: x"]) {
      expect([spec, locks(`${OPEN.replace("columns: [stage, page]", spec)}\n${TABLE}\n${CLOSE}`)]).toEqual([spec, ["heading", "heading", null, null]]);
    }
  });
});

describe("any other table", () => {
  it("is free, markers elsewhere in the note or not", () => {
    expect(locks(TABLE)).toEqual(FREE);
    expect(locks(`${OPEN}\n${CLOSE}\n${TABLE}`)).toEqual(FREE);
    expect(locks(`${OPEN}\n${CLOSE}\n${TABLE}\n${CLOSE}`)).toEqual(FREE);
    expect(locks(`${TABLE}\n${OPEN}\n${CLOSE}`)).toEqual(FREE);
    expect(locks(`${OPEN}\n${TABLE}`)).toEqual(FREE);
    expect(locks(`<!-- hoard-tables -->\n${TABLE}\n${CLOSE}`)).toEqual(FREE);
  });

  it("is free inside the writer's own callout, which the librarian leaves alone", () => {
    expect(locks(`<blockquote data-callout="human">\n${OPEN}\n${TABLE}\n${CLOSE}\n</blockquote>`)).toEqual(FREE);
    expect(locks(`<blockquote data-callout="note">\n${OPEN}\n${TABLE}\n${CLOSE}\n</blockquote>`)).toEqual(LOCKED);
  });

  it("has a cell that holds blocks locked", () => {
    expect(locks("<table><tr><td>a</td><td><ul><li>b</li></ul></td></tr></table>")).toEqual([null, "blocks"]);
  });
});
