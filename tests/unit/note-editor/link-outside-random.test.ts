// Links typed, over a selection or reopened, finished, cancelled and undone, while another hand
// changes the note. The rule: whatever comes from outside, and wherever, no edit, undo or redo
// throws, and none loses a word of the writer's or of the other hand's. The writer's words are
// Greek, each letter from outside is a Cyrillic one of its own, and what is typed is Latin.

import { afterEach, describe, expect, it } from './kit.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { readDraft, type Draft } from '../../../src/note-editor/draft.ts';
import { modelField } from '../../../src/note-editor/state.ts';
import { IN_LINK, keys, NAME, stateOf, write } from './link-draft.ts';
import { select } from './mount.ts';
import { random, type Random } from './random.ts';
import { strictParse } from './strict.ts';

afterEach(() => { document.body.replaceChildren(); });

const LINE = '\u03b1\u03bb\u03c6\u03b1 <a href="Keeper.html" class="old">\u03b2\u03b7\u03c4\u03b1</a> \u03b4\u03b5\u03bb\u03c4\u03b1 <strong>\u03b5\u03c8\u03b9 \u03b6\u03b7\u03c4\u03b1</strong> \u03b7\u03c4\u03b1';
const START = `<p>\u03ba</p>\n<p>${LINE}</p>\n<table>\n<tr><td>\u03bb</td><td>${LINE}</td></tr>\n</table>\n<p>${LINE}</p>`;

const greek = (source: string): string => source.replace(/[^\u0370-\u03ff]/g, "");
/** The writer's words in what the file gets, but for the hidden name of a link to no note. */
const theirs = (source: string): string => greek(source.replace(/\[\[(?:[^\][|<]|\[(?!\[))*\|(?=[^\]]*\]\])/g, ""));
const withoutOutside = (source: string): string => source.replace(/[\u0400-\u052f]/g, "");

/** Every place in the note's text that is not within a tag, or the brackets and the hidden name of a typed link. */
function places(editor: HtmlEditor): number[] {
  return editor.view.state.field(modelField).runs.flatMap(({ from, to, inlines }) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i)
      .filter((at) => !inlines.some((e) => (e.from < at && at < e.openTo) || (e.closeFrom < at && at < e.to))));
}

type Where = "before" | "touching" | "in the name" | "in the words" | "after" | "anywhere";

/** Where another hand can write. Only characters typed are in the file with their name, so only there can it be changed. */
function spot(editor: HtmlEditor, draft: Draft | null, rng: Random): [Where, number] {
  const free = places(editor);
  if (!draft) return ["anywhere", rng.pick(free)];
  const { from, to, bar, marker, origin } = draft;
  const kinds: [Where, number[]][] = [
    ["before", free.filter((at) => at < from)],
    ["touching", [from, to]],
    ["in the name", origin.kind === "typed" ? free.filter((at) => at >= from + marker && at <= (bar ?? to - 1)) : []],
    ["in the words", bar === null ? [] : free.filter((at) => at > bar && at < to)],
    ["after", free.filter((at) => at > to)],
  ];
  const [where, list] = rng.pick(kinds.filter(([, some]) => some.length));
  return [where, rng.pick(list)];
}

const TYPED = ["k", "e", "t", "ke", "nobody", "ke|her", "nobody|her", "|", "|", "<Enter>", "<Enter>", "<Escape>", "<Escape>", "[", "]", " ", "<Left>", "<Right>"];
const PLAIN = ["[", "[", "[", "k", ".", "<Mod-k>", "<Left>", "<Right>"];
/** A second "[[" typed in the words of a typed link ends that link, and its hidden name shows. */
const IN_A_LINK = [...PLAIN.filter((key) => key !== "["), "<Mod-k>", "<Mod-k>"];

/** The caret or a selection somewhere in one paragraph, which is a press and so leaves a draft first. */
function somewhere(editor: HtmlEditor, rng: Random): void {
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  const { runs, elements } = editor.view.state.field(modelField);
  const link = rng.pick([null, null, ...elements.filter((e) => e.tag === "a")]);
  if (link) return select(editor, link.openTo + 1);
  const [run, free] = [rng.pick(runs), places(editor)];
  const own = free.filter((at) => at >= run.from && at <= run.to);
  const from = rng.pick(own);
  const to = rng.int(4) ? rng.pick(own.filter((at) => at >= from)) : from;
  select(editor, from, to);
}

