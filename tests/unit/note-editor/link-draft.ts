// A small harbour town of notes, for the tests of a link being typed.
import type { EditorOptions, HtmlEditor, NoteHit, NoteHost, NoteRef } from '../../../src/note-editor/index.ts';
import { cellWithCaret, host as plain, inCell, mount } from './mount.ts';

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
