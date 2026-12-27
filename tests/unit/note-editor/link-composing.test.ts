// A link typed with an input method: accents, Chinese or Japanese. While text is composed the
// editor changes neither it nor the caret; the list follows it, and what it means comes at its end.
import { describe, expect, it } from './kit.ts';
import { atCaret, IN_LINK, keys, NAME, NONE, offered, PLACES, stateOf, WORDS, writeAt, written } from './link-draft.ts';
import { composeThrough, press, select } from './mount.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';

const KEEPER = '<a href="Keeper.html">Keeper</a>';

async function compose(editor: HtmlEditor, texts: string[], meanwhile?: (step: number) => void): Promise<void> {
  await composeThrough(atCaret(editor), texts, undefined, meanwhile);
  // jsdom calls itself Safari, where the first key after composing is dropped
  press(atCaret(editor), "Shift");
}

describe("composing in a draft", () => {
  for (const place of PLACES) {
    it(`in the name: the list follows what is there, ${place[0]}`, async () => {
      const { editor } = writeAt("See ^.", place);
      keys(editor, "[");
      const seen: string[] = [];
      await compose(editor, ["k", "ke", "kee"], () => seen.push(offered(editor)[0]!));
      expect(seen).toEqual(["*Keeper", "*Keeper", "*Keeper"]);
      expect(stateOf(editor)).toBe(NAME);
      keys(editor, "<Enter>");
      expect(written(editor, place)).toBe(`See ${KEEPER}^.`);
    });

    it(`in the words, ${place[0]}`, async () => {
      const { editor } = writeAt("See ^.", place);
      keys(editor, "[kee|");
      await compose(editor, ["し", "しお", "潮"]);
      expect(written(editor, place)).toBe("See [Keeper|潮^.");
      expect(stateOf(editor)).toBe(WORDS);
      keys(editor, " x<Enter>");
      expect(written(editor, place)).toBe('See <a href="Keeper.html">潮 x</a>^.');
    });

    it(`in place of a selected name, ${place[0]}`, async () => {
      const { editor } = writeAt("See ^this^.", place);
      keys(editor, "[");
      await compose(editor, ["é", "ét"]);
      expect(written(editor, place)).toBe("See [ét^|this.");
      expect(stateOf(editor)).toBe(NAME);
    });

    it(`one undo takes the composed name back, and the next the bracket, ${place[0]}`, async () => {
      const { editor } = writeAt("See ^.", place);
      keys(editor, "[");
      await compose(editor, ["k", "ke"]);
      for (let i = 0; i < 4; i++) keys(editor, "<Mod-z>");
      expect(written(editor, place)).toBe("See ^.");
      expect(stateOf(editor)).toBe(NONE);
    });
  }

  it("changes nothing before it ends, though the caret has left the draft", async () => {
    const { editor } = writeAt("one ^two^ three");
    keys(editor, "[kee|");
    select(editor, "<p>one [Keeper|two".length);
    const during: string[] = [];
    await compose(editor, ["x", "xy"], (step) => {
      if (step) select(editor, "<p>o".length);
      during.push(written(editor));
    });
    expect(during).toEqual(["one [Keeper|two^x three", "o^ne [Keeper|twoxy three"]);
    expect(written(editor).replace("^", "")).toBe('one <a href="Keeper.html">twoxy</a> three');
  });
});

describe("a sign composed by itself, once it is done, is as one typed", () => {
  const signs: [name: string, before: string, pressed: string, sign: string, after: string, state: string][] = [
    ["[ opens a draft", "See ^.", "", "[", "See [^.", NAME],
    ["[ keeps selected words", "See ^this^.", "", "[", "See [^this^|this.", NAME],
    ["| takes the highlighted note", "See ^.", "[kee", "|", "See [Keeper|^.", WORDS],
    ["] finishes from the words", "See ^.", "[kee|her", "]", 'See <a href="Keeper.html">her</a>^.', NONE],
    ["a first space closes the draft", "See ^.", "[", " ", "See [ ^.", NONE],
    ["[ in the words of a link is one of them", 'See <a href="Keeper.html">Ke^eper</a>.', "", "[", 'See <a href="Keeper.html">Ke[^eper</a>.', IN_LINK],
    ["] in the text is only that", "See ^.", "", "]", "See ]^.", NONE],
  ];
  for (const [name, before, pressed, sign, after, state] of signs) {
    for (const place of PLACES) {
      it(`${name}, ${place[0]}`, async () => {
        const { editor } = writeAt(before, place);
        keys(editor, pressed);
        await compose(editor, [sign]);
        expect(written(editor, place)).toBe(after);
        expect(stateOf(editor)).toBe(state);
      });
    }
  }
});
