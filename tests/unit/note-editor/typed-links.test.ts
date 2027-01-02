// A link typed as [[Name]] or [[Name|words]]: drawn as a link, edited as one.

import { afterEach, describe, expect, it } from './kit.ts';
import { linksIn } from '../../../src/hoard/wiki/links.ts';
import { copy, host, mount, paste, press, select, type } from './mount.ts';

afterEach(() => {
  document.body.textContent = "";
});

const note = (body: string): string => `<p>${body}</p>`;
type Editor = ReturnType<typeof mount>;

const shown = (editor: Editor): string[] => [...editor.view.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent!);
const links = (editor: Editor) => [...editor.view.contentDOM.querySelectorAll<HTMLElement>(".hne-link")];
const drawn = (editor: Editor) => links(editor).map((a) => [a.textContent, a.classList.contains("hne-link-missing")]);

/** The caret put just after the first `before` in the note. */
function caretAfter(editor: Editor, before: string): void {
  select(editor, editor.getDoc().indexOf(before) + before.length);
}

describe("a typed link draws as a link, showing only its words and changing no byte", () => {
  const cases = [
    ["a bare name", "by [[Keeper]] now", "by Keeper now", [["Keeper", false]]],
    ["a name with words", "by [[Keeper|the old man]] now", "by the old man now", [["the old man", false]]],
    ["a name nobody has", "by [[Nobody]] now", "by Nobody now", [["Nobody", true]]],
    ["a name with a reference in it", "[[Salt &amp; Road]]", "Salt & Road", [["Salt & Road", false]]],
    ["a name with a heading", "[[Keeper#Early]]", "Keeper#Early", [["Keeper#Early", false]]],
    ["two in one line", "[[Keeper]] and [[Nobody|him]]", "Keeper and him", [["Keeper", false], ["him", true]]],
    ["one inside bold", "<strong>by [[Keeper]]</strong>", "by Keeper", [["Keeper", false]]],
    ["bold inside its words", "[[Keeper|the <strong>old</strong> man]]", "the old man", [["the old man", false]]],
    ["one after a stray opening", "a [[ stray and [[Keeper]]", "a [[ stray and Keeper", [["Keeper", false]]],
  ] as const;
  for (const [name, body, text, linked] of cases) {
    it(name, () => {
      const editor = mount(note(body));
      expect(shown(editor)).toEqual([text]);
      expect(drawn(editor)).toEqual(linked.map((l) => [...l]));
      expect(editor.getDoc()).toBe(note(body));
    });
  }

  const asTyped = [
    ["in code", note("<code>[[Keeper]]</code>"), "[[Keeper]]"],
    ["between backticks", note("`[[Keeper]]`"), "`[[Keeper]]`"],
    ["in preformatted text", "<pre>[[Keeper]]</pre>", "[[Keeper]]"],
    ["an embed", note("![[Keeper]]"), "![[Keeper]]"],
    ["with no words to show", note("[[Keeper|]]"), "[[Keeper|]]"],
    ["not closed", note("[[Keeper] ]"), "[[Keeper] ]"],
    ["crossing a tag", note("[[Kee<em>per]]</em>"), "[[Keeper]]"],
    ["with formatting in its bare name", note("[[Kee<em>pe</em>r]]"), "[[Keeper]]"],
    ["with formatting in the heading after its bare name", note("[[Keeper#<em>end</em>]]"), "[[Keeper#end]]"],
    ["with a comment in the name before its words", note("[[Kee<!--c-->per|there]]"), "[[Keeper|there]]"],
    ["crossing a tag in its words", note("[[Keeper|the <em>wall]]</em>"), "[[Keeper|the wall]]"],
  ] as const;
  for (const [name, source, text] of asTyped) {
    it(`but not ${name}`, () => {
      const editor = mount(source);
      expect(shown(editor)).toEqual([text]);
      expect(drawn(editor)).toEqual([]);
    });
  }

  it("and not inside another link", () => {
    const editor = mount(note('<a href="keeper.html">[[Nobody]]</a>'));
    expect(shown(editor)).toEqual(["[[Nobody]]"]);
    expect(drawn(editor)).toEqual([["[[Nobody]]", false]]);
  });

  it("appears as it is finished by typing", () => {
    const editor = mount(note("by "));
    caretAfter(editor, "by ");
    type(editor, "[[Nobody]");
    expect(drawn(editor)).toEqual([]);
    type(editor, "] now");
    expect(drawn(editor)).toEqual([["Nobody", true]]);
    expect(editor.getDoc()).toBe(note("by [[Nobody]] now"));
  });
});

