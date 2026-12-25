// Text composed on, across or beside the edge of a link, as phone keyboards and input methods
// do it. Whatever the steps, the reader sees what plain text would show after them; the link
// each letter ends in follows one rule; and undo gives back the exact bytes.

import { afterEach, describe, expect, it } from './kit.ts';
import { composeThrough, mount, press, select, type } from './mount.ts';

afterEach(() => {
  document.body.textContent = "";
});

type Editor = ReturnType<typeof mount>;

const A = '<a href="k.html">';

/** The words on screen, as the editor draws them. */
const shown = (editor: Editor): string => editor.view.contentDOM.textContent!.replaceAll("\u200b", "");

describe("a word a phone keyboard composes over", () => {
  // the line with the words picked in ‹ ›, what is composed over them, and the line that gives
  const CASES: [string, string, string[], string][] = [
    ["all of a link's words, made longer", `by ${A}‹Quay›</a> now`, ["Quays", "Quaysi", "Quayside"], `by ${A}Quay</a>side now`],
    ["a bare typed link's words, made longer", "by [[‹Quay›]] now", ["Quay", "Quays"], "by [[Quay]]s now"],
    ["a typed link's own words, made longer", "by [[Harbour|‹Quay›]] now", ["Quay", "Quays"], "by [[Harbour|Quay]]s now"],
    ["the last of a link's words, made longer", `by ${A}old ‹Quay›</a> now`, ["Quays"], `by ${A}old Quay</a>s now`],
    ["a link's words, put right", `by ${A}‹Quay›</a> now`, ["Quay", "Quai"], `by ${A}Quai</a> now`],
    ["a word that runs on past a link, put right", "by [[‹Quay]]s› now", ["Quays", "Quais"], "by [[Quais]] now"],
    ["a word that runs on past a link, left as it was", "by [[‹Quay]]s› now", ["Quays"], "by [[Quay]]s now"],
    ["a word that runs into a link, put right", `by ‹old${A}Quay› wall</a> now`, ["oldQuay", "oldQuai"], `by oldQuai${A} wall</a> now`],
    ["the word after a link", `by ${A}Quay</a>‹old› now`, ["o", "zed", "zed "], `by ${A}Quay</a>zed  now`],
    ["the word after a link in bold", `by <strong>${A}Quay</a></strong>‹old› now`, ["o", "zed", "zed "], `by <strong>${A}Quay</a></strong>zed  now`],
    ["a link's words, left as they were, reference and all", `by ${A}‹caf&eacute;›</a> now`, ["caf\u00e9"], `by ${A}caf&eacute;</a> now`],
    ["a link's words after a reference, made longer", "by [[Salt &amp; ‹Road›]] now", ["Road", "Roads"], "by [[Salt &amp; Road]]s now"],
  ];
  for (const [name, line, texts, gives] of CASES) {
    it(name, async () => {
      const from = `<p>${line}`.indexOf("‹");
      const editor = mount(`<p>${line.replace(/[‹›]/g, "")}</p>`);
      await composeThrough(editor, texts, [from, `<p>${line}`.indexOf("›") - 1]);
      expect(editor.getDoc()).toBe(`<p>${gives}</p>`);
    });
  }

  it("and what is typed after it goes outside the link", async () => {
    const editor = mount(`<p>by ${A}Quay</a> now</p>`);
    const from = editor.getDoc().indexOf("Quay");
    await composeThrough(editor, ["Quai"], [from, from + "Quay".length]);
    type(editor, "s x");
    expect(editor.getDoc()).toBe(`<p>by ${A}Quai</a>s x now</p>`);
  });
});

describe("text composed at a link's end after a Backspace", () => {
  for (const [texts, gives] of [[["]", "]x"], "by [[Qua]]]x now"], [["|", "|a"], "by [[Qua]]|a now"], [["n", "n]", "n"], "by [[Quan]] now"], [["&", "&b"], "by [[Qua&amp;b]] now"]] as const) {
    it(`${JSON.stringify(texts.at(-1))} leaves the link whole, and is drawn as plain text all along`, async () => {
      const editor = mount("<p>by [[Quay]] now</p>");
      select(editor, "<p>by [[Quay".length);
      press(editor, "Backspace");
      const drawn: string[] = [];
      const watch = new MutationObserver(() => drawn.push(shown(editor)));
      watch.observe(editor.view.contentDOM, { subtree: true, childList: true, characterData: true });
      await composeThrough(editor, texts);
      watch.disconnect();
      expect(editor.getDoc()).toBe(`<p>${gives}</p>`);
      expect(shown(editor)).toBe(`by Qua${texts.at(-1)} now`);
      expect(drawn.filter((words) => /\[\[|&amp;/.test(words))).toEqual([]);
    });
  }
});
