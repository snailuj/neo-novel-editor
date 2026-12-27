// Brackets in the words, the name and the text around a link to a note not written yet. The
// rule: a finished link leads to the name the writer chose and shows exactly the words typed, in
// the editor and in the reading view, or the writer keeps the draft and is told why, in the box under it.
import { afterEach, describe, expect, it } from './kit.ts';
import { linksIn } from '../../../src/hoard/wiki/links.ts';
import { readDraft } from '../../../src/note-editor/draft.ts';
import { modelField } from '../../../src/note-editor/state.ts';
import { textOf } from '../../../src/note-editor/render.ts';
import { WIKI } from '../../../src/note-editor/wiki.ts';
import { atCaret, keys, NAME, NONE, PLACES, stateOf, WORDS, writeAt, written, type Written } from './link-draft.ts';
import { paste } from './mount.ts';
import { random } from './random.ts';

afterEach(() => { document.body.replaceChildren(); });

const plain = (html: string): string => html.replace(/<[^>]*>/g, "").replace(/&#93;/g, "]").replace(/&amp;/g, "&");

/** What the box under the link says of why it cannot be finished, where a screen reader hears it. */
const why = (): string | undefined => document.querySelector(".hne-why:is([role=status], [role=status] *)")?.textContent ?? undefined;

interface Shown { name: string; words: string }

/** The typed links of a note as the editor draws them, and as the reading view finds them in the same text. */
function links({ editor }: Written): { drawn: Shown[]; read: Shown[] } {
  const { source, runs, elements } = editor.view.state.field(modelField);
  const drawn = elements.filter((e) => e.tag === WIKI).map((e) => ({ name: e.attrs["name"]!, words: plain(source.slice(e.openTo, e.closeFrom)) }));
  const read = runs.flatMap((run) => {
    const text = textOf(source.slice(run.from, run.to));
    return linksIn([text]).map(({ off, len, target }) => ({ name: target, words: text.slice(off, off + len).replace(/^\[\[(?:[^|]*\|)?|\]\]$/g, "") }));
  });
  return { drawn, read };
}

describe("a link to a note not written yet, with brackets in its words", () => {
  const CASES: [name: string, before: string, pressed: string, pasted: string, sign: string][] = [
    ["a whole link pasted", "See ^.", "[Zork|", "the [[Keeper]] man", "]"],
    ["a whole link pasted behind two brackets", "See ^.", "[[Zork|", "the [[Keeper]] man", "]"],
    ["two that close, in the middle", "See ^.", "[[Zork|", "q]] uote", "]"],
    ["one at the end", "See ^.", "[Zork|", "quote [sic]", "]"],
    ["one in the middle", "See ^.", "[Zork|", "a] b", "]"],
    ["two that open", "See ^.", "[Zork|", "a [[ b", "[["],
    ["selected words", "See ^q]] uote^.", "[Zork|", "", "]"],
    ["selected words that end in one", "See ^quote [sic]^.", "[Zork", "", "]"],
    ["a reopened link", 'See <a href="Keeper.html">quote ^[sic]</a>.', "<Mod-k>Zork", "", "]"],
  ];
  for (const place of PLACES) {
    for (const [name, before, pressed, pasted, sign] of CASES) {
      for (const key of ["<Enter>", "]"]) {
        it(`${name}: ${key} says why not, and the draft stays, ${place[0]}`, () => {
          const at = writeAt(before, place);
          keys(at.editor, pressed);
          if (pasted) paste(atCaret(at.editor), { text: pasted });
          const [doc, state] = [at.editor.getDoc(), stateOf(at.editor)];
          expect([NAME, WORDS]).toContain(state);
          keys(at.editor, key);
          expect(at.editor.getDoc()).toBe(doc);
          expect(stateOf(at.editor)).toBe(state);
          expect(why()).toContain(`"${sign}"`);
          // it goes as soon as the writer does something else
          keys(at.editor, "<Left>");
          expect(why() ?? "").toBe("");
          // and nothing the writer had is changed by going away
          document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          expect(stateOf(at.editor)).toBe(NONE);
          if (!pasted) expect(written(at.editor, place).replace("^", "")).toBe(before.replaceAll("^", ""));
          else expect(plain(at.editor.getDoc())).toContain(pasted);
        });
      }
    }
  }

  it("to a note there is, any words will do", () => {
    const at = writeAt("See ^.");
    keys(at.editor, "[[kee|");
    paste(at.editor, { text: "q]] uote [sic]" });
    keys(at.editor, "<Enter>");
    expect(written(at.editor)).toBe('See <a href="Keeper.html">q&#93;&#93; uote [sic&#93;</a>^.');
    expect(why()).toBe(undefined);
  });

  it("two brackets are not made of one before words that would close them", () => {
    const at = writeAt("See ^q]] uote^.");
    keys(at.editor, "[[");
    expect(written(at.editor)).toBe("See [^q uote^|q]] uote.");
    expect(stateOf(at.editor)).toBe(NAME);
  });

  it("the words changed so that they can be read finish it", () => {
    const at = writeAt("See ^quote [sic]^ now.");
    keys(at.editor, "[Zork|<Backspace><Enter>");
    expect(written(at.editor)).toBe("See [[Zork|quote [sic]]^ now.");
    expect(links(at)).toEqual({ drawn: [{ name: "Zork", words: "quote [sic" }], read: [{ name: "Zork", words: "quote [sic" }] });
    expect(why()).toBe(undefined);
  });

  it("a name with brackets in it, which a note that has gone can have", () => {
    const at = writeAt("See ^.");
    at.town.notes.push({ title: "Salt [draft]" });
    at.editor.notesChanged();
    keys(at.editor, "[salt|it");
    at.town.notes.pop();
    at.editor.notesChanged();
    keys(at.editor, "<Enter>");
    expect(stateOf(at.editor)).toBe(WORDS);
    expect(why()).toBe("This would not read as a link here. Choose a note there is.");
  });

  for (const place of PLACES) {
    it(`blames the sign straight before the link and not its words, ${place[0]}`, () => {
      for (const [before, sign] of [["See !^.", "!"], ["See [^.", "["]] as const) {
        const at = writeAt(before, place);
        keys(at.editor, "[Zork|her<Enter>");
        expect([before, stateOf(at.editor), why()]).toEqual([before, WORDS, `A link to a note not written yet cannot come straight after a "${sign}". Put a space before the link, or choose a note there is.`]);
        at.editor.destroy();
      }
    });
  }

  it("over random words and text around them", () => {
    const rng = random(5);
    const PARTS = ["a", "q", " ", "[", "]", "]]", "[[", "|", "&", "`", "!", "#", "\\", "[sic]", "[[Keeper]]", "\u03b1"];
    const some = (n: number) => Array.from({ length: rng.int(n) }, () => rng.pick(PARTS)).join("");
    const met = { made: 0, "made with brackets": 0, refused: 0 };
    for (let round = 0; round < 2500; round++) {
      const [before, after] = [rng.int(3) ? "See " : some(4), rng.int(3) ? " now." : some(4).replaceAll("]", "")];
      const words = some(6);
      const at = writeAt(`${before.replaceAll("&", "&amp;")}^${after.replaceAll("&", "&amp;")}`);
      const had = links(at);
      keys(at.editor, rng.int(2) ? "[" : "[[");
      const draft = () => readDraft(at.editor.view.state);
      if (!draft()) continue;
      keys(at.editor, "Zork|");
      if (words) paste(at.editor, { text: words });
      const said = `${before}^${after} + ${words}\n${at.editor.getDoc()}`;
      expect(draft(), said).not.toBe(null);
      const raw = at.editor.getDoc();
      keys(at.editor, rng.int(2) ? "<Enter>" : "]");
      if (draft()) {
        expect(at.editor.getDoc(), said).toBe(raw);
        expect(why(), said).toBeTruthy();
        met.refused += 1;
      } else {
        const now = links(at);
        const shown = { name: "Zork", words: words.trim() || "Zork" };
        for (const list of [now.drawn, now.read]) expect(list, `${said}\n${at.editor.getDoc()}`).toContainEqual(shown);
        expect(plain(at.editor.getDoc()), said).toContain(`[[Zork${words.trim() && words.trim() !== "Zork" ? `|${words.trim()}` : ""}]]`);
        expect(now.read.length, said).toBeGreaterThan(had.read.length - 1);
        met.made += 1;
        met["made with brackets"] += Number(words.includes("["));
      }
      at.editor.destroy();
      document.body.replaceChildren();
    }
    for (const [name, count] of Object.entries(met)) expect(count, name).toBeGreaterThan(60);
  });
});