describe("a name written with character references is the name the reading view reads", () => {
  /** The names the reading view finds in the words a browser shows for the note. */
  const read = (body: string): string[] => {
    const page = document.createElement("p");
    page.innerHTML = body;
    return linksIn([page.textContent!]).map((link) => link.target);
  };
  const named = (editor: Editor) => links(editor).map((a) => a.dataset["name"]);

  const cases = [
    ["a decimal one", "by [[Ke&#101;per]] now", ["Keeper"]],
    ["one beyond the basic plane", "by [[Keep&#x1F6A2;er]] now", ["Keep\u{1F6A2}er"]],
    ["one at either end, and a heading after", "[[&#128674;Quay&#X1f6a2;#Early]]", ["\u{1F6A2}Quay\u{1F6A2}"]],
    ["one that stands for two characters", "[[Quay&NotEqualTilde;]]", ["Quay\u2242\u0338"]],
    ["one that starts a heading", "[[Keeper&#35;Early]]", ["Keeper"]],
    ["one that is the bar", "[[Keeper&#124;the man]] now", ["Keeper"]],
    ["one that is an opening bracket", "[[Kee&#91;per]]", ["Kee[per"]],
    ["one that is a closing bracket", "[[Kee&#93;per]]", []],
    ["one among its words", "[[Keeper|the &#x1F6A2; man]]", ["Keeper"]],
    ["one that is no reference", "[[Salt &nosuch; Road]]", ["Salt &nosuch; Road"]],
  ] as const;
  for (const [name, body, names] of cases) {
    it(name, () => {
      expect(read(body)).toEqual([...names]);
      const editor = mount(note(body));
      expect(named(editor)).toEqual([...names]);
      expect(shown(editor)[0]).not.toContain("&#");
      expect(editor.getDoc()).toBe(note(body));
    });
  }

  it("and one is never cut in two to make a link's own bracket", () => {
    for (const body of ["[&#91;Keeper]]", "[[Keeper]&#93;"]) expect(named(mount(note(body)))).toEqual([]);
  });

  it("showing none of the bar in its words", () => {
    expect(drawn(mount(note("[[Keeper&#124;the man]] now")))).toEqual([["the man", false]]);
  });
});

