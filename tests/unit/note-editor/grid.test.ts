// Rule: a table is read cell by cell only where the source says plainly where each cell
// starts and ends; every other table has no grid, so nothing can be typed into it.

import { describe, expect, it } from './kit.ts';
import { above, below, nameOf, readGrid, sameTable } from '../../../src/note-editor/grid.ts';
import { readAfresh } from './held.ts';

const words = (source: string) => readGrid(source)!.cells.map((c) => source.slice(c.from, c.to));
const places = (source: string) => readGrid(source)!.cells.map((c) => [c.text, c.row, c.col]);

const WEEK = `<table>
<thead>
<tr><th>Day</th><th>High</th><th>Low</th></tr>
</thead>
<tbody>
<tr><td>Monday</td><td>05:10</td><td><em>11:20</em></td></tr>
<tr><td>Tuesday</td><td>05:58</td><td></td></tr>
</tbody>
</table>`;

const SPANS = `<table>
<tr><td rowspan="2">Bell</td><td colspan="2">Rung by</td></tr>
<tr><td>hand</td><td>rope</td></tr>
<tr><td colspan="3">Post</td></tr>
<tr><td>Chain</td><td>-</td><td>iron</td></tr>
</table>`;

describe("reading a table", () => {
  it("finds what is between each cell's tags, and nothing more", () => {
    expect(words(WEEK)).toEqual(["Day", "High", "Low", "Monday", "05:10", "<em>11:20</em>", "Tuesday", "05:58", ""]);
    expect(places(WEEK).slice(3, 6)).toEqual([["Monday", 1, 0], ["05:10", 1, 1], ["11:20", 1, 2]]);
  });

  it("copes with implied end tags, odd spacing, comments and capitals", () => {
    const source = "<TABLE class='x'>\n<caption>Bells</caption>\n<TR ><td  align=left> one \n<td>two</TD ><!-- kept -->\n<tr>\n  <th>three<td>f&amp;r</tr></table>";
    expect(words(source)).toEqual([" one \n", "two", "three", "f&amp;r"]);
    expect(places(source).map(([, r, c]) => [r, c])).toEqual([[0, 0], [0, 1], [1, 0], [1, 1]]);
  });

  it("says which cells hold blocks, which are not typed into", () => {
    const grid = readGrid("<table><tr><td>a<br>b <a href='x.html'>c</a><td><p>d</p><td><ul><li>e</li></ul><td><table><tr><td>f</td></tr></table></td><td><b><h2>g</h2></b></tr></table>")!;
    expect(grid.cells.map((c) => c.blocks)).toEqual([false, true, true, true, true]);
  });

  it("has no grid where the parser would move something or guess at the end", () => {
    for (const source of [
      "<table>stray<tr><td>a</td></tr></table>",
      "<table><tr><td>a</td><p>stray</p></tr></table>",
      "<table><tr><td>a</td></tr>",
      "<table><tr><td>a</td></tr></table> after",
      "<table></table>",
      "<div>no table</div>",
    ]) expect([source, readGrid(source)]).toEqual([source, null]);
  });
});

describe("where a table's rows and cells stand, their own tags included", () => {
  const whole = (source: string) => readGrid(source)!.cells.map((c) => source.slice(c.start, c.end));
  const rows = (source: string) => readGrid(source)!.rows.map((r) => r && [source.slice(r.from, r.openTo), source.slice(r.closeFrom, r.to), source.slice(r.from, r.to)]);

  it("is from the first letter of the open tag to the last of the close tag", () => {
    expect(whole(WEEK).slice(2, 5)).toEqual(["<th>Low</th>", "<td>Monday</td>", "<td>05:10</td>"]);
    expect(rows(WEEK)[2]).toEqual(["<tr>", "</tr>", "<tr><td>Tuesday</td><td>05:58</td><td></td></tr>"]);
  });

  it("is up to the next tag where the close tag is left out, and nowhere for a row with no tag", () => {
    const source = "<table><thead><TR id=a><td>a<td>b</td>\n</thead><tr >\n<th>c</TH >\n<td>d\n</table>";
    expect(whole(source)).toEqual(["<td>a", "<td>b</td>", "<th>c</TH >", "<td>d\n"]);
    expect(rows(source)).toEqual([["<TR id=a>", "", "<TR id=a><td>a<td>b</td>\n"], ["<tr >", "", "<tr >\n<th>c</TH >\n<td>d\n"]]);
    expect(rows("<table><td>a<tr><td>b</td></tr></table>")).toEqual([null, ["<tr>", "</tr>", "<tr><td>b</td></tr>"]]);
  });

  it("tells a cell that would grow over a row put in under it", () => {
    const grows = (source: string) => readGrid(source)!.cells.map((c) => [c.text, c.rowSpan, c.grows]);
    expect(grows("<table><tr><td rowspan=2>a<td rowspan=0>b<td rowspan=3>c<td>d<tr><td>e</table>")).toEqual([["a", 2, false], ["b", 2, true], ["c", 2, true], ["d", 1, false], ["e", 1, false]]);
  });
});

