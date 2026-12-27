// What the file is given while a link is being typed is what leaving it would leave, and what
// comes from the file meanwhile, or from the app, leaves the draft in hand or settles it.
import { describe, expect, it, mock } from './kit.ts';
import { readDraft } from '../../../src/note-editor/draft.ts';
import { keys, NAME, NONE, offered, PLACES, stateOf, WORDS, write, writeAt, written } from './link-draft.ts';
import { select } from './mount.ts';

const LINK = '<a  href="Keeper.html">the one</a>';

/** What is there, what is typed, and the words as the file is to have them. */
const OPEN: [name: string, before: string, pressed: string, file: string][] = [
  ["no draft", "See ^.", "", "See ."],
  ["typed, nothing taken", "See ^.", "[Kee", "See [Kee."],
  ["typed, note taken", "See ^.", "[kee|her", 'See <a href="Keeper.html">her</a>.'],
  ["typed, a name with no note taken", "See ^.", "[Quay|her", "See [[Quay|her]]."],
  ["selected words", "See <b>the ^one</b> two^.", "[kee", "See <b>the one</b> two."],
  ["a reopened link", `See ${LINK.replace("the ", "the ^")}.`, "<Mod-k>", `See ${LINK}.`],
  ["a reopened link, its name changed", `See ${LINK.replace("the ", "the ^")}.`, "<Mod-k>tid", `See ${LINK}.`],
];

describe("the text for the file is what leaving the draft would leave", () => {
  for (const [name, before, pressed, file] of OPEN) {
    for (const place of PLACES) {
      it(`${name}, ${place[0]}`, () => {
        const { editor } = writeAt(before, place);
        keys(editor, pressed);
        const raw = written(editor, place);
        const state = stateOf(editor);
        expect(editor.getSettled()).toBe(place[1] + file + place[2]);
        expect(written(editor, place)).toBe(raw);
        expect(stateOf(editor)).toBe(state);
        // typing goes on as though nothing had been asked
        if (pressed) keys(editor, "x");
        expect(stateOf(editor)).toBe(state);
      });
    }
  }

  it("is said to have changed when a note is taken with no letter typed", () => {
    const onChange = mock.fn();
    const { editor } = writeAt("See ^this^.", undefined, { onChange });
    keys(editor, "[Keeper");
    const was = editor.getSettled();
    const count = onChange.mock.callCount();
    keys(editor, "<Right>");
    expect(editor.getSettled()).not.toBe(was);
    expect(onChange.mock.callCount()).toBeGreaterThan(count);
  });
});

describe("a change from outside during a draft", () => {
  for (const place of PLACES) {
    const around = (words: string) => place[1] + words + place[2];
    it(`elsewhere in the note keeps the draft in hand, ${place[0]}`, () => {
      const { editor } = writeAt("See ^.", place);
      keys(editor, "[t<Down>");
      const wanted = offered(editor);
      editor.update(`<p>new</p>\n${around("See [t.")}`);
      expect(stateOf(editor)).toBe(NAME);
      expect(offered(editor)).toEqual(wanted);
      keys(editor, "<Enter>");
      expect(editor.getDoc()).toBe(`<p>new</p>\n${around('See <a href="Harbour%20Master.html">Harbour Master</a>.')}`);
    });

    it(`beside the draft keeps it, and is no part of it, ${place[0]}`, () => {
      const { editor } = writeAt("See ^.", place);
      keys(editor, "[kee|her");
      editor.update(around("Do see [Keeper|her now."));
      expect(stateOf(editor)).toBe(WORDS);
      keys(editor, "s<Enter>");
      expect(written(editor, place)).toBe('Do see <a href="Keeper.html">hers</a>^ now.');
    });
  }

  it("over the draft ends it", () => {
    const { editor } = writeAt("See ^.");
    keys(editor, "[kee");
    editor.update("<p>All new.</p>");
    expect(editor.getDoc()).toBe("<p>All new.</p>");
    expect(readDraft(editor.view.state)).toBe(null);
  });
});

describe("a change from outside after a draft, which undo then gives back", () => {
  it("in an earlier line, the draft cancelled in the last one", () => {
    const { editor } = write("<p>top</p>\n<p>met</p>");
    select(editor, "<p>top</p>\n<p>met".length);
    keys(editor, " [lantern|the guild<Escape>");
    editor.update("<p>top, and more</p>\n<p>met the guild</p>");
    expect(editor.getDoc()).toBe("<p>top, and more</p>\n<p>met the guild</p>");
    keys(editor, "<Mod-z>");
    expect(written(editor, ["", "<p>top, and more</p>\n", ""])).toBe("<p>met [Lantern Guild (Tidewake)|the guild^</p>");
    expect(stateOf(editor)).toBe(WORDS);
  });

  it("in an earlier line, the draft finished and typing gone on", () => {
    const { editor } = write("<p>top</p>\n<p>met</p>");
    select(editor, "<p>top</p>\n<p>met".length);
    keys(editor, " [lantern|the guild<Enter>");
    editor.update(editor.getDoc().replace("top", "top, and more"));
    keys(editor, " and");
    for (let i = 0; i < 12; i++) keys(editor, "<Mod-z>");
    expect(editor.getDoc()).toBe("<p>top, and more</p>\n<p>met</p>");
  });

  it("in an earlier line, a letter of the name taken out and put back", () => {
    const { editor } = write("<p>top</p>\n<p>met</p>");
    select(editor, "<p>top</p>\n<p>met".length);
    keys(editor, " [ke<Left><Right><Backspace>");
    editor.update("<p>top, and more</p>\n<p>met [k</p>");
    keys(editor, "<Mod-z>");
    expect(written(editor, ["", "<p>top, and more</p>\n", ""])).toBe("<p>met [ke^</p>");
    expect(stateOf(editor)).toBe(NAME);
  });

  it("just behind it, over selected words that come back whole", () => {
    const { editor } = writeAt("She met ^the guild^ and then went home.");
    keys(editor, "[Harbour Master<Escape>");
    editor.update(editor.getDoc().replace("and then ", "and then quickly "));
    keys(editor, "<Mod-z>");
    expect(stateOf(editor)).toBe(NAME);
    keys(editor, "<Escape>");
    expect(written(editor)).toBe("She met ^the guild^ and then quickly went home.");
  });
});

describe("the draft is left before", () => {
  for (const place of PLACES) {
    it(`the note shows as HTML, ${place[0]}`, () => {
      const { editor } = writeAt(`See ${LINK.replace("the ", "the ^")}.`, place);
      keys(editor, "<Mod-k>tid");
      editor.setMode("source");
      expect(editor.getDoc()).toBe(`${place[1]}See ${LINK}.${place[2]}`);
      editor.setMode("live");
      expect(stateOf(editor)).not.toBe(NAME);
    });

    it(`the note is only read, ${place[0]}`, () => {
      const { editor } = writeAt("See ^.", place);
      keys(editor, "[kee|her");
      editor.setReadOnly(true);
      expect(editor.getDoc()).toBe(`${place[1]}See <a href="Keeper.html">her</a>.${place[2]}`);
    });
  }

  it("another note opens, and none of it goes along", () => {
    const { editor } = writeAt("See ^.");
    keys(editor, "[kee");
    editor.setDoc("<p>[kee</p>");
    expect(stateOf(editor)).toBe(NONE);
  });
});
