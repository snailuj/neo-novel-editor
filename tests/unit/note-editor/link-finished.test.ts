// The caret in a finished link, or no draft at all, against every event of the plan's table.
// The keys in link-draft.ts are pressed for real, so what the browser itself would do with a
// key (move by a line, move the focus on) is held by the e2e tests instead.
import { describe, expect, it } from './kit.ts';
import { atCaret, IN_LINK, KEEPER, keys, MENDING, NAME, NONE, stateOf, table, writeAt, written } from './link-draft.ts';
import { paste, pressOn } from './mount.ts';

const link = (words: string, href = "Keeper.html") => `<a href="${href}">${words}</a>`;

describe("caret in a finished link x", () => {
  table([
    ["[: an ordinary character in the words", `See ${link("Ke^eper")}`, "[", `See ${link("Ke[^eper")}`, IN_LINK],
    ["[ in the words of a typed link: an ordinary character", "See [[Quay|the ^old one]]", "[", "See [[Quay|the [^old one]]", IN_LINK],
    ["[ with words of the link selected: opens it again", `See ${link("^Kee^per")}`, "[", "See [^Keeper^|Keeper", NAME],
    ["[ with all of its words selected: the same", `See ${link("^the one^")}`, "[", "See [^Keeper^|the one", NAME],
    ["[ in a link of one letter goes outside, and opens a draft", `See ${link("^K")}.`, "[", `See [^${link("K")}.`, NAME],
    ["a letter: goes in the words", `See ${link("Ke^per")}`, "e", `See ${link("Kee^per")}`, IN_LINK],
    ["a letter in the words of a typed link", "See [[Quay|the ^one]]", "x", "See [[Quay|the x^one]]", IN_LINK],
    ["space: goes in the words", `See ${link("Ke^eper")}`, " ", `See ${link("Ke ^eper")}`, IN_LINK],
    ["|: goes in the words", `See ${link("Ke^eper")}`, "|", `See ${link("Ke|^eper")}`, IN_LINK],
    ["]: goes in the words", `See ${link("Ke^eper")}`, "]", `See ${link("Ke]^eper")}`, IN_LINK],
    ["Right past the last letter: out of the link", `See ${link("Keep^er")}.`, "<Right><Right>", `See ${KEEPER}^.`, NONE],
    ["Left past the first letter: out of the link", `See ${link("K^eeper")}.`, "<Left>", `See ^${KEEPER}.`, NONE],
    ["Left into a link: in it", `See ${KEEPER}^.`, "<Left>", `See ${link("Keepe^r")}.`, IN_LINK],
    ["Shift+Enter: a new line in the words", `See ${link("Kee^per")}.`, "<Shift-Enter>", `See ${link("Kee<br>^per")}.`, IN_LINK],
    ["Backspace: deletes a letter", `See ${link("Kee^per")}`, "<Backspace>", `See ${link("Ke^per")}`, IN_LINK],
    ["Backspace over the last letter takes the link with it", `See ${link("K")}^.`, "<Backspace>", "See ^.", NONE],
    ["Ctrl+K: opens it again, the name selected", `See ${link("the ^one")}`, "<Mod-k>", "See [^Keeper^|the one", NAME],
    ["Ctrl+K on a link to no note: the same", "See [[Quay|the ^one]]", "<Mod-k>", "See [^Quay^|the one", NAME],
    ["Ctrl+K on a web link: its address is the name", `See ${link("ti^des", "https://example.org/tides?x=1&amp;y=2")}`, "<Mod-k>", "See [^https://example.org/tides?x=1&amp;y=2^|tides", NAME],
    ["Ctrl+K before a link of one letter: opens it again", `See ${link("^K")}.`, "<Mod-k>", "See [^Keeper^|K.", NAME],
    ["Ctrl+K after a link of one letter: the same", `See ${link("K^")}.`, "<Mod-k>", "See [^Keeper^|K.", NAME],
    ["Ctrl+Z: undoes", `See ${link("Ke^per")}`, "e<Mod-z>", `See ${link("Ke^per")}`, IN_LINK],
  ]);

  it("Enter: splits the paragraph, and both halves stay links", () => {
    const { editor } = writeAt(`See ${link("Kee^per")}.`);
    keys(editor, "<Enter>");
    expect(written(editor)).toBe(`See ${link("Kee")}</p>\n<p>^${link("per")}.`);
  });

  it("a link to a note that is gone opens again under the name in its address", () => {
    const { editor } = writeAt(`See ${link("the ^quay", "../shore/Old%20Quay.html#steps")}`);
    keys(editor, "<Mod-k>");
    expect(written(editor)).toBe("See [^Old Quay^|the quay");
    keys(editor, "<Enter>");
    expect(written(editor)).toBe(`See ${link("the quay", "../shore/Old%20Quay.html#steps")}^`);
  });
});

