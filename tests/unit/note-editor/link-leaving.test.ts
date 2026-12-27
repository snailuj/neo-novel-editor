// Leaving a link being typed, undoing each change to one, and what else can happen under it:
// the plan's tables "Leaving a draft" and "Undo for each change", and its last two events.
import { afterEach, describe, expect, it } from './kit.ts';
import { readDraft } from '../../../src/note-editor/draft.ts';
import { atCaret, GUILD, IN_LINK, KEEPER, keys, MASTER, NAME, NONE, offered, PLACES, stateOf, WORDS, write, writeAt, written, type Written } from './link-draft.ts';
import { cellWithCaret, press, pressOn, select } from './mount.ts';

afterEach(() => { document.body.replaceChildren(); });

const settled = () => new Promise((resolve) => { setTimeout(resolve, 1); });
const isOpen = ({ editor }: Written): boolean => readDraft(editor.view.state) !== null;

/** Each kind of draft, as the plan's table has them: what is there, what is typed, and what leaving makes of it. */
const DRAFTS: [name: string, before: string, pressed: string, after: string][] = [
  ["typed, note taken", "a b ^.", "[kee|the old one", 'a b <a href="Keeper.html">the old one</a>.'],
  ["typed, note taken, no words", "a b ^.", "[kee|", `a b ${KEEPER}.`],
  ["typed, nothing taken", "a b ^.", "[Kee", "a b [Kee."],
  ["typed, name completed but not taken", "a b ^.", "[Kee<Tab>", "a b [Keeper."],
  ["selected words, nothing taken", "a b <b>the ^one</b> two^.", "[kee", "a b <b>the one</b> two."],
  ["selected words, note taken", "a b ^the one^.", "[kee|", 'a b <a href="Keeper.html">the one</a>.'],
  ["reopened, nothing changed", 'a b <a  href="Keeper.html">the ^one</a>.', "<Mod-k>", 'a b <a  href="Keeper.html">the one</a>.'],
  ["reopened, name not changed, new words", 'a b <a class="x" href="Keeper.html">the ^one</a>.', "<Mod-k><Right><Right>new ", 'a b <a class="x" href="Keeper.html">new the one</a>.'],
  ["reopened, name changed but not taken", 'a b <a  href="Keeper.html">the ^one</a>.', "<Mod-k>tide", 'a b <a  href="Keeper.html">the one</a>.'],
  ["reopened, name emptied", 'a b <a href="Keeper.html">the ^one</a>.', "<Mod-k><Backspace>", 'a b <a href="Keeper.html">the one</a>.'],
  ["reopened, sent to another note", 'a b <a href="Keeper.html">the ^one</a>.', "<Mod-k>tide|", 'a b <a href="Tide%20Tables.html">the one</a>.'],
];

/** The ways to go. */
const WAYS: [name: string, go: (written: Written) => void | Promise<unknown>][] = [
  ["the caret moves to before it", ({ editor }) => select(atCaret(editor), cellWithCaret(editor) ? 0 : "<p>".length)],
  ["a press elsewhere in the page", () => { pressOn(document.body); }],
  ["the focus goes to another field", () => { document.body.appendChild(document.createElement("input")).focus(); }],
];

describe("leaving a draft", () => {
  for (const [name, before, pressed, after] of DRAFTS) {
    for (const [how, go] of WAYS) {
      for (const place of PLACES) {
        it(`${name}: ${how}, ${place[0]}`, async () => {
          const at = writeAt(before, place);
          keys(at.editor, pressed);
          expect(isOpen(at)).toBe(true);
          await go(at);
          expect(isOpen(at)).toBe(false);
          expect(written(at.editor, place).replaceAll("^", "")).toBe(after);
        });
      }
    }
  }

  it("the caret stays where it was put, before the draft and after it", () => {
    const { editor } = writeAt("one ^two^ three");
    keys(editor, "[kee|");
    select(editor, "<p>one [Keeper|two th".length);
    expect(written(editor)).toBe('one <a href="Keeper.html">two</a> th^ree');
  });

  it("another window is not leaving", () => {
    const at = writeAt("See ^.");
    keys(at.editor, "[Kee");
    (document.activeElement as HTMLElement).blur();
    window.dispatchEvent(new Event("blur"));
    expect(stateOf(at.editor)).toBe(NAME);
  });

  it("a press in the note waits for the button to come up, so nothing moves under it", async () => {
    const at = writeAt("one ^two^ three");
    keys(at.editor, "[kee|");
    pressOn(at.editor.view.contentDOM, { button: 2 });
    select(at.editor, "<p>o".length);
    await settled();
    expect(written(at.editor)).toBe("o^ne [Keeper|two three");
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await settled();
    expect(written(at.editor)).toBe('o^ne <a href="Keeper.html">two</a> three');
  });

  it("a press from a draft in the text to a table's cell, and back", async () => {
    const { editor } = writeAt(`See ^.</p>\n<table><tr><td>one</td></tr></table>\n<p>`);
    keys(editor, "[kee|her");
    pressOn(editor.view.dom.querySelector(".hne-table td")!, { button: 2 });
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await settled();
    expect(editor.getDoc()).toContain('See <a href="Keeper.html">her</a>.</p>');
    expect(cellWithCaret(editor)).not.toBe(null);
    keys(editor, "[tide|");
    select(editor, "<p>S".length);
    expect(editor.getDoc()).toContain('<td><a href="Tide%20Tables.html">Tide Tables</a>one</td>');
  });

  it("a click in the words, by a caret that has taken nothing, takes the highlighted note", () => {
    const { editor } = writeAt("See ^this^.");
    keys(editor, "[kee");
    select(editor, "<p>See [kee|th".length);
    expect(written(editor)).toBe("See [Keeper|th^is.");
    expect(stateOf(editor)).toBe(WORDS);
  });
});

