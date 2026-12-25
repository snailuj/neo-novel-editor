// What is typed at the edge of a link, and the one time it may join it.

import { afterEach, describe, expect, it } from './kit.ts';
import { mount, paste, press, select, type } from './mount.ts';

afterEach(() => {
  document.body.textContent = "";
});

const LINK = '<a href="k.html">';
const note = (body: string): string => `<p>${body}</p>`;
const ROAD = note(`by ${LINK}road</a> home`);

/** The caret put just after the first `before` in the note. */
function caretAfter(editor: ReturnType<typeof mount>, before: string): void {
  select(editor, editor.getDoc().indexOf(before) + before.length);
}

/** What a phone keyboard does: the word so far replaces the word before it. */
function compose(editor: ReturnType<typeof mount>, word: string): void {
  let from = editor.view.state.selection.main.head;
  for (let i = 1; i <= word.length; i++) {
    const to = editor.view.state.selection.main.head;
    const text = word.slice(0, i);
    editor.view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: "input.type.compose" });
    // the editor may have put the first letter somewhere else
    from = editor.view.state.selection.main.head - text.length;
  }
}

describe("text typed at either edge of a link goes outside it", () => {
  const cases = [
    ["at the right edge, inside the closing tag", `by ${LINK}road`, "XY", `by ${LINK}road</a>XY home`],
    ["at the right edge, outside it", `by ${LINK}road</a>`, "XY", `by ${LINK}road</a>XY home`],
    ["at the left edge, inside the opening tag", `by ${LINK}`, "XY", `by XY${LINK}road</a> home`],
    ["at the left edge, outside it", `by `, "XY", `by XY${LINK}road</a> home`],
  ] as const;
  for (const [name, before, text, body] of cases) {
    it(name, () => {
      const editor = mount(ROAD);
      caretAfter(editor, before);
      type(editor, text);
      expect(editor.getDoc()).toBe(note(body));
    });
  }

  it("and text typed within the link stays in it", () => {
    const editor = mount(ROAD);
    caretAfter(editor, `by ${LINK}ro`);
    type(editor, "XY");
    expect(editor.getDoc()).toBe(note(`by ${LINK}roXYad</a> home`));
  });

  it("when the link ends in other formatting", () => {
    const editor = mount(note(`by ${LINK}the <em>road</em></a> home`));
    caretAfter(editor, "<em>road");
    type(editor, "X");
    expect(editor.getDoc()).toBe(note(`by ${LINK}the <em>road</em></a>X home`));
  });

  it("when the browser reports the letter inside the link, wherever the caret was", () => {
    const editor = mount(ROAD);
    const at = ROAD.indexOf("</a>");
    editor.view.dispatch({ changes: { from: at, insert: "s" }, selection: { anchor: at + 1 }, userEvent: "input.type" });
    expect(editor.getDoc()).toBe(note(`by ${LINK}road</a>s home`));
    expect(editor.view.state.selection.main.head).toBe(ROAD.indexOf("</a>") + "</a>s".length);
  });

  it("when a phone keyboard composes the word", () => {
    const editor = mount(ROAD);
    caretAfter(editor, `by ${LINK}road`);
    compose(editor, "side");
    expect(editor.getDoc()).toBe(note(`by ${LINK}road</a>side home`));
  });

  it("when the text is pasted", () => {
    const editor = mount(ROAD);
    caretAfter(editor, `by ${LINK}road`);
    paste(editor, { text: "XY" });
    expect(editor.getDoc()).toBe(note(`by ${LINK}road</a>XY home`));
  });

  it("but bold and italic keep what is typed at their end, as before", () => {
    const editor = mount(note("by <strong>road</strong> <em>home</em>"));
    caretAfter(editor, "<strong>road");
    type(editor, "s");
    caretAfter(editor, "<em>home");
    type(editor, "r");
    expect(editor.getDoc()).toBe(note("by <strong>roads</strong> <em>homer</em>"));
  });

  it("and so does an anchor that links nowhere", () => {
    const editor = mount(note('by <a id="r">road</a> home'));
    caretAfter(editor, '<a id="r">road');
    type(editor, "s");
    expect(editor.getDoc()).toBe(note('by <a id="r">roads</a> home'));
  });
});