describe("mending a link's end x", () => {
  const mending = (event: string, pressed: string, after: string, state: Parameters<typeof table>[0][number][4]) =>
    [event, `See ${KEEPER}^.`, `<Backspace>${pressed}`, after, state] as const;
  table([
    [...mending("a letter: goes inside the link", "s", `See ${link("Keepes^")}.`, MENDING)],
    [...mending("Backspace: deletes another", "<Backspace>", `See ${link("Keep^")}.`, MENDING)],
    [...mending("space: goes after the link", " ", `See ${link("Keepe")} ^.`, NONE)],
    [...mending("[: opens a draft after the link", "[", `See ${link("Keepe")}[^.`, NAME)],
    [...mending("Ctrl+K: opens a draft after the link", "<Mod-k>", `See ${link("Keepe")}[^.`, NAME)],
    [...mending("Shift+Enter: acts from just after the link", "<Shift-Enter>", `See ${link("Keepe")}<br>^.`, NONE)],
    [...mending("an arrow: the caret steps outside, then moves", "<Right>", `See ${link("Keepe")}.^`, NONE)],
  ]);

  it("a press elsewhere in the page: the caret steps outside", () => {
    const { editor } = writeAt(`See ${KEEPER}^.`);
    keys(editor, "<Backspace>");
    pressOn(document.body);
    expect(stateOf(editor)).toBe(NONE);
    expect(written(editor)).toBe(`See ${link("Keepe")}^.`);
  });

  it("another window: nothing", () => {
    const { editor } = writeAt(`See ${KEEPER}^.`);
    keys(editor, "<Backspace>");
    window.dispatchEvent(new Event("blur"));
    expect(stateOf(editor)).toBe(MENDING);
  });
});

describe("no draft x", () => {
  table([
    ["|: an ordinary character", "See ^", "|", "See |^", NONE],
    ["Backspace straight after a link: deletes its last letter and starts mending", `See ${KEEPER}^.`, "<Backspace>", `See ${link("Keepe^")}.`, MENDING],
    ["Backspace over the space after a link leaves typing outside", `See ${KEEPER} ^`, "<Backspace>x", `See ${KEEPER}x^`, NONE],
    ["Ctrl+K: opens a draft", "See ^.", "<Mod-k>", "See [^.", NAME],
    ["Ctrl+K over selected words: keeps them", "See ^the one^.", "<Mod-k>", "See [^the one^|the one.", NAME],
    ["Ctrl+K at a link's edge: opens a draft outside it", `See ${KEEPER}^.`, "<Mod-k>", `See ${KEEPER}[^.`, NAME],
  ]);

  it("Tab and Esc are left to the app, and in a table to the table; so is Esc in a finished link", () => {
    for (const [before, key] of [["See ^.", "Tab"], ["See ^.", "Escape"], [`See ${link("Ke^eper")}.`, "Escape"]] as const) {
      const { editor } = writeAt(before);
      const free = atCaret(editor).view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      expect([key, free, written(editor)]).toEqual([key, true, before]);
    }
  });

  it("Ctrl+K in code, or over two paragraphs, says why nothing happened", () => {
    const code = writeAt("<code>a^b</code>");
    keys(code.editor, "<Mod-k>");
    expect([written(code.editor), ...code.town.told]).toEqual(["<code>a^b</code>", "A link cannot go inside code."]);
    const two = writeAt("one ^two</p>\n<p>three^ four");
    keys(two.editor, "<Mod-k>");
    expect([written(two.editor), ...two.town.told]).toEqual(["one ^two</p>\n<p>three^ four", "A link has to stay inside one paragraph. Select fewer words."]);
  });
});