describe("one undo for each change", () => {
  /** What is there, the keys up to the change, the change, and what one Ctrl+Z makes of it. */
  const UNDONE: [name: string, before: string, pressed: string, change: string, back: string][] = [
    ["opening", "See ^.", "", "[", "See ^."],
    ["opening round selected words", "See ^the <em>one</em>^.", "", "[", "See ^the <em>one</em>^."],
    ["opening round words that end in a link", "See ^<strong>old [[Tar|qu^ay]]</strong>.", "", "[", "See ^<strong>old [[Tar|qu^ay]]</strong>."],
    ["opening a finished link again", 'See <a  href="Keeper.html">the ^one</a>.', "", "<Mod-k>", 'See <a  href="Keeper.html">the ^one</a>.'],
    ["typing after opening", "a ^.", "", "[Kee", "a ^."],
    ["taking a note", "See ^.", "[kee", "|", "See [kee^."],
    ["completing a name", "See ^.", "[kee", "<Tab>", "See [kee^."],
    ["finishing", "See ^.", "[kee", "<Enter>", "See [kee^."],
    ["finishing with ]", "See ^.", "[[Keeper]", "]", "See [[Keeper]^."],
    ["finishing from the words", "See ^.", "[kee|the one", "<Enter>", "See [Keeper|the one^."],
    ["cancelling", "See ^.", "[kee", "<Escape>", "See [kee^."],
    ["cancelling selected words", "See ^this^.", "[kee", "<Escape>", "See [kee^|this."],
    ["finishing a reopened link", 'See <a href="Keeper.html">the ^one</a>.', "<Mod-k>tide", "<Enter>", "See [tide^|the one."],
  ];
  for (const [name, before, pressed, change, back] of UNDONE) {
    for (const place of PLACES) {
      it(`${name}, ${place[0]}`, () => {
        const { editor } = writeAt(before, place);
        const start = editor.getDoc();
        keys(editor, pressed);
        const state = stateOf(editor);
        keys(editor, change);
        const drafting = () => [NAME, WORDS].includes(stateOf(editor));
        const changed = [editor.getDoc(), drafting()];
        keys(editor, "<Mod-z>");
        expect(written(editor, place)).toBe(back);
        expect(stateOf(editor)).toBe(state);
        for (let i = 0; i < 8; i++) keys(editor, "<Mod-z>");
        expect(editor.getDoc()).toBe(start);
        expect(stateOf(editor)).toBe(before.includes("<a") ? IN_LINK : NONE);
        for (let i = 0; i < 8; i++) keys(editor, "<Mod-y>");
        expect([editor.getDoc(), drafting()]).toEqual(changed);
      });
    }
  }

  it("a draft that undo brings back lists the notes, and goes on", () => {
    const { editor } = writeAt("See ^.");
    keys(editor, "[t<Enter><Mod-z>");
    expect(offered(editor)).toEqual(["*Tide Tables", "Harbour Master", "Lantern Guild (Tidewake)", "none t"]);
    keys(editor, "<Down><Enter>");
    expect(written(editor)).toBe(`See <a ${MASTER}>Harbour Master</a>^.`);
  });

  it("finishing by leaving, with the caret in the name again", () => {
    const { editor } = writeAt("one ^two^ three");
    keys(editor, "[kee|");
    select(editor, "<p>o".length);
    keys(editor, "<Mod-z>");
    expect(written(editor)).toBe("one [Keeper^|two three");
    expect(stateOf(editor)).toBe(NAME);
  });

  it("removing a link", () => {
    const { editor } = writeAt(`See ${KEEPER}^.`);
    keys(editor, "<Mod-k><Escape><Mod-z><Mod-z>");
    expect(written(editor)).toBe(`See ${KEEPER}^.`);
  });

  for (const [where, before, after] of PLACES) {
    it(`redo brings back a draft made after one in another place, ${where}`, () => {
      const { editor } = write(`<p>one</p>\n${before}See <strong>old [[Tar|quay]]</strong>.${after}`);
      const doc = () => editor.getDoc();
      keys(editor, "[2k");
      document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      // where the note's own selection starts no caret can rest, so a cell moves it once the draft is back
      select(editor, doc().indexOf("strong>old"), doc().indexOf("ay]]"));
      keys(editor, "[");
      const opened = doc();
      expect(stateOf(editor)).toBe(NAME);
      for (let i = 0; i < 4; i++) keys(editor, "<Mod-z>");
      expect(doc()).not.toContain("[2k");
      for (let i = 0; i < 4; i++) keys(editor, "<Mod-y>");
      expect(doc()).toBe(opened);
      expect(stateOf(editor)).toBe(NAME);
    });
  }

  it("redo makes the link again", () => {
    const { editor } = writeAt("See ^.");
    keys(editor, "[kee<Enter><Mod-z><Mod-y>");
    expect(written(editor)).toBe(`See ${KEEPER}^.`);
    expect(stateOf(editor)).toBe(NONE);
  });
});

