// Rule: undo and redo change the writer's own words and never those that came from outside. A step
// that stands where outside text went in, or took the place of the writer's, is passed over; the
// steps on each side of it still work. Cells of a table have their own rule (guard.test.ts).

import { afterEach, describe, expect, it } from './kit.ts';
import { isolateHistory } from '@codemirror/commands';
import { mount, select, type } from './mount.ts';

afterEach(() => { document.body.textContent = ""; });

type Editor = ReturnType<typeof mount>;
const NOTE = '<p>The harbour floods. None.</p>\n<p class="lamps">The keepers write.</p>\n<p>Last.</p>';

/** Typed after `text`, as a step of its own. */
function typeAfter(editor: Editor, text: string, words: string): void {
  select(editor, editor.getDoc().indexOf(text) + text.length);
  editor.view.dispatch({ annotations: isolateHistory.of("full") });
  type(editor, words);
}
/** The last letters of `text` taken out, one key at a time. */
function backspace(editor: Editor, text: string, times: number): void {
  const end = editor.getDoc().indexOf(text) + text.length;
  select(editor, end);
  editor.view.dispatch({ annotations: isolateHistory.of("full") });
  for (let n = 1; n <= times; n++) editor.view.dispatch({ changes: { from: end - n, to: end - n + 1 }, userEvent: "delete.backward" });
}
const outside = (editor: Editor, from: string, to: string): string => {
  const doc = editor.getDoc();
  expect(doc).toContain(from);
  editor.update(doc.replace(from, to));
  return doc.replace(from, to);
};
const all = (editor: Editor, command: "undo" | "redo", times = 5) => { for (let n = 0; n < times; n++) editor.run(command); };

describe("undo after text from outside where the writer had typed", () => {
  const CASES: [string, (editor: Editor) => void, string, string][] = [
    ["words typed, and the sentence written anew", (e) => typeAfter(e, "None.", " Bells."), "None. Bells.", "Never at all."],
    ["letters taken out, and the word gone on with", (e) => backspace(e, "None.", 3), "No", "None of it."],
    ["a class cut short in the HTML, and another put in", (e) => { e.setMode("source"); backspace(e, 'class="lamps', 2); }, "lam", "keepers"],
    ["words typed, and the paragraph taken out", (e) => typeAfter(e, "Last.", " Bells."), "\n<p>Last. Bells.</p>", ""],
  ];
  for (const [name, act, from, to] of CASES) {
    it(`${name}: neither undo nor redo touches it`, () => {
      const editor = mount(NOTE);
      act(editor);
      expect(editor.getDoc()).not.toBe(NOTE);
      const theirs = outside(editor, from, to);
      for (const command of ["undo", "redo", "undo"] as const) {
        all(editor, command);
        expect(editor.getDoc()).toBe(theirs);
      }
    });
  }

  it("the writer's text put back from outside, then undo: it stays whole", () => {
    const editor = mount(NOTE);
    typeAfter(editor, "None.", " Bells.");
    outside(editor, "None. Bells.", "Never at all.");
    const back = outside(editor, "Never at all.", "None. Bells.");
    all(editor, "undo");
    expect(editor.getDoc()).toBe(back);
  });

  it("a step undone before the text came is not done again over it", () => {
    const editor = mount(NOTE);
    typeAfter(editor, "None.", " Bells.");
    editor.run("undo");
    expect(editor.getDoc()).toBe(NOTE);
    const theirs = outside(editor, "None.", "None. Not one.");
    all(editor, "redo");
    expect(editor.getDoc()).toBe(theirs);
  });
});

describe("undo of the writer's typing beside that", () => {
  it("elsewhere in the note, before and after the step that is passed over, at one press each", () => {
    const editor = mount(NOTE);
    typeAfter(editor, "Last.", " One.");
    typeAfter(editor, "None.", " Bells.");
    const theirs = outside(editor, "None. Bells.", "Never at all.");
    typeAfter(editor, "keepers", " now");
    editor.run("undo");
    expect(editor.getDoc()).toBe(theirs);
    editor.run("undo");
    expect(editor.getDoc()).toBe(theirs.replace(" One.", ""));
    all(editor, "redo");
    expect(editor.getDoc()).toBe(theirs.replace("keepers", "keepers now"));
  });

  it("again and again: a step passed over once costs no press later", () => {
    const editor = mount(NOTE);
    typeAfter(editor, "None.", " Bells.");
    typeAfter(editor, "keepers", " now");
    const theirs = outside(editor, "None. Bells.", "Never at all.");
    const undone = theirs.replace(" now", "");
    // the second undo finds only the step that has no place, and passes over it
    for (const [command, want] of [["undo", undone], ["undo", undone], ["redo", theirs], ["redo", theirs], ["undo", undone]] as const) {
      editor.run(command);
      expect(editor.getDoc()).toBe(want);
    }
  });

  it("in the same line, where another part of it changed", () => {
    const editor = mount(NOTE);
    typeAfter(editor, "None.", " Bells.");
    outside(editor, "The harbour", "The old harbour");
    editor.run("undo");
    expect(editor.getDoc()).toBe(NOTE.replace("The harbour", "The old harbour"));
    editor.run("redo");
    expect(editor.getDoc()).toBe(NOTE.replace("The harbour", "The old harbour").replace("None.", "None. Bells."));
  });

  it("a tag put in beside one that is then written anew goes, and one beside words written anew does not", () => {
    const HEAD = '<meta name="mood" content="grey">';
    const editor = mount(`${HEAD}\n${NOTE}`, { mode: "source" });
    typeAfter(editor, HEAD, '<meta name="stage" content="baby">');
    typeAfter(editor, "None", "</p><p>");
    outside(editor, "None</p><p>.</p>", "Never</p><p>.</p>");
    const theirs = outside(editor, '"grey"', '"low"');
    editor.run("undo");
    const taken = theirs.replace('<meta name="stage" content="baby">', "");
    expect(editor.getDoc()).toBe(taken);
    editor.run("redo");
    expect(editor.getDoc()).toBe(theirs);
    editor.run("redo");
    expect(editor.getDoc()).toBe(theirs);
  });

  it("in the text from outside itself, typed after it came", () => {
    const editor = mount(NOTE);
    typeAfter(editor, "None.", " Bells.");
    const theirs = outside(editor, "None. Bells.", "Never at all.");
    typeAfter(editor, "Never", " ever");
    typeAfter(editor, "at all.", " So.");
    editor.run("undo");
    expect(editor.getDoc()).toBe(theirs.replace("Never", "Never ever"));
    all(editor, "undo");
    expect(editor.getDoc()).toBe(theirs);
  });
});
