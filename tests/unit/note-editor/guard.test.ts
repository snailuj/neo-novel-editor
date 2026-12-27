// Rule: an edit made through a cell changes that cell's words or nothing at all, whether it
// is made, undone or redone, and whatever has happened to the table since.

import { afterEach, describe, expect, it, mock } from './kit.ts';
import { isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { Transaction } from '@codemirror/state';
import { readGrid } from '../../../src/note-editor/grid.ts';
import { throughCell, trusted } from '../../../src/note-editor/state.ts';
import { assertHeld } from './held.ts';
import { cellWithCaret, inCell, mount, press, pressOn, select, tableCell, type } from './mount.ts';

const TABLE = "<table>\n<tr><td>Bell</td><td>three</td></tr>\n<tr><td>Chain</td><td></td></tr>\n</table>";
const NOTE = `<p>a</p>\n${TABLE}\n<p>b</p>`;
const at = NOTE.indexOf("<table>");
const cell = (text: string) => {
  const found = readGrid(TABLE)!.cells.find((c) => c.text === text)!;
  return { from: at + found.from, to: at + found.to };
};

let warned: string[] = [];
const quiet = () => mock.method(console, "warn", (...args: unknown[]) => { warned.push(String(args[0])); });

afterEach(() => {
  document.body.textContent = "";
  warned = [];
  mock.restoreAll();
});

/** An edit as the cell's own editor sends it, right or wrong. */
function through(editor: ReturnType<typeof mount>, start: number, changes: { from: number; to?: number; insert?: string }[]): void {
  editor.view.dispatch({ changes, effects: throughCell.of(start), userEvent: "input.type", annotations: trusted.of(true) });
}

describe("an edit made through a cell", () => {
  it("is kept while it stays inside that cell", () => {
    const editor = mount(NOTE);
    const { from, to } = cell("three");
    through(editor, from, [{ from, to, insert: "four" }]);
    expect(editor.getDoc()).toBe(NOTE.replace("three", "four"));
    through(editor, cell("").from - 1, [{ from: cell("").from - 1, insert: "<em>x</em>" }]);
    expect(editor.getDoc()).toBe(NOTE.replace("three", "four").replace("<td></td>", "<td><em>x</em></td>"));
  });

  it("is refused whole where it reaches past the cell or changes the table's shape", () => {
    quiet();
    const { from, to } = cell("three");
    const wrong: [string, { from: number; to?: number; insert?: string }[]][] = [
      ["joins two cells", [{ from: from - "</td><td>".length, to: from }]],
      ["closes the cell", [{ from, insert: "</td><td>" }]],
      ["adds a row", [{ from: to, insert: "</td></tr><tr><td>" }]],
      ["puts a block in", [{ from, to, insert: "<p>x</p>" }]],
      ["closes the table", [{ from, insert: "</table>" }]],
      ["swallows what follows", [{ from: to, insert: "<!--" }]],
      ["also writes elsewhere in the table", [{ from: cell("Bell").from, insert: "x" }, { from, insert: "x" }]],
      ["also writes elsewhere in the note", [{ from: 3, insert: "x" }, { from, insert: "x" }]],
      ["swaps a letter above the table", [{ from: 3, to: 4, insert: "z" }, { from, insert: "x" }]],
      ["writes only elsewhere", [{ from: 3, insert: "x" }]],
      ["leaves a tag open", [{ from, insert: "<b>" }]],
    ];
    for (const [why, changes] of wrong) {
      const editor = mount(NOTE);
      through(editor, from, changes);
      expect([why, editor.getDoc()]).toEqual([why, NOTE]);
      expect(undoDepth(editor.view.state)).toBe(0);
    }
    expect(warned).toHaveLength(wrong.length);
  });

  it("is refused where no cell starts", () => {
    quiet();
    const editor = mount(NOTE);
    through(editor, cell("three").from + 1, [{ from: cell("three").from + 1, insert: "x" }]);
    through(editor, 3, [{ from: 3, insert: "x" }]);
    expect(editor.getDoc()).toBe(NOTE);
  });
});

describe("undo of an edit made through a cell", () => {
  /** "three" typed over with "four", after a change to the paragraph above. */
  const edited = () => {
    const editor = mount(NOTE);
    select(editor, 4);
    type(editor, "!");
    const { from, to } = cell("three");
    through(editor, from + 1, [{ from: from + 1, to: to + 1, insert: "four" }]);
    expect(undoDepth(editor.view.state)).toBe(2);
    return editor;
  };
  const outside = (editor: ReturnType<typeof mount>, was: string, now: string) => {
    const doc = editor.getDoc();
    const from = doc.indexOf(was);
    expect(from).toBeGreaterThan(0);
    editor.view.dispatch({ changes: { from, to: from + was.length, insert: now }, annotations: [trusted.of(true), Transaction.addToHistory.of(false)] });
  };

  it("gives the words back, and redo takes them again", () => {
    const editor = edited();
    undo(editor.view);
    expect(editor.getDoc()).toBe(NOTE.replace("a</p>", "a!</p>"));
    redo(editor.view);
    expect(editor.getDoc()).toBe(NOTE.replace("a</p>", "a!</p>").replace("three", "four"));
  });

  it("works the same with the note shown as HTML", () => {
    const editor = edited();
    editor.setMode("source");
    undo(editor.view);
    expect(editor.getDoc()).toBe(NOTE.replace("a</p>", "a!</p>"));
  });

  it("still finds its cell after rows are put in above it from outside", () => {
    const editor = edited();
    outside(editor, "<tr><td>Bell", "<tr><td>Post</td><td>one</td></tr>\n<tr><td>Bell");
    undo(editor.view);
    expect(editor.getDoc()).toContain("<tr><td>Post</td><td>one</td></tr>\n<tr><td>Bell</td><td>three</td></tr>");
  });

  it("puts nothing back inside a tag another hand has written there", () => {
    quiet();
    const start = NOTE.replace("three", "three>");
    const editor = mount(start);
    const { from, to } = cell("three");
    through(editor, from, [{ from, to, insert: "four" }]);
    // the > stays, and becomes the end of a tag
    editor.update(start.replace("three>", "<b>gull</b>"));
    const theirs = editor.getDoc();
    undo(editor.view);
    expect(editor.getDoc()).toBe(theirs);
    expect(warned).toHaveLength(1);
  });

  it("gives back a cell whose tags never matched, and redo takes it again", () => {
    const odd = NOTE.replace("three", "th</i>ree");
    const editor = mount(odd);
    const from = odd.indexOf("th</i>ree");
    through(editor, from, [{ from, to: from + "th</i>ree".length, insert: "four" }]);
    expect(editor.getDoc()).toBe(NOTE.replace("three", "four"));
    undo(editor.view);
    expect(editor.getDoc()).toBe(odd);
    redo(editor.view);
    undo(editor.view);
    expect(editor.getDoc()).toBe(odd);
  });

  it("puts nothing back between the rows when its own is gone, and goes on to what came before", () => {
    quiet();
    const editor = edited();
    outside(editor, "<tr><td>Bell</td><td>four</td></tr>\n", "");
    const without = editor.getDoc();
    undo(editor.view);
    expect(editor.getDoc()).toBe(without);
    expect(warned).toHaveLength(1);
    undo(editor.view);
    expect(editor.getDoc()).toBe(without.replace("a!</p>", "a</p>"));
    while (redoDepth(editor.view.state)) redo(editor.view);
    expect(editor.getDoc()).toBe(without);
  });
});

describe("undo in a cell after another hand changed the table", () => {
  type Rows = string[][];
  const ROWS: Rows = [["Mon", "5"], ["Tue", "7"], ["Wed", "8"]];
  const tableOf = (rows: Rows, between: string) => `<body>\n<p>a</p>\n<table>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join(between)}</tr>`).join(between)}</table>\n<p>b</p>\n</body>`;
  const typeIn = (editor: ReturnType<typeof mount>) => type(inCell(editor), "X");
  const wipe = (editor: ReturnType<typeof mount>) => {
    select(inCell(editor), 0, inCell(editor).view.state.doc.length);
    press(inCell(editor), "Backspace");
  };

  // where the edit is made, and the rows as the other hand leaves them; `true` where the cell can still be told
  const CASES: [string, [number, number], (rows: Rows) => Rows, boolean][] = [
    ["its row written over", [0, 1], (r) => [["Sun", "9"], r[1]!, r[2]!], false],
    ["its row taken out", [1, 1], (r) => [r[0]!, r[2]!], false],
    ["its row taken out, from the first cell", [1, 0], (r) => [r[0]!, r[2]!], false],
    ["a row put in above", [1, 1], (r) => [["Sun", "9"], ...r], true],
    ["a row put in above, from the first cell", [1, 0], (r) => [["Sun", "9"], ...r], true],
    ["its row put in twice", [1, 1], (r) => [r[0]!, r[1]!, r[1]!, r[2]!], false],
    ["a column put in before it", [1, 1], (r) => r.map(([a, b]) => [a!, "w", b!]), false],
    ["another cell changed", [1, 1], (r) => [r[0]!, r[1]!, ["Wed", "9"]], true],
  ];
  for (const [how, act] of [["typed in", typeIn], ["wiped", wipe]] as const) {
    for (const [name, [row, col], change, stays] of CASES) {
      it(`${how}, then ${name}: gives that cell its words back or changes nothing, and moves the caret to no other cell`, () => {
        quiet();
        for (const between of ["\n", ""]) {
          const editor = mount(tableOf(ROWS, between));
          pressOn(tableCell(editor, row, col));
          act(editor);
          const doc = editor.getDoc();
          const rows = [...doc.matchAll(/<tr>.*?<\/tr>/gs)].map((m) => [...m[0].matchAll(/<td>(.*?)<\/td>/gs)].map((c) => c[1]!));
          expect(rows).not.toEqual(ROWS);
          const theirs = tableOf(change(rows), between);
          editor.update(theirs);
          const caret = [editor.view.state.selection.main.head, cellWithCaret(editor)?.textContent];
          editor.run("undo");
          if (stays) {
            expect(editor.getDoc()).toBe(tableOf(change(ROWS), between));
            expect(cellWithCaret(editor)?.textContent).toBe(ROWS[row]![col]);
          } else {
            expect(editor.getDoc()).toBe(theirs);
            expect([editor.view.state.selection.main.head, cellWithCaret(editor)?.textContent]).toEqual(caret);
          }
          editor.destroy();
        }
      });
    }
  }

  const PLACES: [string, (doc: string) => string][] = [
    ["its table replaced by a paragraph", (doc) => doc.replace(/<table>.*<\/table>/s, "<p>New words</p>")],
    ["its table replaced by a list", (doc) => doc.replace(/<table>.*<\/table>/s, "<ul>\n<li>oak</li>\n</ul>")],
    ["its table taken out", (doc) => doc.replace(/<table>.*<\/table>\n/s, "")],
    ["a column and a paragraph under it put in", (doc) => doc.replaceAll("<tr>", "<tr><td></td>").replace("</table>\n", "</table>\n<p>New words</p>\n")],
  ];
  for (const [name, change] of PLACES) {
    it(`refused after ${name}, never touches the note, and the next letters go where they show`, () => {
      quiet();
      const ways = ["\n", ""].flatMap((between) => (["undo typed", "undo wiped", "redo typed"] as const).map((how) => ({ between, how })));
      for (const { between, how } of ways) {
        const seen: string[] = [];
        const editor = mount(tableOf(ROWS, between), { onChange: (doc) => { seen.push(doc); } });
        pressOn(tableCell(editor, 1, 1));
        (how === "undo wiped" ? wipe : typeIn)(editor);
        if (how === "redo typed") editor.run("undo");
        editor.update(change(editor.getDoc()));
        const theirs = editor.getDoc();
        assertHeld(editor);
        seen.length = 0;
        editor.run(how === "redo typed" ? "redo" : "undo");
        expect([how, editor.getDoc(), seen]).toEqual([how, theirs, []]);
        assertHeld(editor);
        const end = theirs.indexOf("b</p>") + 1;
        select(editor, end);
        type(editor, " and more");
        expect(editor.getDoc()).toBe(theirs.replace("b</p>", "b and more</p>"));
        const words = theirs.indexOf("New words</p>");
        if (words > 0) {
          select(editor, words + "New words".length);
          type(editor, "!");
          expect(editor.getDoc()).toContain("<p>New words!</p>");
        }
        assertHeld(editor);
        editor.destroy();
      }
    });
  }

  // what the writer takes out after wiping "7", each given back by an undo before the other hand comes
  type Cut = (editor: ReturnType<typeof mount>) => void;
  const inHtml = (cut: (doc: string) => [string, string]): Cut => (editor) => {
    editor.setMode("source");
    const doc = editor.getDoc();
    const [first, last] = cut(doc);
    const from = doc.indexOf(first);
    editor.view.dispatch({ changes: { from, to: doc.indexOf(last, from) + last.length }, userEvent: "delete.cut", annotations: isolateHistory.of("full") });
  };
  const CUTS: [string, Cut][] = [
    ["nothing", () => {}],
    ["a selection over the table", (editor) => {
      const doc = editor.getDoc();
      editor.view.dispatch({ selection: { anchor: doc.indexOf("a</p>"), head: doc.indexOf("b</p>") + 1 }, annotations: isolateHistory.of("full") });
      press(editor, "Backspace");
      expect(editor.getDoc()).not.toContain("<table>");
    }],
    ["the table, in HTML view", inHtml(() => ["<table>", "</table>"])],
    ["the row, in HTML view", inHtml(() => ["<tr><td>Tue", "</tr>"])],
    ["what stands before the cell's words, in HTML view", inHtml(() => ["<tr><td>Tue", "</td><td>"])],
    ["the cell, in HTML view", inHtml(() => ["<td></td>", "<td></td>"])],
  ];
  const HANDS: [string, (rows: Rows) => Rows, boolean][] = [
    ["nothing changed", (r) => r, true],
    ["a row put in above", (r) => [["Sun", "9"], ...r], true],
    ["its row taken out", (r) => [r[0]!, r[2]!], false],
    ["its row replaced", (r) => [r[0]!, ["Zed", ""], r[2]!], false],
    ["two rows swapped", (r) => [r[0]!, r[2]!, r[1]!], false],
  ];
  for (const [taken, cut] of CUTS) {
    it(`wiped, then ${taken} taken out and given back: undo writes in that very cell or not at all`, () => {
      quiet();
      for (const [hand, change, stays, step] of HANDS.flatMap((h) => (["undo", "redo"] as const).map((step) => [...h, step] as const))) {
        const editor = mount(tableOf(ROWS, ""));
        const wiped: Rows = [ROWS[0]!, ["Tue", ""], ROWS[2]!];
        pressOn(tableCell(editor, 1, 1));
        wipe(editor);
        const doc = editor.getDoc();
        expect(doc).toBe(tableOf(wiped, ""));
        cut(editor);
        if (taken !== "nothing") {
          expect(editor.getDoc()).not.toBe(doc);
          editor.run("undo");
        }
        editor.setMode("live");
        expect(editor.getDoc()).toBe(doc);
        if (step === "redo") editor.run("undo");
        const [now, then] = step === "undo" ? [wiped, ROWS] : [ROWS, wiped];
        editor.update(tableOf(change(now), ""));
        editor.run(step);
        // a row that has gone takes its undo with it, and a new one in its place gets nothing
        expect([hand, step, editor.getDoc()]).toEqual([hand, step, tableOf(change(stays ? then : now), "")]);
        assertHeld(editor);
        editor.destroy();
      }
    });
  }

  it("finds a cell taken out where the undo brings it back, though the note has moved round it since", () => {
    const editor = mount(tableOf(ROWS, "\n"));
    pressOn(tableCell(editor, 1, 1));
    wipe(editor);
    inHtml(() => ["<tr><td>Tue", "</tr>\n"])(editor);
    editor.setMode("live");
    const [sun, ...rest]: Rows = [["Sun", "9"], ...ROWS];
    editor.update(tableOf([sun!, ROWS[0]!, ROWS[2]!], "\n"));
    editor.run("undo");
    expect(editor.getDoc()).toBe(tableOf([sun!, ROWS[0]!, ["Tue", ""], ROWS[2]!], "\n"));
    editor.run("undo");
    expect(editor.getDoc()).toBe(tableOf([sun!, ...rest], "\n"));
  });

  it("refuses an undo that does not say by name which cell it was made in", () => {
    quiet();
    const editor = mount(NOTE);
    const { from } = cell("three");
    const nameless = (userEvent: string) => {
      editor.view.dispatch({ changes: { from, insert: "x" }, effects: throughCell.of(from), annotations: trusted.of(true), userEvent, filter: false });
    };
    for (const event of ["undo", "redo"]) nameless(event);
    expect(editor.getDoc()).toBe(NOTE);
    expect(warned).toHaveLength(2);
    nameless("input.type");
    expect(editor.getDoc()).toBe(NOTE.replace("three", "xthree"));
  });

  it("does not find a cell taken out in another put there before the undo", () => {
    quiet();
    const editor = mount(tableOf(ROWS, "\n"));
    pressOn(tableCell(editor, 1, 1));
    wipe(editor);
    inHtml(() => ["<tr><td>Tue", "</tr>\n"])(editor);
    const zed = tableOf([ROWS[0]!, ["Zed", ""], ROWS[2]!], "\n");
    editor.update(zed);
    editor.setMode("live");
    editor.run("undo");
    expect(editor.getDoc()).toContain("Tue");
    const both = editor.getDoc();
    editor.update(both.replace(/<tr><td>Tue.*?<\/tr>\n/s, ""));
    expect(editor.getDoc()).toBe(zed);
    editor.run("undo");
    expect(editor.getDoc()).toBe(zed);
  });

  it("goes on to the edit before one it had to leave, in a cell of the same table", () => {
    quiet();
    const editor = mount(tableOf([["a"], ["b"], ["c"]], ""));
    pressOn(tableCell(editor, 1, 0));
    typeIn(editor);
    pressOn(tableCell(editor, 0, 0));
    wipe(editor);
    editor.update(tableOf([["Xb"], ["c"]], ""));
    editor.run("undo");
    expect(editor.getDoc()).toBe(tableOf([["Xb"], ["c"]], ""));
    expect(warned).toHaveLength(1);
    editor.run("undo");
    expect(editor.getDoc()).toBe(tableOf([["b"], ["c"]], ""));
  });

  it("leaves the caret where it is when another hand has left nothing of the edit", () => {
    const start = tableOf(ROWS, "\n");
    const editor = mount(start);
    pressOn(tableCell(editor, 1, 1));
    typeIn(editor);
    editor.update(start);
    select(editor, start.indexOf("b</p>") + 1);
    editor.run("undo");
    expect(editor.getDoc()).toBe(start);
    expect(editor.view.state.selection.main.head).toBe(start.indexOf("b</p>") + 1);
  });

  it("does nothing again where it did nothing: a refused undo leaves no redo that writes", () => {
    quiet();
    const blank = ["", ""];
    const editor = mount(tableOf([["Day", "High"], blank, blank], ""));
    pressOn(tableCell(editor, 2, 0));
    type(inCell(editor), "x");
    // the row typed in went up, or a new one came above it: nothing written says which
    editor.update(tableOf([["Day", "High"], blank, blank, ["x", ""]], ""));
    type(inCell(editor), "y");
    const typed = editor.getDoc();
    expect(typed).toContain("<tr><td>xy</td><td></td></tr>");
    editor.run("undo");
    const undone = editor.getDoc();
    editor.run("redo");
    expect([undone, editor.getDoc()]).toEqual([undone, typed]);
    assertHeld(editor);
  });

  it("does the same for an edit undone in HTML view and made again in the page", () => {
    quiet();
    const editor = mount(tableOf(ROWS, ""));
    pressOn(tableCell(editor, 1, 0));
    typeIn(editor);
    editor.setMode("source");
    editor.run("undo");
    editor.setMode("live");
    const theirs = tableOf([ROWS[0]!, ROWS[2]!], "");
    editor.update(theirs);
    editor.run("redo");
    expect(editor.getDoc()).toBe(theirs);
  });
});