describe("typing that makes or splits a link goes on where the caret is", () => {
  const cases = [
    ["a bar in place of a name's space", "By [[Harbour^Master]] now", "|the old ", "By [[Harbour|the old ^Master]] now"],
    ["a bar in a name", "by [[Old^Keeper]] now", "|the man", "by [[Old|the man^Keeper]] now"],
    ["an opening before a name", "by ^Keeper]] now", "[[Old ", "by [[Old ^Keeper]] now"],
    ["a second bar in a name", "by [[Keep^er]] now", "||x", "by [[Keep||x^er]] now"],
    ["the first of a link's words", "by [[Kee|^]] now", "mn", "by [[Kee|mn^]] now"],
    ["a bracket before a link", "by ^[[Keeper]] now", "[x", "by [x^[[Keeper]] now"],
  ] as const;
  for (const [name, before, text, after] of cases) {
    it(name, () => {
      const editor = mount(note(before.replace("^", "")));
      select(editor, "<p>".length + before.indexOf("^"));
      for (const key of text) {
        press(editor, key);
        type(editor, key);
      }
      const { head } = editor.view.state.selection.main;
      expect(`${editor.getDoc().slice(0, head)}^${editor.getDoc().slice(head)}`).toBe(note(after));
    });
  }

  it("and so does typing after a Backspace that makes one", () => {
    const editor = mount(note("by [x[Keeper]] now"));
    caretAfter(editor, "[x");
    press(editor, "Backspace");
    type(editor, "y");
    expect(editor.getDoc()).toBe(note("by [y[Keeper]] now"));
  });

  it("and a paste that makes one", () => {
    const editor = mount(note("by Keeper]] now"));
    caretAfter(editor, "by ");
    paste(editor, { text: "[[Old " });
    type(editor, "Man ");
    expect(editor.getDoc()).toBe(note("by [[Old Man Keeper]] now"));
  });

  it("and a Backspace takes back the sign just typed", () => {
    for (const [body, sign] of [["by [[Harbour^Master]] now", "|"], ["by ^[[Keeper]] now", "["], ["by [[Kee|m^]] now", "]"]]) {
      const editor = mount(note(body!.replace("^", "")));
      const at = "<p>".length + body!.indexOf("^");
      select(editor, at);
      type(editor, sign!);
      press(editor, "Backspace");
      expect(editor.getDoc()).toBe(note(body!.replace("^", "")));
    }
  });

  it("until the caret moves", () => {
    const editor = mount(note("by [[HarbourMaster]] now"));
    caretAfter(editor, "[[Harbour");
    type(editor, "|");
    press(editor, "ArrowRight");
    press(editor, "ArrowLeft");
    type(editor, "x");
    expect(editor.getDoc()).toBe(note("by x[[Harbour|Master]] now"));
  });
});

