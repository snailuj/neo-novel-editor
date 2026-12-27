// A small harbour town of notes, for the tests of a link being typed.
import type { EditorOptions, HtmlEditor, NoteHit, NoteHost, NoteRef } from '../../../src/note-editor/index.ts';
import { highlighted, readDraft, rowsOf } from '../../../src/note-editor/draft.ts';
import { cellWithCaret, host as plain, inCell, mount, press, select, type } from './mount.ts';

/** The note's editor, or the one in its table cell. */
export type Typed = Pick<HtmlEditor, 'view'>;

export interface Known {
  title: string;
  aliases?: string[];
}

const hrefOf = (title: string): string => `${encodeURIComponent(title)}.html`;
const refTo = ({ title }: Known): NoteRef => ({ title, href: hrefOf(title), detail: "wiki" });
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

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
export function writeAt(marked: string, [, before, after] = PLACES[0]!): Written {
  const written = write(before + marked.replaceAll("^", "") + after);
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

/** Which state of the table the editor is in. */
export function stateOf(editor: HtmlEditor): "no draft" | "choosing a note" | "typing words" | "outside its draft" {
  const reading = readDraft(atCaret(editor).view.state);
  return !reading ? "no draft" : reading.part === "name" ? "choosing a note" : reading.part === "words" ? "typing words" : "outside its draft";
}

/** The rows on offer, the highlighted one starred. */
export function offered(editor: HtmlEditor): string[] {
  const { state } = atCaret(editor).view;
  const on = highlighted(state);
  return rowsOf(state).map((row, i) => (i === on ? "*" : "") + (row.kind === "note" ? row.note.title : row.kind === "web" ? `web ${row.shown}` : row.kind === "none" ? `none ${row.name}` : "unlink"));
}
