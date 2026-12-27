// What hangs under a link: the list of notes, the line that says where words being typed lead,
// and the finished link's buttons. Where they stand on the screen is held by the e2e tests.
import { afterEach, describe, expect, it } from './kit.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { atCaret, GUILD, IN_LINK, KEEPER, keys, MENDING, NAME, PLACES, stateOf, writeAt, written } from './link-draft.ts';
import { select } from './mount.ts';

afterEach(() => { document.body.replaceChildren(); });

const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
const words = (el: Element): string => el.textContent!.replace(/\s+/g, " ").trim();
const rows = (): string[] => all("[role=option]").map((li) => [...li.children].map(words).join(" - "));
const box = (editor: HtmlEditor): HTMLElement => atCaret(editor).view.contentDOM;
/** What a screen reader says the keys would choose. */
const active = (editor: HtmlEditor): string | null => {
  const id = box(editor).getAttribute("aria-activedescendant");
  return id && words(document.getElementById(id)!);
};
const click = (el: Element, detail = 1): void => {
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail });
  el.dispatchEvent(down);
  if (!down.defaultPrevented) throw new Error("the press takes the focus from the text");
  for (const type of ["mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail }));
};
const button = (name: string): HTMLButtonElement => all(".hne-link-strip button").find((b) => b.textContent!.startsWith(name)) as HTMLButtonElement;

describe("the list of notes", () => {
  for (const place of PLACES) {
    it(`opens with [, once, and the text box says which row is highlighted, ${place[0]}`, () => {
      const { editor, town } = writeAt("See ^.", place);
      atCaret(editor).view.focus();
      expect(box(editor).getAttribute("aria-activedescendant")).toBe(null);
      keys(editor, "[");
      expect(all("[role=listbox]").map((ul) => ul.getAttribute("aria-label"))).toEqual(["Notes to link to"]);
      expect(rows()).toEqual(["Harbour Master - wiki", "Keeper - wiki", "Lantern Guild (Tidewake) - wiki", "Tide Tables - wiki"]);
      expect(all("[aria-selected=true]").map(words)).toEqual(["Harbour Masterwiki"]);
      expect(document.getElementById(box(editor).getAttribute("aria-controls")!)).toBe(all("[role=listbox]")[0]);
      expect([box(editor).getAttribute("aria-autocomplete"), box(editor).getAttribute("aria-haspopup")]).toEqual(["list", "listbox"]);
      expect(active(editor)).toBe("Harbour Masterwiki");
      keys(editor, "<Down>");
      expect(active(editor)).toBe("Keeperwiki");
      expect(document.activeElement).toBe(box(editor));
      expect(town.asked).toBe(1);
      keys(editor, "<Enter>");
      expect(all(".hne-hanging")).toEqual([]);
      expect(box(editor).getAttribute("aria-activedescendant")).toBe(null);
    });

    it(`a click on a row finishes with it, ${place[0]}`, () => {
      const { editor } = writeAt("See ^.", place);
      atCaret(editor).view.focus();
      keys(editor, "[");
      click(all("[role=option]")[1]!.firstElementChild!);
      expect(written(editor, place)).toBe(`See ${KEEPER}^.`);
      expect(document.activeElement).toBe(box(editor));
    });
  }

  it("says what each row is, and marks the letters that match", () => {
    const { editor } = writeAt("See ^.");
    keys(editor, "[tol");
    expect(rows()).toEqual(["Harbour Master - Also called Old Tollen, wiki", 'Link to "tol" - No note yet']);
    expect(all(".hne-row-hit").map(words)).toEqual(["Tol"]);
    keys(editor, "<Escape>");
    keys(editor, " [https://example.org/tides");
    expect(rows()).toEqual(["Web page example.org/tides - Opens in the browser", 'Link to "https://example.org/tides" - No note yet']);
  });

  it("asks what to do with a finished link whose name was emptied", () => {
    const { editor } = writeAt(`See ${KEEPER.replace(">Kee", ">Kee^")}.`);
    keys(editor, "<Mod-k><Backspace>");
    expect(rows()[0]).toBe("Remove this link - The words stay");
  });

  it("the second click of a double one goes to nothing that has come under the pointer", () => {
    const { editor } = writeAt("See ^.");
    keys(editor, "[");
    click(all("[role=option]")[1]!, 2);
    expect(stateOf(editor)).toBe(NAME);
  });

  it("follows the notes there are, and says which row is highlighted once there is one", () => {
    const { editor, town } = writeAt("See ^.");
    const was = town.notes.splice(0);
    keys(editor, "[");
    expect([rows(), active(editor)]).toEqual([[], null]);
    town.notes.push(...was);
    editor.notesChanged();
    expect(active(editor)).toBe("Harbour Masterwiki");
    keys(editor, "t<Down>");
    town.notes.push({ title: "Tar" });
    editor.notesChanged();
    expect(rows()).toContain("Tar - wiki");
    expect(active(editor)).toBe("Harbour Masterwiki");
  });
});

describe("the line under words being typed", () => {
  const line = () => all(".hne-words-strip").map(words);
  it("says where they lead, and what shows while there are none", () => {
    const { editor, town } = writeAt("See ^.");
    keys(editor, "[lantern|");
    expect(line()).toEqual(['Leads to Lantern Guild (Tidewake), shown as "Lantern Guild"Enter to finish']);
    keys(editor, "them");
    expect(line()).toEqual(["Leads to Lantern Guild (Tidewake)Enter to finish"]);
    expect(all("[role=listbox]")).toEqual([]);
    town.notes.splice(2, 1);
    editor.notesChanged();
    expect(line()).toEqual(["Leads to Lantern Guild (Tidewake), no note yetEnter to finish"]);
    keys(editor, "<Mod-k>");
    expect(line()).toEqual([]);
    expect(all("[role=listbox]").length).toBe(1);
  });

  it("is said as the caret goes to them", () => {
    const { editor } = writeAt("See ^.");
    keys(editor, "[kee|");
    expect(words(editor.view.dom.querySelector(".cm-announced")!)).toBe("Leads to Keeper");
  });
});

describe("the strip under a finished link", () => {
  const strip = () => all(".hne-link-strip").map((el) => words(el.firstElementChild!));

  for (const place of PLACES) {
    it(`shows once while the caret is in it, with its buttons, ${place[0]}`, () => {
      const { editor, town } = writeAt(`See ${KEEPER}^.`, place);
      expect(strip()).toEqual([]);
      atCaret(editor).view.focus();
      keys(editor, "<Left>");
      expect(strip()).toEqual(["Leads to Keeper, wiki"]);
      expect(all(".hne-link-strip")[0]!.getAttribute("role")).toBe("group");
      expect(all(".hne-link-strip")[0]!.getAttribute("aria-label")).toBe("This link");
      keys(editor, "<Tab>");
      expect(document.activeElement).toBe(button("Open"));
      click(button("Open"));
      expect(town.opened).toEqual(["Keeper.html"]);
      click(button("Edit"));
      expect(written(editor, place)).toBe("See [^Keeper^|Keeper.");
      expect(document.activeElement).toBe(box(editor));
      keys(editor, "<Escape>");
      click(button("Remove link"));
      expect(written(editor, place)).toBe("See Keepe^r.");
      expect(document.activeElement).toBe(box(editor));
      expect(strip()).toEqual([]);
      keys(editor, "<Mod-z>");
      expect(written(editor, place)).toBe(`See ${KEEPER.replace(">Keepe", ">Keepe^")}.`);
    });

    it(`Esc on a button gives the caret back, ${place[0]}`, () => {
      const { editor } = writeAt(`See ${KEEPER.replace(">Kee", ">Kee^")}.`, place);
      atCaret(editor).view.focus();
      keys(editor, "<Tab>");
      expect(document.activeElement).toBe(button("Open"));
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(box(editor));
      expect(stateOf(editor)).toBe(IN_LINK);
    });
  }

  it("says where each kind of link leads", () => {
    for (const [link, says] of [
      [GUILD.replace(">Lan", ">Lan^"), "Leads to Lantern Guild (Tidewake), wiki"],
      ["[[Quay|the^m]]", "Leads to Quay, no note yet"],
      ["[[old to^llen]]", "Leads to Harbour Master, wiki"],
      ['<a href="Gone.html">th^em</a>', "Leads to Gone, no note yet"],
      ['<a href="https://www.example.org/tides?x=1">th^em</a>', "Leads to example.org/tides, a web page"],
      ['<a href="mailto:keeper@example.org">th^em</a>', "Leads to keeper@example.org"],
    ] as const) {
      const { editor } = writeAt(`See ${link}.`);
      expect(strip(), link).toEqual([says]);
      editor.destroy();
    }
  });

  it("says the new truth when the notes change", () => {
    const { editor, town } = writeAt(`See ${KEEPER.replace(">Kee", ">Kee^")}.`);
    town.notes.splice(1, 1);
    editor.notesChanged();
    expect(strip()).toEqual(["Leads to Keeper, no note yet"]);
  });

  it("only opens the link in a note that cannot be changed", () => {
    const { editor } = writeAt(`See ${KEEPER}.`, undefined, { readOnly: true });
    select(editor, "<p>See ".length + KEEPER.indexOf("eeper</a>"));
    expect(all(".hne-link-strip button:not([hidden])").map((b) => b.textContent)).toEqual(["OpenCtrl+Enter"]);
  });

  it("is not there at a link's edge, while its end is mended, or over its source", () => {
    const { editor } = writeAt(`See ${KEEPER}^.`);
    expect(strip()).toEqual([]);
    keys(editor, "<Backspace>");
    expect(strip()).toEqual([]);
    keys(editor, "<Left><Left>");
    expect(strip()).toEqual(["Leads to Keeper, wiki"]);
    editor.setMode("source");
    expect(strip()).toEqual([]);
  });

  it("is there at both edges of a link of one letter, but not while its end is mended", () => {
    const { editor } = writeAt('See <a href="Keeper.html">Ke</a>^.');
    keys(editor, "<Backspace>");
    expect([written(editor), stateOf(editor)]).toEqual(['See <a href="Keeper.html">K^</a>.', MENDING]);
    expect(strip()).toEqual([]);
    keys(editor, "<Left>");
    expect(strip()).toEqual(["Leads to Keeper, wiki"]);
    keys(editor, "<Right>");
    expect(strip()).toEqual(["Leads to Keeper, wiki"]);
  });
});

describe("the draft in the text", () => {
  it("is tinted as one piece, and its signs are quieter", () => {
    const { editor } = writeAt("See ^the <em>old</em> one^.");
    keys(editor, "[");
    expect(all(".hne-draft").map((el) => el.textContent!.replace(/\u200b/g, ""))).toEqual(["[the old one|the old one"]);
    expect(all(".hne-draft-sign").map(words)).toEqual(["[", "|"]);
    keys(editor, "<Escape>");
    expect(all(".hne-draft, .hne-draft-sign")).toEqual([]);
  });
});