describe("opening a typed link", () => {
  const followed = (body: string) => {
    const names: string[] = [];
    const hrefs: string[] = [];
    const editor = mount(note(body), { host: { ...host, openName: (name) => names.push(name), openLink: (href) => hrefs.push(href) } });
    return { editor, names, hrefs };
  };

  it("by a press asks for its name, not for its words", () => {
    const { editor, names, hrefs } = followed("by [[Nobody|him]] now");
    links(editor)[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(names).toEqual(["Nobody"]);
    expect(hrefs).toEqual([]);
  });

  it("by Ctrl+Enter with the cursor in it or just after it", () => {
    for (const before of ["by [[Keep", "by [[Keeper]]"]) {
      const { editor, names } = followed("by [[Keeper]] now");
      caretAfter(editor, before);
      press(editor, "Enter", { ctrlKey: true });
      expect(names).toEqual(["Keeper"]);
    }
  });

  it("but not from an anchor that only has a name, in it or just after it", () => {
    for (const before of ["be", "</a>"]) {
      const { editor, names, hrefs } = followed('<a name="Keeper">berth</a> now');
      caretAfter(editor, before);
      press(editor, "Enter", { ctrlKey: true });
      expect([names, hrefs]).toEqual([[], []]);
    }
  });

  it("but not from the words beside it", () => {
    const { editor, names } = followed("by [[Keeper]] now");
    caretAfter(editor, "now");
    press(editor, "Enter", { ctrlKey: true });
    editor.view.contentDOM.querySelector(".cm-line")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(names).toEqual([]);
  });
});

describe("the cursor goes into a typed link's words, and its brackets stay whole", () => {
  const cursor = (editor: Editor) => {
    const { head } = editor.view.state.selection.main;
    return `${editor.getDoc().slice(0, head)}|${editor.getDoc().slice(head)}`;
  };

  it("by arrows that step over the brackets", () => {
    const editor = mount(note("a [[no|bc]] d"));
    caretAfter(editor, "a ");
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      press(editor, "ArrowRight");
      seen.push(cursor(editor));
    }
    expect(seen).toEqual([note("a [[no|b|c]] d"), note("a [[no|bc]]| d"), note("a [[no|bc]] |d")]);
  });

  const edits = [
    ["typing within a name changes the name", "[[Keper]]", "[[Kep", "Z", "[[KepZer]]"],
    ["typing within the words leaves the name", "[[Keeper|mn]]", "|m", "a", "[[Keeper|man]]"],
    ["typing after it stays outside", "[[Keeper]] x", "[[Keeper]]", "s", "[[Keeper]]s x"],
    ["typing at its last letter stays outside", "[[Keeper|man]] x", "man", "s", "[[Keeper|man]]s x"],
    ["typing before it stays outside", "x [[Keeper]]", "[[", "s", "x s[[Keeper]]"],
  ] as const;
  for (const [name, body, before, text, after] of edits) {
    it(name, () => {
      const editor = mount(note(body));
      caretAfter(editor, before);
      type(editor, text);
      expect(editor.getDoc()).toBe(note(after));
      expect(drawn(editor).length).toBe(1);
    });
  }

  it("letters typed after a Backspace at its end go back into it", () => {
    const editor = mount(note("[[Keepet]] x"));
    caretAfter(editor, "[[Keepet]]");
    press(editor, "Backspace");
    type(editor, "r");
    expect(editor.getDoc()).toBe(note("[[Keeper]] x"));
    expect(drawn(editor)).toEqual([["Keeper", false]]);
  });

  it("goes with its last letter", () => {
    const editor = mount(note("a [[K]] b"));
    caretAfter(editor, "[[K");
    press(editor, "Backspace");
    expect(editor.getDoc()).toBe(note("a  b"));
  });

  it("is not cut in two by Enter in its name", () => {
    const editor = mount(note("a [[Keeper]] b"));
    caretAfter(editor, "[[Kee");
    press(editor, "Enter");
    expect(editor.getDoc()).toBe("<p>a [[Keeper]]</p>\n<p> b</p>");
  });

  it("but Enter in its words makes two links to the one name", () => {
    const editor = mount(note("[[Keeper|oldman]]"));
    caretAfter(editor, "|old");
    press(editor, "Enter");
    expect(editor.getDoc()).toBe("<p>[[Keeper|old]]</p>\n<p>[[Keeper|man]]</p>");
  });

  it("stays apart from the next when the text between them is deleted across lines", () => {
    const editor = mount("<p>a [[Keeper]]</p>\n<p>[[Nobody]] b</p>");
    select(editor, editor.getDoc().indexOf("per]]"), editor.getDoc().indexOf("body"));
    press(editor, "Backspace");
    expect(editor.getDoc()).toBe("<p>a [[Kee]][[body]] b</p>");
  });

  it("takes no waiting format inside its bare name, which would break it", () => {
    const editor = mount(note("a [[Salt - Road]] b"));
    caretAfter(editor, "[[Salt ");
    press(editor, "b", { ctrlKey: true });
    type(editor, "x");
    expect(editor.getDoc()).toBe(note("a [[Salt x- Road]] b"));
  });

  it("is made bold whole, when part of its name is selected", () => {
    const editor = mount(note("a [[Keeper]] b"));
    const at = editor.getDoc().indexOf("epe");
    select(editor, at, at + 3);
    press(editor, "b", { ctrlKey: true });
    expect(editor.getDoc()).toBe(note("a <strong>[[Keeper]]</strong> b"));
  });

  it("is opened again by the link command, and so are its brackets", () => {
    const editor = mount(note("a [[Keeper|him]] b"));
    caretAfter(editor, "|h");
    expect(editor.active().has("link")).toBe(true);
    press(editor, "k", { ctrlKey: true });
    expect(editor.getDoc()).toBe(note("a [Keeper|him b"));
    press(editor, "Escape");
    expect(editor.getDoc()).toBe(note("a [[Keeper|him]] b"));
  });

  it("copies as a link when all its words are taken, and as letters when some are", () => {
    const editor = mount(note("a [[Keeper]] b"));
    const at = editor.getDoc().indexOf("Keeper");
    select(editor, at, at + "Keeper".length);
    expect(copy(editor)["text/plain"]).toBe("[[Keeper]]");
    select(editor, at + 1, at + 4);
    expect(copy(editor)["text/html"]).toBe("eep");
    select(editor, at + 3, at + "Keeper]] b".length);
    expect(copy(editor)["text/plain"]).toBe("per b");
  });
});