describe("the cell above and below", () => {
  // Bell | Rung by  .
  //  ^   | hand | rope
  // Post (across all three)
  // Chain| -    | iron
  const grid = readGrid(SPANS)!;
  const named = (text: string) => grid.cells.find((c) => c.text === text)!;

  it("keeps to the column, over cells that take several rows or columns", () => {
    expect(places(SPANS)).toEqual([["Bell", 0, 0], ["Rung by", 0, 1], ["hand", 1, 1], ["rope", 1, 2], ["Post", 2, 0], ["Chain", 3, 0], ["-", 3, 1], ["iron", 3, 2]]);
    expect(below(grid, named("Bell"))?.text).toBe("Post");
    expect(below(grid, named("Rung by"))?.text).toBe("hand");
    expect(below(grid, named("rope"))?.text).toBe("Post");
    expect(above(grid, named("iron"))?.text).toBe("Post");
    expect(above(grid, named("rope"))?.text).toBe("Rung by");
    expect(above(grid, named("Post"))?.text).toBe("Bell");
  });

  it("is nothing past the first and last rows", () => {
    expect(above(grid, named("Rung by"))).toBeNull();
    expect(below(grid, named("iron"))).toBeNull();
  });

  it("takes the last cell of a row that is short of one", () => {
    const short = readGrid("<table><tr><td>a<td>b<td>c<tr><td>d<tr><td>e<td>f<td>g</table>")!;
    expect(below(short, short.cells[2]!)?.text).toBe("d");
    expect(above(short, short.cells[6]!)?.text).toBe("d");
  });
});

describe("what a cell is called", () => {
  const grid = readGrid(WEEK)!;
  it("is its column's heading and its row's first cell", () => {
    expect(nameOf(grid, grid.cells[4]!)).toBe("High, Monday");
  });
  it("counts where there are no words to go by", () => {
    expect(nameOf(grid, grid.cells[3]!)).toBe("Day, row 2");
    expect(nameOf(grid, grid.cells[1]!)).toBe("Heading of column 2");
    const bare = readGrid("<table><tr><td></td><td>x</td></tr></table>")!;
    expect(nameOf(bare, bare.cells[1]!)).toBe("Column 2, row 1");
  });
});

describe("whether an edit kept the table", () => {
  const cell = readGrid(WEEK)!.cells[4]!;
  const put = (from: number, to: number, text: string) => WEEK.slice(0, from) + text + WEEK.slice(to);

  it("is so while only that cell's words change", () => {
    expect(sameTable(WEEK, put(cell.from, cell.to, "05:11"), cell)).toBe(true);
    expect(sameTable(WEEK, put(cell.from, cell.to, ""), cell)).toBe(true);
    expect(sameTable(WEEK, put(cell.from, cell.from, "<b>x</b><br>"), cell)).toBe(true);
  });

  it("is not where a cell or row is lost, gained or joined, a block comes in, or another byte changes", () => {
    const after = cell.to + "</td>".length;
    for (const [why, now] of Object.entries({
      joined: put(cell.to, after + "<td>".length, ""),
      dropped: put(cell.from - 4, after, ""),
      gained: put(cell.to, cell.to, "</td><td>"),
      row: put(cell.to, cell.to, "</td></tr><tr><td>"),
      block: put(cell.from, cell.to, "<p>x</p>"),
      closed: put(cell.to, cell.to, "</table>"),
      commented: put(cell.to, cell.to, "<!--"),
      neighbour: put(cell.to, after + 5, "</td><td>1"),
      attribute: put(cell.from - 1, cell.from - 1, " id='x'"),
      spacing: `${WEEK} `,
    })) expect([why, sameTable(WEEK, now, cell)]).toEqual([why, false]);
  });
});

describe("a table's cells after an edit in one of them", () => {
  // the ends that may be left out, spans, formats, links and references, a cell with blocks
  const TABLES = [
    WEEK, SPANS,
    "<TABLE class=x>\n <tr ><TD >one <em>two</em></TD>\n<td\n>\n four\n</td></tr><!-- kept --></TABLE >",
    "<table><tr><td>one <i>two</i><td>two<tr><td>three\n<td>four &lt; five<tr><th>six</table>",
    "<table><tr><td><b>bold<td>x</b> y<td><ul><li>z</li></ul></table>",
  ];
  const WORDS = ["", "x", " a  b ", "<b>gull</b>", "<b>gull", "</b>", "a<br>b", "&amp", "&lt;", "<", "<a href='x'>k</a>", "a <!-- c -->", "<!--", "</td>", "</tr>", "<tr>", "<td>", "</table>", "<table></table>", "<p>x</p>", "<b x='", "<textarea>", "tide\n"];

  it("are what reading it afresh gives, or it is refused", () => {
    let [kept, refused] = [0, 0];
    for (const before of TABLES) {
      for (const cell of readGrid(before)!.cells) {
        for (const words of WORDS) {
          const after = before.slice(0, cell.from) + words + before.slice(cell.to);
          if (after === before) continue;
          const same = sameTable(before, after, cell);
          const back = readAfresh(after);
          if (same) expect([after, readGrid(after)]).toEqual([after, back]);
          const shape = (cells: { row: number; col: number; blocks: boolean }[] | undefined) => cells?.map((c) => [c.row, c.col, c.blocks]);
          const [own, was] = [back?.cells[cell.index], readGrid(before)!.cells];
          const wanted = JSON.stringify(shape(back?.cells)) === JSON.stringify(shape(was)) && own!.from === cell.from && own!.to === cell.from + words.length;
          expect([after, same]).toEqual([after, wanted]);
          if (same) kept++;
          else refused++;
        }
      }
    }
    expect([kept > 200, refused > 200]).toEqual([true, true]);
  });
});
