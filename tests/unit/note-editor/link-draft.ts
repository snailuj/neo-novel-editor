// A small harbour town of notes, for the tests of a link being typed.
import type { EditorOptions, HtmlEditor, NoteHit, NoteHost, NoteRef } from '../../../src/note-editor/index.ts';
import { currentLink } from '../../../src/note-editor/draft-edits.ts';
import { highlighted, readDraft, rowsOf } from '../../../src/note-editor/draft.ts';
import { held } from '../../../src/note-editor/mend.ts';
import { describe, expect, it } from './kit.ts';
import { cellWithCaret, host as plain, inCell, mount, press, select, type } from './mount.ts';

/** The note's editor, or the one in its table cell. */
export type Typed = Pick<HtmlEditor, 'view'>;

export interface Known {
  title: string;
  aliases?: string[];
  started?: boolean;
}

const hrefOf = (title: string): string => `${encodeURIComponent(title)}.html`;
const refTo = ({ title, started }: Known): NoteRef => ({ title, href: hrefOf(title), detail: "wiki", ...(started && { started }) });
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export const KEEPER = '<a href="Keeper.html">Keeper</a>';
export const GUILD = '<a href="Lantern%20Guild%20(Tidewake).html">Lantern Guild</a>';
export const MASTER = 'href="Harbour%20Master.html"';

/** The notes there are, those opened last first. A test can change them, and tell the editor. */
export const TOWN: readonly Known[] = [
  { title: "Harbour Master", aliases: ["Old Tollen"] },
  { title: "Keeper" },
  { title: "Lantern Guild (Tidewake)" },
  { title: "Tide Tables" },
];

export interface Town {
  notes: Known[];
  told: string[];
  opened: string[];
  asked: number;
}

function hits(notes: readonly Known[], query: string): NoteHit[] {
  const typed = query.trim().toLowerCase();
  if (!typed) return notes.map(refTo);
  const found = notes.flatMap((note) => [note.title, ...(note.aliases ?? [])].flatMap((name): { hit: NoteHit; at: number }[] => {
    const at = name.toLowerCase().indexOf(typed);
    return at < 0 ? [] : [{ hit: { ...refTo(note), ...(name !== note.title && { alias: name }), ranges: [[at, at + typed.length]] }, at }];
  }).slice(0, 1));
  return found.sort((a, b) => Number(a.at > 0) - Number(b.at > 0)).map(({ hit }) => hit);
}

