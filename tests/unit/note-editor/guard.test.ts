// Rule: an edit made through a cell changes that cell's words or nothing at all, whether it
// is made, undone or redone, and whatever has happened to the table since.

import { afterEach, describe, expect, it, mock } from './kit.ts';
import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { Transaction } from '@codemirror/state';
import { readGrid } from '../../../src/note-editor/grid.ts';
import { throughCell } from '../../../src/note-editor/guard.ts';
import { trusted } from '../../../src/note-editor/state.ts';
import { mount, select, type } from './mount.ts';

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