describe("the note list changes underneath x", () => {
  it("choosing a note: the list is made again, and the highlight stays on its note", () => {
    const { editor, town } = writeAt("See ^.");
    keys(editor, "[t<Down>");
    expect(offered(editor)).toEqual(["Tide Tables", "*Harbour Master", "Lantern Guild (Tidewake)", "none t"]);
    town.notes.push({ title: "Tar" });
    editor.notesChanged();
    expect(offered(editor)).toEqual(["Tide Tables", "Tar", "*Harbour Master", "Lantern Guild (Tidewake)", "none t"]);
    town.notes.splice(0, 1);
    editor.notesChanged();
    expect(offered(editor)).toEqual(["*Tide Tables", "Tar", "Lantern Guild (Tidewake)", "none t"]);
  });

  it("choosing a note: the highlight stays on the first one too, when another comes before it", () => {
    const { editor, town } = writeAt("See ^.");
    keys(editor, "[t");
    town.notes.unshift({ title: "Tar" });
    editor.notesChanged();
    expect(offered(editor)).toEqual(["Tar", "*Tide Tables", "Harbour Master", "Lantern Guild (Tidewake)", "none t"]);
  });

  it("typing words: the link leads where it says now", () => {
    const { editor, town } = writeAt("See ^.");
    keys(editor, "[kee|her");
    town.notes.splice(1, 1);
    editor.notesChanged();
    keys(editor, "<Enter>");
    expect(written(editor)).toBe("See [[Keeper|her]]^.");
  });

  it("typing words, no note yet: the note that has come is what the link leads to", () => {
    const { editor, town } = writeAt("See ^.");
    keys(editor, "[Quay|her");
    town.notes.push({ title: "Quay" });
    editor.notesChanged();
    keys(editor, "<Enter>");
    expect(written(editor)).toBe('See <a href="Quay.html">her</a>^.');
  });

  it("no draft: links change look, and the text does not move", () => {
    const { editor, town } = writeAt(`See ${GUILD} ^.`);
    const look = () => editor.view.dom.querySelector("[data-href]")!.className;
    const was = look();
    town.notes.splice(2, 1);
    editor.notesChanged();
    expect(look()).not.toBe(was);
    expect(written(editor)).toBe(`See ${GUILD} ^.`);
  });
});

describe("another edit in a draft", () => {
  const edits: [name: string, before: string, pressed: string, run: (written: Written) => void, after: string, open: boolean][] = [
    ["bold over part of the name cancels it first", "See ^.", "[Keeper", ({ editor }) => { select(editor, "<p>See [".length, "<p>See [Kee".length); editor.run("bold"); }, "See Keeper^.", false],
    ["bold over a word of the words goes on", "See ^.", "[kee|the one", ({ editor }) => { select(editor, "<p>See [Keeper|".length, "<p>See [Keeper|the".length); editor.run("bold"); }, "See [Keeper|<strong>^the^</strong> one.", true],
    ["a deletion of its bracket ends it", "See ^.", "[Keeper", ({ editor }) => { select(editor, "<p>S".length, "<p>See [K".length); keys(editor, "<Backspace>"); }, "S^eeper.", false],
  ];
  for (const [name, before, pressed, run, after, open] of edits) {
    it(name, () => {
      const at = writeAt(before);
      keys(at.editor, pressed);
      run(at);
      expect(written(at.editor)).toBe(after);
      expect(isOpen(at)).toBe(open);
    });
  }

  it("a new line in the words is one of them", () => {
    const { editor } = writeAt("See ^.");
    keys(editor, "[kee|a<Shift-Enter>b<Enter>");
    expect(written(editor)).toBe('See <a href="Keeper.html">a<br>b</a>^.');
  });
});

