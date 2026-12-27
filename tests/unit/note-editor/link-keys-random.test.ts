// Links typed, taken, reopened, left and undone by keys in any order. The rule: no word the
// writer had is lost, the note stays sound after every key, what the file gets has no draft in
// it, and undoing it all gives back the note byte for byte. The writer's own words are Greek
// and every note's name and typed letter is not, so theirs can be told from the rest.

import { afterEach, describe, expect, it } from './kit.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { readDraft } from '../../../src/note-editor/draft.ts';
import { modelField } from '../../../src/note-editor/state.ts';
import { assertHeld } from './held.ts';
import { atCaret, IN_LINK, keys, MENDING, NAME, NONE, stateOf, WORDS, write, type State, type Written } from './link-draft.ts';
import { select } from './mount.ts';
import { random, type Random } from './random.ts';
import { strictParse } from './strict.ts';

afterEach(() => { document.body.replaceChildren(); });

const LINE = '\u03b1\u03bb\u03c6\u03b1 <a href="Keeper.html" class="old">\u03b2\u03b7\u03c4\u03b1 <em>\u03b3\u03b1\u03bc\u03bc\u03b1</em></a> \u03b4\u03b5\u03bb\u03c4\u03b1 <strong>\u03b5\u03c8\u03b9 [[Tar|\u03b6\u03b7\u03c4\u03b1]]</strong>, \u03b7\u03c4\u03b1 &amp; [[\u03b8\u03b7\u03c4\u03b1]] <a href="https://example.org/a">\u03b9</a>.';
const START = `<h1>\u03ba\u03b1\u03c0\u03c0\u03b1</h1>\n<p>${LINE}</p>\n<table>\n<tr><td>\u03bb</td><td>${LINE}</td></tr>\n</table>\n<p>\u03bc\u03c5</p>\n`;

const greek = (source: string): string => source.replace(/[^\u0370-\u03ff]/g, "");
/** The writer's words in what the file gets. A link to no note can hold them a second time, as its hidden name. */
const theirs = (source: string): string[] => [greek(source), greek(source.replace(/\[\[(?:[^\][|<]|\[(?!\[))*\|/g, ""))];

const LETTERS = ["k", "e", "t", "h", "a", "l", "s", " ", " ", ".", "2"];
/** The keys that do not put something in place of a selection. A "[" does over more than one paragraph. */
const KEEPS = ["<Mod-k>", "<Left>", "<Right>", "<Escape>"];
const ONE_LINE = [...KEEPS, "[", "[", "[", "[", "[", "["];
const ANYWHERE = [...LETTERS, ...LETTERS, "[", "[", "[", "[", "|", "|", "]", "]", "<Enter>", "<Enter>", "<Escape>", "<Tab>", "<Left>", "<Left>", "<Right>", "<Right>", "<Right>", "<Mod-k>", "<Mod-k>"];
const CHOOSING = [...ANYWHERE, "<Down>", "<Down>", "<Up>", "<Backspace>", "<Backspace>", "|", "<Enter>", "<Tab>", "ke", "tid", "old tollen", "nobody", "https://example.org/b"];

/** A "|" typed in a bare [[Name]] is that link's own sign, and hides what was before it. */
const IN_A_LINK = ANYWHERE.filter((key) => key !== "|");

function somewhere(editor: HtmlEditor, rng: Random): void {
  // a press leaves a draft before the caret goes anywhere
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  const { length } = editor.getDoc();
  const from = rng.int(length + 1);
  const to = rng.int(2) ? from : Math.min(length, from + rng.int(80));
  select(editor, from, to);
}

/** One thing a writer does. It says what, for a run that fails to be read back. */
function step({ editor, town }: Written, rng: Random): string {
  const state = stateOf(editor);
  const { from, to } = editor.view.state.selection.main;
  const oneLine = atCaret(editor) !== editor || editor.view.state.field(modelField).runs.some((run) => run.from <= from && to <= run.to);
  const roll = rng.int(40);
  if (roll < 4) {
    somewhere(editor, rng);
    return `(${editor.view.state.selection.main.from}, ${editor.view.state.selection.main.to})`;
  }
  if (roll < 7) {
    editor.run(roll < 6 ? "undo" : "redo");
    return roll < 6 ? "(undo)" : "(redo)";
  }
  if (roll < 8) {
    town.notes.reverse();
    if (rng.int(2)) town.notes.push(...town.notes.splice(0, 1).map((note) => ({ ...note, title: note.title.replace(/^(New )?/, "New ") })));
    editor.notesChanged();
    return "(notes)";
  }
  // no other delete is made outside a name, as it could take one of the writer's letters
  const mends = from === to && /[a-z]<\/a>$/.test(editor.getDoc().slice(0, from)) && rng.int(3) > 0;
  const pressed = mends ? "<Backspace>" : rng.pick(state === NAME ? CHOOSING : from === to ? (state === IN_LINK ? IN_A_LINK : ANYWHERE) : oneLine ? ONE_LINE : KEEPS);
  keys(editor, pressed);
  return pressed;
}

/** Undone or done again until it goes no further, and sound all the way. */
function allTheWay(editor: HtmlEditor, command: "undo" | "redo", ran: string): void {
  for (let i = 0; i < 400; i++) {
    const [doc, state] = [editor.getDoc(), editor.view.state];
    editor.run(command);
    strictParse(editor.getDoc());
    if (editor.getDoc() === doc && state === editor.view.state) return;
  }
  throw new Error(`${command} goes on for ever after ${ran}`);
}

describe("keys in any order", () => {
  it("lose none of the writer's words, keep the note sound, and undo to the byte", () => {
    const met: Record<State | "made" | "in a cell" | "of words" | "of a link", number> = { [NONE]: 0, [NAME]: 0, [WORDS]: 0, [IN_LINK]: 0, [MENDING]: 0, made: 0, "in a cell": 0, "of words": 0, "of a link": 0 };
    for (let round = 0; round < 120; round++) {
      const rng = random(round);
      const { editor, town } = write(START);
      const ran: string[] = [];
      const links = () => (editor.getSettled().match(/<a |\[\[[^\]]+\]\]/g) ?? []).length;
      const [all, had] = [greek(START), links()];
      somewhere(editor, rng);
      for (let i = 0; i < 30; i++) {
        ran.push(step({ editor, town }, rng));
        const at = `seed ${round}: ${ran.join(" ")}\n${editor.getDoc()}`;
        assertHeld(editor);
        strictParse(editor.getDoc());
        const settled = editor.getSettled();
        strictParse(settled);
        expect(theirs(settled), at).toContain(all);
        const note = readDraft(editor.view.state)?.draft ?? null;
        if (!note) expect(settled, at).toBe(editor.getDoc());
        met[stateOf(editor)] += 1;
        met["in a cell"] += Number(!!note && atCaret(editor) !== editor);
        met["of words"] += Number(note?.origin.kind === "words");
        met["of a link"] += Number(note?.origin.kind === "link");
        met.made += Number(links() > had);
      }
      const ran30 = ran.join(" ");
      allTheWay(editor, "redo", ran30);
      const last = editor.getDoc();
      allTheWay(editor, "undo", ran30);
      expect(editor.getDoc(), `seed ${round}: ${ran30}`).toBe(START);
      allTheWay(editor, "redo", ran30);
      expect(editor.getDoc(), `seed ${round}: ${ran30}`).toBe(last);
      editor.destroy();
      document.body.replaceChildren();
    }
    for (const [name, count] of Object.entries(met)) expect(count, name).toBeGreaterThan(name === MENDING ? 10 : 100);
  });
});
