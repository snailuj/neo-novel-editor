// Rule: a cell's own source reads as one run of words with nothing before or after it, and
// every edit the note editor makes there leaves one run: no edit splits it, wraps it in a
// block or reaches past its ends.

import { describe, expect, it } from './kit.ts';
import { parseCell, parseModel } from '../../../src/note-editor/model.ts';
import { backspace, deleteForward, deleteRange, deleteWord, insertText, softBreak, splitBlock, type Edit } from '../../../src/note-editor/edits.ts';
import { insertBlocks, insertPlain } from '../../../src/note-editor/paste.ts';
import { sanitise } from '../../../src/note-editor/sanitise.ts';
import { applyChanges } from '../../../src/note-editor/patch.ts';
import { marked, withCursor } from './marked.ts';

const run = (text: string, op: (model: ReturnType<typeof parseCell>, from: number, to: number) => Edit): string => {
  const { source, from, to } = marked(text);
  const edit = op(parseCell(source), from, to);
  return withCursor(applyChanges(source, edit.changes), edit.cursor);
};
const runs = (source: string) => parseCell(source).runs.map((r) => source.slice(r.from, r.to));

describe("a cell's own source", () => {
  it("is one run, empty or not, without the layout round it", () => {
    for (const [source, text] of [["", ""], ["05:10", "05:10"], ["\n  a <b>b</b><br>c \n", "a <b>b</b><br>c"], ["<!-- kept -->", ""], [" \n ", ""], ["a &amp; b", "a &amp; b"]]) {
      expect([source, runs(source!)]).toEqual([source, [text]]);
    }
  });

  it("reads again as a cell, where a note's source reads again as a note", () => {
    expect(parseCell("a").read("b").root.tag).toBe("td");
    expect(parseModel("<p>a</p>").read("b").root.tag).toBe("body");
  });
});

describe("edits in a cell", () => {
  it("stop at its ends", () => {
    expect(run("|a", (m, p) => backspace(m, p))).toBe("|a");
    expect(run("a|", (m, p) => deleteForward(m, p))).toBe("a|");
    expect(run("|", (m, p) => backspace(m, p))).toBe("|");
    expect(run("|", (m, p) => deleteForward(m, p))).toBe("|");
    expect(run("|a", (m, p) => deleteWord(m, p, -1))).toBe("|a");
    // and still delete inside them
    expect(run("a&amp;|b", (m, p) => backspace(m, p))).toBe("a|b");
    expect(run("a|b", (m, p) => deleteForward(m, p))).toBe("a|");
  });

  it("type into an empty cell and clear a full one, with no paragraph round the words", () => {
    expect(run("|", (m, p) => insertText(m, p, p, "a<b"))).toBe("a&lt;b|");
    expect(run("|<b>a</b> c|", (m, a, b) => deleteRange(m, a, b))).toBe("|");
    expect(run("|\n", (m, p) => insertText(m, p, p, "x"))).toBe("x|\n");
    // the layout round the words can be in the selection
    expect(run("|\n x \n|", (m, a, b) => deleteRange(m, a, b))).toBe("|");
    expect(run("|\n x \n|", (m, a, b) => insertPlain(m, a, b, "a\nb"))).toBe("a<br>b|");
  });

  it("break the line and never the cell, whichever break is asked for", () => {
    expect(run("a|b", (m, p) => softBreak(m, p))).toBe("a<br>|b");
    expect(run("a|b", (m, p) => splitBlock(m, p))).toBe("a<br>|b");
    expect(run("|", (m, p) => splitBlock(m, p))).toBe("<br>|");
  });

  it("take a pasted table's words as lines, wherever in what is pasted the table stands", () => {
    const small = "<table><caption>two</caption><tbody><tr><td>three</td><th><b>four</b></th></tr></tbody></table>";
    const lines = "one<br>two<br>three<br><strong>four</strong>";
    for (const html of [`<table><tr><td>one</td><td>${small}</td></tr></table>`, `<table><tr><td>one${small}</td></tr></table>`, `<table><tr><td>one</td><td><table><tr><td>${small}</td></tr></table></td></tr></table>`,
      `<ul><li>one${small}</li></ul>`, `<blockquote><p>one</p>${small}</blockquote>`, `<div>one<div>${small}</div></div>`]) {
      expect([html, run("a |b", (m, p) => insertBlocks(m, p, p, sanitise(html, true)))]).toEqual([html, `a ${lines}|b`]);
    }
  });

  it("take pasted blocks as lines", () => {
    const html = "<h2>Bell</h2><p>three <b>strokes</b></p><ul><li>one</li><li>two</li></ul><table><tr><td>x</td><td>y</td></tr></table>";
    expect(run("a|b", (m, p) => insertBlocks(m, p, p, sanitise(html, true)))).toBe("aBell<br>three <strong>strokes</strong><br>one<br>two<br>x<br>y|b");
    expect(run('<a href="k.html">a|b</a>', (m, p) => insertBlocks(m, p, p, sanitise('<p>see <a href="keeper.html">keeper</a></p><p>now</p>')))).toBe('<a href="k.html">asee keeper<br>now|b</a>');
    expect(run("|ab|", (m, a, b) => insertPlain(m, a, b, "one\n\ntwo\nthree"))).toBe("one<br>two<br>three|");
  });
});