describe("paste of an address", () => {
  const ADDRESS = "https://example.org/tides?x=1&y=2";
  const HREF = "https://example.org/tides?x=1&amp;y=2";
  const pasted: [string, string, string, string, string][] = [
    ["no draft: text", "See ^.", "", `See ${HREF}^.`, NONE],
    ["no draft, over selected words: a link at once", "See ^the times^.", "", `See ${link("the times", HREF)}^.`, NONE],
    ["choosing a note: goes in the name", "See ^.", "[", `See [${HREF}^.`, NAME],
    ["choosing a note, over a selected name: takes its place", "See ^this^.", "[", `See [${HREF}^|this.`, NAME],
    ["typing words: goes in the words", "See ^.", "[kee|at ", `See [Keeper|at ${HREF}^.`, "typing words"],
    ["caret in a finished link: goes in the words", `See ${link("Ke^eper")}.`, "", `See ${link(`Ke${HREF}^eper`)}.`, IN_LINK],
    ["caret in a finished link, over words of it: points the link there", `See <a class="x" href="Keeper.html">Ke^ep^er</a>.`, "", `See <a class="x" href="${HREF}">Keeper</a>^.`, NONE],
  ];
  for (const [name, before, pressed, after, state] of pasted) {
    it(name, () => {
      const { editor } = writeAt(before);
      keys(editor, pressed);
      paste(atCaret(editor), { text: ADDRESS });
      expect(written(editor)).toBe(after);
      expect(stateOf(editor)).toBe(state);
    });
  }
});

describe("paste of text", () => {
  const pasted: [string, string, string, Parameters<typeof paste>[1], string, string][] = [
    ["choosing a note: a whole [[link]] finds its note", "See ^.", "[", { text: "[[Keeper]]" }, "See [Keeper^.", NAME],
    ["choosing a note: its signs and line breaks are dropped", "See ^.", "[", { text: "Salt\n[the]|road\n" }, "See [Salt theroad^.", NAME],
    ["choosing a note: its formatting too", "See ^.", "[", { text: "Salt road", html: "<p><b>Salt</b></p><p>road</p>" }, "See [Salt road^.", NAME],
    ["typing words: on one line", "See ^.", "[kee|", { text: "the [old]\none" }, "See [Keeper|the [old] one^.", "typing words"],
    ["typing words: its formatting is dropped", "See ^.", "[kee|", { text: "the one", html: "<p><b>the</b></p><p>one</p>" }, "See [Keeper|the one^.", "typing words"],
  ];
  for (const [name, before, pressed, given, after, state] of pasted) {
    it(name, () => {
      const { editor } = writeAt(before);
      keys(editor, pressed);
      paste(atCaret(editor), given);
      expect(written(editor)).toBe(after);
      expect(stateOf(editor)).toBe(state);
    });
  }
});

describe("click on a link", () => {
  const click = (target: Element, init: MouseEventInit = {}) => target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, ...init }));
  const drawn = (editor: ReturnType<typeof writeAt>["editor"]) => editor.view.dom.querySelector("[data-href], [data-name]")!;

  for (const [where, before, after] of [
    ["before its first letter", `See ^${KEEPER}.`, `See ${link("K^eeper")}.`],
    ["after its last letter", `See ${KEEPER}^.`, `See ${link("Keepe^r")}.`],
    ["after the last letter of a typed link", "See [[Quay]]^.", "See [[Qua^y]]."],
    ["in the middle", `See ${link("Kee^per")}.`, `See ${link("Kee^per")}.`],
  ] as const) {
    it(`opens it, and the caret goes in it: ${where}`, () => {
      const { editor, town } = writeAt(before);
      click(drawn(editor));
      expect(town.opened).toHaveLength(1);
      expect(written(editor)).toBe(after);
      expect(stateOf(editor)).toBe(IN_LINK);
    });
  }

  it("again opens it again", () => {
    const { editor, town } = writeAt(`See ${KEEPER}^.`);
    click(drawn(editor));
    click(drawn(editor));
    expect(town.opened).toEqual(["Keeper.html", "Keeper.html"]);
    expect(written(editor)).toBe(`See ${link("Keepe^r")}.`);
  });

  it("with Ctrl opens it and leaves the caret", () => {
    const { editor, town } = writeAt(`See ${KEEPER}^.`);
    click(drawn(editor), { ctrlKey: true });
    expect(town.opened).toHaveLength(1);
    expect(written(editor)).toBe(`See ${KEEPER}^.`);
  });

  it("in a table's cell the caret is not in goes in that cell and that link", () => {
    const { editor, town } = writeAt(`^one</p>\n<table><tr><td>a</td><td>${link("the quay", "Tide%20Tables.html")} or ${KEEPER}</td></tr></table>\n<p>`);
    click(editor.view.dom.querySelectorAll(".hne-table [data-href]")[1]!);
    expect(town.opened).toEqual(["Keeper.html"]);
    expect(written(editor)).toContain(`or ${link("K^eeper")}</td>`);
    expect(stateOf(editor)).toBe(IN_LINK);
  });
});