describe("letters typed straight after erasing from inside a link go back into it", () => {
  const erased = () => {
    const editor = mount(ROAD);
    caretAfter(editor, `by ${LINK}road`);
    press(editor, "Backspace");
    expect(editor.getDoc()).toBe(note(`by ${LINK}roa</a> home`));
    return editor;
  };
  const joined = note(`by ${LINK}roads</a> home`);
  const apart = note(`by ${LINK}roa</a>ds home`);

  it("letters, digits, apostrophes and hyphens", () => {
    const editor = erased();
    type(editor, "d's-2é");
    expect(editor.getDoc()).toBe(note(`by ${LINK}road's-2é</a> home`));
  });

  for (const sign of [" ", ".", ",", "["]) {
    it(`but ${JSON.stringify(sign)} goes outside, and so does all that follows it`, () => {
      const editor = erased();
      type(editor, `d${sign}s`);
      expect(editor.getDoc()).toBe(note(`by ${LINK}road</a>${sign}s home`));
    });
  }

  it("a keyboard that sends a letter and a space at once splits them at the link's end", () => {
    const editor = erased();
    const at = editor.view.state.selection.main.head;
    editor.view.dispatch({ changes: { from: at, insert: "d " }, selection: { anchor: at + 2 }, userEvent: "input.type" });
    type(editor, "x");
    expect(editor.getDoc()).toBe(note(`by ${LINK}road</a> x home`));
  });

  it("a word composed by a phone keyboard", () => {
    const editor = erased();
    compose(editor, "ds");
    expect(editor.getDoc()).toBe(joined);
  });

  it("when Delete took the link's last letter", () => {
    const editor = mount(ROAD);
    caretAfter(editor, `by ${LINK}roa`);
    press(editor, "Delete");
    type(editor, "ds");
    expect(editor.getDoc()).toBe(joined);
  });

  it("when a keyboard shortens the word as though typing", () => {
    const editor = mount(ROAD);
    const at = ROAD.indexOf("</a>");
    select(editor, at);
    editor.view.dispatch({ changes: { from: at - 1, to: at }, selection: { anchor: at - 1 }, userEvent: "input.type.compose" });
    type(editor, "ds");
    expect(editor.getDoc()).toBe(joined);
  });

  it("when the link's last letters are selected and typed over", () => {
    const editor = mount(ROAD);
    const at = ROAD.indexOf("</a>");
    select(editor, at - 2, at);
    type(editor, "ofs");
    expect(editor.getDoc()).toBe(note(`by ${LINK}roofs</a> home`));
  });

  it("not once the caret has moved, even back again", () => {
    const editor = erased();
    press(editor, "ArrowLeft");
    press(editor, "ArrowRight");
    type(editor, "ds");
    expect(editor.getDoc()).toBe(apart);
  });

  it("not after a press of the mouse, even where the caret stands", () => {
    const editor = erased();
    editor.view.contentDOM.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 2 }));
    type(editor, "ds");
    expect(editor.getDoc()).toBe(apart);
  });

  for (const [key, mods] of [["Escape", {}], ["s", { ctrlKey: true }], ["Shift", { shiftKey: true }]] as const) {
    it(`${key === "Shift" ? "still" : "not"} after ${JSON.stringify(key)}`, () => {
      const editor = erased();
      press(editor, key, mods);
      type(editor, "ds");
      expect(editor.getDoc()).toBe(key === "Shift" ? joined : apart);
    });
  }

  it("not for pasted words", () => {
    const editor = erased();
    paste(editor, { text: "ds" });
    expect(editor.getDoc()).toBe(apart);
  });

  it("not after the file changed elsewhere", () => {
    const editor = erased();
    editor.update(`${editor.getDoc()}\n<p>more</p>`);
    type(editor, "ds");
    expect(editor.getDoc()).toBe(`${apart}\n<p>more</p>`);
  });

  it("not when what was erased stood after the link", () => {
    const editor = mount(note(`by ${LINK}roa</a>x home`));
    caretAfter(editor, "</a>x");
    press(editor, "Backspace");
    type(editor, "ds");
    expect(editor.getDoc()).toBe(apart);
  });

  it("not when the erasing was in the middle of the link", () => {
    const editor = mount(note(`by ${LINK}rxoa</a> home`));
    caretAfter(editor, "rx");
    press(editor, "Backspace");
    select(editor, editor.getDoc().indexOf("</a>"));
    type(editor, "ds");
    expect(editor.getDoc()).toBe(apart);
  });
});