/** A host whose notes are those of `town`. */
export const hostOf = (town: Town): NoteHost => ({
  ...plain,
  linkExists: (href) => /^[a-z]+:/.test(href) || town.notes.some((n) => hrefOf(n.title) === href.replace(/#.*/, "")),
  openLink: (href) => town.opened.push(href),
  openName: (name) => town.opened.push(`[[${name}]]`),
  noteAt: (href) => { const note = town.notes.find((n) => hrefOf(n.title) === href.replace(/#.*/, "")); return note ? refTo(note) : null; },
  noteNamed: (name) => {
    const titled = town.notes.find((n) => same(n.title, name));
    if (titled) return refTo(titled);
    const known = town.notes.flatMap((n) => (n.aliases ?? []).filter((a) => same(a, name)).map((alias) => ({ ...refTo(n), alias })));
    return known.length === 1 ? known[0]! : null;
  },
  suggestNotes: (query) => hits(town.notes, query),
  readNotes: () => { town.asked += 1; },
  tell: (text) => town.told.push(text),
});

export interface Written {
  editor: HtmlEditor;
  town: Town;
}

/** An editor over a note in the town. */
export function write(doc: string, options: Partial<EditorOptions> = {}): Written {
  const town: Town = { notes: structuredClone(TOWN) as Known[], told: [], opened: [], asked: 0 };
  return { editor: mount(doc, { host: hostOf(town), ...options }), town };
}

/** Whatever has the caret: the cell's editor, or the note's. */
export const atCaret = (editor: HtmlEditor): Typed => (cellWithCaret(editor)?.querySelector(".cm-editor") ? inCell(editor) : editor);

const KEYS = /<(Shift-|Mod-)?(Enter|Tab|Escape|Backspace|Delete|Left|Right|Up|Down|Home|End|k|z|y)>|[\s\S]/gu;
const NAMES: Record<string, string> = { Left: "ArrowLeft", Right: "ArrowRight", Up: "ArrowUp", Down: "ArrowDown" };

/** Presses keys as a writer does: letters as they are, and others such as `<Enter>` and `<Mod-k>` by name. */
export function keys(editor: HtmlEditor, text: string): void {
  for (const [char, mod, name] of text.matchAll(KEYS)) {
    const at = atCaret(editor);
    if (name) press(at, NAMES[name] ?? name, { shiftKey: mod === "Shift-", ctrlKey: mod === "Mod-" });
    else type(at, char);
  }
}

/** Where a test writes: straight in a paragraph, or in a table's cell. */
export const PLACES: [name: string, before: string, after: string][] = [
  ["in a paragraph", "<p>", "</p>\n<p>after</p>"],
  ["in a table's cell", "<table><tr><td>one</td><td>", "</td></tr></table>\n<p>after</p>"],
];

/** An editor over a note whose caret is at "^", or whose selection is between two of them. */
export function writeAt(marked: string, [, before, after] = PLACES[0]!, options: Partial<EditorOptions> = {}): Written {
  const written = write(before + marked.replaceAll("^", "") + after, options);
  const from = before.length + marked.indexOf("^");
  select(written.editor, from, Math.max(from, before.length + marked.lastIndexOf("^") - 1));
  return written;
}

/** What is written at a place, with "^" at the caret or at both ends of the selection. */
export function written(editor: HtmlEditor, [, before, after] = PLACES[0]!): string {
  const doc = editor.getDoc();
  const { from, to } = editor.view.state.selection.main;
  const marked = doc.slice(0, from) + "^" + (to > from ? doc.slice(from, to) + "^" : "") + doc.slice(to);
  return marked.startsWith(before) && marked.endsWith(after) ? marked.slice(before.length, marked.length - after.length) : marked;
}

export const NONE = "no draft";
export const NAME = "choosing a note";
export const WORDS = "typing words";
export const IN_LINK = "in a finished link";
export const MENDING = "mending a link's end";
export type State = typeof NONE | typeof NAME | typeof WORDS | typeof IN_LINK | typeof MENDING;

/** Which state of the table the editor is in. */
export function stateOf(editor: HtmlEditor): State {
  const { state } = atCaret(editor).view;
  const reading = readDraft(state);
  if (reading?.part === "outside") throw new Error("the caret has gone and the draft is still open");
  if (reading) return reading.part === "name" ? NAME : WORDS;
  return state.field(held) ? MENDING : currentLink(state) ? IN_LINK : NONE;
}

/** What is there, what is pressed, what is there then, and the state after. */
export type Case = [name: string, before: string, pressed: string, after: string, state: State];

/** Plays each case in a paragraph and in a table's cell. */
export function table(cases: readonly Case[], places = PLACES): void {
  for (const place of places) {
    describe(place[0], () => {
      for (const [name, before, pressed, after, state] of cases) {
        it(name, () => {
          const { editor } = writeAt(before, place);
          keys(editor, pressed);
          expect(written(editor, place)).toBe(after);
          expect(stateOf(editor)).toBe(state);
        });
      }
    });
  }
}

/** The rows on offer, the highlighted one starred. */
export function offered(editor: HtmlEditor): string[] {
  const { state } = atCaret(editor).view;
  const on = highlighted(state);
  return rowsOf(state).map((row, i) => (i === on ? "*" : "") + (row.kind === "note" ? row.note.title : row.kind === "web" ? `web ${row.shown}` : row.kind === "none" ? `none ${row.name}` : "unlink"));
}