// The rule: a command that formats while a name is chosen does what Esc and then that command do.
describe("a command that formats, while the caret is in the name of a draft", () => {
  const COMMANDS = ["bold", "italic", "strike", "code", "paragraph", "heading1", "bulletList", "numberedList", "taskList", "quote", "rule"] as const;
  const FROM: [name: string, before: string, pressed: string][] = [
    ["selected words", "See ^the guild^ now.", "["],
    ["selected words, and a name typed", "See ^the guild^ now.", "[Kee"],
    ["selected words that cross formatting", "See <em>the ^guild</em> hall^ now.", "[["],
    ["selected words, from the words back in the name", "See ^the guild^ now.", "[kee|<Mod-k>"],
    ["a reopened link", `See ${KEEPER.replace(">Kee", ">Kee^")} now.`, "<Mod-k>tid"],
    ["characters typed", "See ^ now.", "[Kee"],
    ["a bracket only", "See ^ now.", "["],
  ];
  for (const place of PLACES) {
    for (const [from, before, pressed] of FROM) {
      it(`${from}, ${place[0]}`, () => {
        for (const command of COMMANDS) {
          const [one, other] = [writeAt(before, place).editor, writeAt(before, place).editor];
          keys(one, pressed);
          expect(stateOf(one)).toBe(NAME);
          keys(other, `${pressed}<Escape>`);
          const esc = other.getDoc();
          one.run(command);
          other.run(command);
          expect(written(one, place), command).toBe(written(other, place));
          expect(stateOf(one), command).toBe(stateOf(other));
          // each is a step of its own
          if (one.getDoc() !== esc) one.run("undo");
          expect(one.getDoc(), command).toBe(esc);
          one.run("undo");
          expect(stateOf(one), command).toBe(NAME);
        }
      });
    }
  }

  for (const place of PLACES) {
    it(`formats no letter outside the words where a word goes on past them, ${place[0]}`, () => {
      const { editor } = writeAt("See ^guild^hall now.", place);
      keys(editor, "[keeper|");
      editor.run("bold");
      expect(written(editor, place).replace("^", "")).toBe("See [Keeper|<strong>guild</strong>hall now.");
      expect(stateOf(editor)).toBe(WORDS);
      keys(editor, "<Enter>");
      expect(written(editor, place).replace("^", "")).toBe('See <a href="Keeper.html"><strong>guild</strong></a>hall now.');
    });
  }

  for (const place of PLACES) {
    it(`while the caret is in the words it formats those, and the draft goes on, ${place[0]}`, () => {
      for (const command of COMMANDS) {
        const { editor } = writeAt("See ^the guild^ now.", place);
        keys(editor, "[kee|<Shift-Left>");
        editor.run(command);
        // a rule takes the caret below it, which leaves the draft
        expect(stateOf(editor), command).toBe(command === "rule" && place === PLACES[0] ? NONE : WORDS);
        keys(editor, "<Escape>");
        expect(editor.getDoc(), command).not.toContain("[");
      }
    });
  }

  it("Ctrl+B on selected words has them back, bold", () => {
    const { editor } = writeAt("See ^the guild^ now.");
    keys(editor, "[");
    press(atCaret(editor), "b", { ctrlKey: true });
    expect(written(editor)).toBe("See <strong>^the guild^</strong> now.");
    expect(stateOf(editor)).toBe(NONE);
  });
});

describe("[ typed", () => {
  const before = "<p>one</p>\n<p>";
  for (const [ends, from, to] of [
    ["its end", before.length, `${before}the keeper</p>\n`.length],
    ["its start", before.length - 3, `${before}the keeper`.length],
    ["both ends", before.length - 3, `${before}the keeper</p>\n`.length],
  ] as const) {
    it(`over a selection with ${ends} outside the text opens the list`, () => {
      const { editor } = writeAt("one</p>\n<p>the keeper</p>\n<p>two^");
      select(editor, from, to);
      const { contentDOM } = editor.view;
      // the editor puts the letter in for the browser here
      const left = contentDOM.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "[", bubbles: true, cancelable: true }));
      expect(left).toBe(false);
      expect(written(editor)).toBe("one</p>\n<p>[^the keeper^|the keeper</p>\n<p>two");
      expect(stateOf(editor)).toBe(NAME);
    });
  }

  for (const box of ["[ ] ", "[] "]) {
    it(`and "${box}" still makes a tick box`, () => {
      const { editor } = writeAt("^");
      keys(editor, `${box}buy rope`);
      expect(editor.getDoc()).toMatch(/<li><input type="checkbox"[^>]*> ?buy rope<\/li>/);
    });
  }
});