/** Types something that suits where the caret is, and says what, if anything. */
function press(editor: HtmlEditor, rng: Random): string | null {
  const drafting = readDraft(editor.view.state) !== null;
  const { empty } = editor.view.state.selection.main;
  const pressed = drafting ? rng.pick(TYPED) : !empty ? "[" : rng.pick(stateOf(editor) === IN_LINK ? IN_A_LINK : PLAIN);
  // typed over what is selected, a letter would take what another hand put in it
  if (drafting && stateOf(editor) !== NAME && !empty) return null;
  keys(editor, pressed);
  return pressed;
}

/** That the rounds have been in every state a draft and another hand can meet in. */
function metAll(met: Record<string, number>): void {
  for (const kind of ["typed", "words", "link"]) {
    for (const where of ["before", "touching", "in the words", "after", "undo of a draft", "undo in a draft", "redo in a draft"]) {
      expect(met[`${where}, ${kind}`] ?? 0, `${where}, ${kind}`).toBeGreaterThan(12);
    }
  }
  expect(met["in the name, typed"]).toBeGreaterThan(20);
}

describe("changes from outside round links being typed", () => {
  it("lose nobody's words and stop no edit, undo or redo", () => {
    const met: Record<string, number> = {};
    const count = (name: string) => { met[name] = (met[name] ?? 0) + 1; };
    for (let round = 0; round < 300; round++) {
      const rng = random(round);
      const { editor } = write(START);
      const ran: string[] = [];
      let arrived = "";
      const draftNow = () => readDraft(editor.view.state)?.draft ?? null;
      const check = () => {
        const at = `seed ${round}: ${ran.join(" ")}\n${editor.getDoc()}`;
        const settled = editor.getSettled();
        for (const text of [settled, editor.getDoc()]) {
          strictParse(text);
          for (const char of arrived) expect(text, `${char} is lost, ${at}`).toContain(char);
        }
        expect(theirs(settled), at).toBe(greek(START));
      };
      const outside = () => {
        const [doc, draft] = [editor.getDoc(), draftNow()];
        const char = String.fromCharCode(0x0430 + arrived.length);
        const [where, at] = spot(editor, draft, rng);
        arrived += char;
        ran.push(`(${char} ${where})`);
        editor.update(doc.slice(0, at) + char + doc.slice(at));
        count(draft ? `${where}, ${draft.origin.kind}` : where);
      };
      const back = (command: "undo" | "redo") => {
        const had = draftNow();
        ran.push(`(${command})`);
        editor.run(command);
        const draft = draftNow();
        if (draft && arrived) count(`${command} ${had ? "in" : "of"} a draft, ${draft.origin.kind}`);
      };
      const all = (command: "undo" | "redo") => {
        for (let i = 0; i < 200; i++) {
          const { state } = editor.view;
          back(command);
          check();
          if (state === editor.view.state) return;
        }
        throw new Error(`${command} goes on for ever, seed ${round}`);
      };
      somewhere(editor, rng);
      for (let i = 0; i < 24; i++) {
        const roll = rng.int(20);
        if (roll < (draftNow()?.bar ? 6 : 4)) outside();
        else if (roll < 8) back("undo");
        else if (roll < 9) back("redo");
        else if (roll < 10) { somewhere(editor, rng); ran.push("(elsewhere)"); }
        else {
          const pressed = press(editor, rng);
          if (pressed === null) continue;
          ran.push(pressed);
        }
        check();
      }
      all("undo");
      expect(withoutOutside(editor.getDoc()), `seed ${round}: ${ran.join(" ")}`).toBe(START);
      all("redo");
      all("undo");
      expect(withoutOutside(editor.getDoc()), `seed ${round}: ${ran.join(" ")}`).toBe(START);
      editor.destroy();
      document.body.replaceChildren();
    }
    metAll(met);
  });
});
