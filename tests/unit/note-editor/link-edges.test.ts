// What is typed at the edge of a link, and the one time it may join it.

import { afterEach, describe, expect, it } from './kit.ts';
import { composeThrough, host, mount, paste, press, select, type } from './mount.ts';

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

  // as a phone's cursor drag does, with no key and no press
  it("not once the caret is moved without a key, even back again", () => {
    const editor = erased();
    const at = editor.view.state.selection.main.head;
    select(editor, 1);
    select(editor, at);
    type(editor, "ds");
    expect(editor.getDoc()).toBe(apart);
  });

  it("not once a format is waiting for what is typed next", () => {
    const editor = erased();
    editor.run("bold");
    type(editor, "ds");
    expect(editor.getDoc()).toBe(note(`by ${LINK}roa</a><strong>ds</strong> home`));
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

  it("not when what a selection erased stood after the link, though it began inside", () => {
    const editor = mount(note(`by ${LINK}roa</a>x home`));
    select(editor, editor.getDoc().indexOf("</a>"), editor.getDoc().indexOf("</a>x") + "</a>x".length);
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

describe("text put over a selection that only touches a link goes outside it whole", () => {
  /** Selected with the keyboard, as a writer would, `count` characters back from after `before`. */
  const selectBack = (editor: ReturnType<typeof mount>, before: string, count: number) => {
    caretAfter(editor, before);
    for (let i = 0; i < count; i++) press(editor, "ArrowLeft", { shiftKey: true });
  };
  const kinds = [["an address", `${LINK}Harbour</a>`], ["a typed link", "[[Harbour]]"]] as const;
  for (const [kind, link] of kinds) {
    for (const [way, put] of [["typed", type], ["pasted", (e: ReturnType<typeof mount>, text: string) => paste(e, { text })]] as const) {
      it(`${way} from the right edge of ${kind}`, () => {
        const editor = mount(note(`By ${link} now`));
        selectBack(editor, `${link} `, 1);
        put(editor, ", and");
        expect(editor.getDoc()).toBe(note(`By ${link}, andnow`));
      });

      it(`${way} up to the left edge of ${kind}`, () => {
        const editor = mount(note(`By ${link} now`));
        select(editor, "<p>By".length, editor.getDoc().indexOf("Harbour"));
        put(editor, ", at ");
        expect(editor.getDoc()).toBe(note(`By, at ${link} now`));
      });
    }
  }

  it("and typed over a link's last letters, a sign that no word holds goes outside too", () => {
    const editor = mount(note("By [[Harbour]] now"));
    selectBack(editor, "[[Harbour", 3);
    type(editor, ", and");
    expect(editor.getDoc()).toBe(note("By [[Harb]], and now"));
  });
});

describe("all of a link's words typed over are replaced inside it, by all that is typed", () => {
  /** With the key pressed before each letter, as a browser reports it. */
  const keys = (editor: ReturnType<typeof mount>, text: string) => {
    for (const key of text) {
      press(editor, key);
      type(editor, key);
    }
  };
  for (const [kind, open, close] of [["an address", LINK, "</a>"], ["a typed link", "[[", "]]"], ["a typed link's words", "[[Quay|", "]]"]] as const) {
    const all = (selectWords: (editor: ReturnType<typeof mount>, from: number) => void) => {
      const editor = mount(note(`by ${open}the wall${close} now`));
      selectWords(editor, `<p>by ${open}`.length);
      return editor;
    };
    const inner = (editor: ReturnType<typeof mount>, from: number) => select(editor, from, from + "the wall".length);

    it(`for ${kind}, spaces and stops included`, () => {
      const editor = all(inner);
      keys(editor, "an old, wet pier.");
      expect(editor.getDoc()).toBe(note(`by ${open}an old, wet pier.${close} now`));
    });

    it(`for ${kind}, selected from outside its edges`, () => {
      const editor = all((e, from) => {
        select(e, from - open.length, from + "the wall".length + close.length);
      });
      keys(editor, "a pier");
      expect(editor.getDoc()).toBe(note(`by ${open}a pier${close} now`));
    });

    it(`for ${kind}, a slip taken back included`, () => {
      const editor = all(inner);
      keys(editor, "a w");
      press(editor, "Backspace");
      keys(editor, "p r");
      expect(editor.getDoc()).toBe(note(`by ${open}a p r${close} now`));
    });

    it(`for ${kind}, but not once the caret has moved`, () => {
      const editor = all(inner);
      keys(editor, "a pie");
      press(editor, "ArrowLeft");
      press(editor, "ArrowRight");
      keys(editor, "r");
      expect(editor.getDoc()).toBe(note(`by ${open}a pie${close}r now`));
    });
  }

  it("and a word more than the link's is not all of its words", () => {
    const editor = mount(note("by [[Quay]] now"));
    select(editor, "<p>by".length, "<p>by [[Quay".length);
    keys(editor, ", a");
    expect(editor.getDoc()).toBe(note("by, a now"));
  });
});

describe("composed text is never split, and lands whole on the side it started on", () => {
  // a dead key, pinyin, a quote made round, a word kept with the space after it
  const INTERIM = [["\u00b4", "\u00e9"], ["n", "ni", "ni h", "ni ha", "\u4f60\u597d"], ['"', '"a', "\u201ca"], ["d", "d "]];
  const kinds = [["an address", LINK, "</a>"], ["a typed link", "[[", "]]"], ["a typed link's words", "[[Quay|", "]]"]] as const;
  for (const [kind, open, close] of kinds) {
    for (const texts of INTERIM) {
      const text = texts.at(-1)!;
      const at = async (words: string, ready?: (editor: ReturnType<typeof mount>) => void) => {
        const editor = mount(note(`by ${open}road${close} home`));
        select(editor, `<p>by ${open}${words}`.length);
        ready?.(editor);
        await composeThrough(editor, texts);
        return editor.getDoc();
      };
      it(`${JSON.stringify(text)} at ${kind}`, async () => {
        expect(await at("road")).toBe(note(`by ${open}road${close}${text} home`));
        expect(await at("")).toBe(note(`by ${text}${open}road${close} home`));
        expect(await at("ro")).toBe(note(`by ${open}ro${text}ad${close} home`));
        expect(await at("road", (e) => press(e, "Backspace"))).toBe(note(`by ${open}roa${text}${close} home`));
        expect(await at("roa", (e) => press(e, "Delete"))).toBe(note(`by ${open}roa${text}${close} home`));
      });
    }
  }

  it("and what is typed next follows the rule for typing", async () => {
    const editor = mount(ROAD);
    caretAfter(editor, `by ${LINK}road`);
    press(editor, "Backspace");
    await composeThrough(editor, ["\u00b4", "\u00e9"]);
    for (const key of "s x") {
      press(editor, key);
      type(editor, key);
    }
    expect(editor.getDoc()).toBe(note(`by ${LINK}roa\u00e9s</a> x home`));
  });

  it("and a second composition after the caret has moved goes outside", async () => {
    const editor = mount(ROAD);
    caretAfter(editor, `by ${LINK}road`);
    press(editor, "Backspace");
    await composeThrough(editor, ["\u00b4", "\u00e9"]);
    // CodeMirror takes jsdom for Safari, where it passes over a key this soon after
    await new Promise((resolve) => { setTimeout(resolve, 150); });
    press(editor, "ArrowLeft");
    press(editor, "ArrowRight");
    await composeThrough(editor, ["n", "ni", "\u4f60"]);
    expect(editor.getDoc()).toBe(note(`by ${LINK}roa\u00e9</a>\u4f60 home`));
  });
});

describe("the cursor rests just outside a link, never on an inner edge of it", () => {
  const places = [
    ["from the right edge", `by ${LINK}road`, `by ${LINK}road</a>`],
    ["from the left edge", `by ${LINK}`, "by "],
    ["but stays within the link's words", `by ${LINK}ro`, `by ${LINK}ro`],
  ] as const;
  for (const [name, put, rests] of places) {
    it(name, () => {
      const editor = mount(ROAD);
      caretAfter(editor, put);
      expect(editor.view.state.selection.main.head).toBe(note(rests).indexOf(rests) + rests.length);
    });
  }

  it("and on the inner edge of bold as before", () => {
    const editor = mount(note("by <strong>road</strong>"));
    caretAfter(editor, "<strong>road");
    expect(editor.view.state.selection.main.head).toBe("<p>by <strong>road".length);
  });

  it("stepping out when a mending ends", () => {
    const editor = mount(ROAD);
    caretAfter(editor, `by ${LINK}road`);
    press(editor, "Backspace");
    expect(editor.view.state.selection.main.head).toBe(note(`by ${LINK}roa`).indexOf("</p>"));
    press(editor, "Escape");
    expect(editor.view.state.selection.main.head).toBe(note(`by ${LINK}roa</a>`).indexOf("</p>"));
  });
});

describe("the link just before the cursor is still the one that opens", () => {
  const after = (put: string) => {
    const followed: string[] = [];
    const editor = mount(ROAD, { host: { ...host, openLink: (href) => followed.push(href) } });
    caretAfter(editor, put);
    return { editor, followed };
  };

  it("and that shows on the toolbar, but a new link goes after it", () => {
    const { editor, followed } = after(`by ${LINK}road`);
    expect(editor.active().has("link")).toBe(true);
    press(editor, "Enter", { ctrlKey: true });
    expect(followed).toEqual(["k.html"]);
    press(editor, "k", { ctrlKey: true });
    expect(editor.getDoc()).toBe(note(`by ${LINK}road</a>[ home`));
  });

  it("but not once a space further on", () => {
    const { editor, followed } = after(`by ${LINK}road</a> `);
    expect(editor.active().has("link")).toBe(false);
    press(editor, "Enter", { ctrlKey: true });
    expect(followed).toEqual([]);
    press(editor, "k", { ctrlKey: true });
    expect(editor.getDoc()).toContain(`${LINK}road</a>`);
  });

  it("nor for words selected after it", () => {
    const { editor } = after(`by ${LINK}road</a>`);
    const at = editor.view.state.selection.main.head;
    select(editor, at, at + " home".length);
    expect(editor.active().has("link")).toBe(false);
    press(editor, "k", { ctrlKey: true });
    expect(editor.getDoc()).toContain(`${LINK}road</a>`);
  });
});

describe("typing over a selection that ends a link and reaches into the next list", () => {
  for (const words of ["Quay", `${LINK}Quay</a>`, "[[Sea|Quay]]"]) {
    it(`leaves the list after it a list of its own: ${words}`, () => {
      const lists = (item: string) => `<ul>\n<li>${item}</li>\n</ul>\n<ul>\n<li>b</li>\n</ul>\n<ul>\n<li>c</li>\n</ul>`;
      const editor = mount(lists(words));
      select(editor, editor.getDoc().indexOf("ay"), editor.getDoc().indexOf("b</li>") + 1);
      type(editor, "x");
      expect(editor.getDoc()).toBe(lists(words.replace("ay", "x")).replace("<ul>\n<li>b</li>\n</ul>\n", ""));
    });
  }
});
