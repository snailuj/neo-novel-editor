// A link being typed, called a draft. Its characters are really in the note: "[" and a name,
// then perhaps "|" and the words to show. Here is what a draft is and where it leads;
// draft-edits.ts has what each key and typed character does to it, links.ts brings the two to
// the view, and chooser.ts draws what hangs under it. In a table cell the cell's editor holds
// the draft, and the note's holds the same one, which the file and the undo history go by.
//
//   choosing   the caret is in the name, or after a "[" just typed: the notes are listed
//   words      the caret is behind the "|"
//   (none)     Enter, "]" or moving on finished it, or its characters are plain text again

import { invertedEffects } from '@codemirror/commands';
import { MapMode, StateEffect, StateField, Transaction, type ChangeDesc, type EditorState, type Extension } from '@codemirror/state';
import { defects, unpaired } from './balance.ts';
import { extent } from './chain.ts';
import { noteHost, notesChanged, type NoteHit, type NoteHost } from './host.ts';
import { INLINE, type Range } from './model.ts';
import { addressOf, plainName } from './names.ts';
import { textOf } from './render.ts';
import { modelField } from './state.ts';
import { WIKI } from './wiki.ts';

/** What a link can lead to, which is what a row of the list says. */
export type Row =
  | { kind: "note"; note: NoteHit }
  | { kind: "web"; href: string; shown: string }
  | { kind: "none"; name: string }
  | { kind: "unlink" };

/** Where a draft came from, and so what it goes back to. */
export type Origin =
  | { kind: "typed" }
  /** Selected words. `lead` and `tail` are the tags put round the draft to keep the formatting they cross balanced. */
  | { kind: "words"; before: string; words: string; lead: string; tail: string }
  /** A finished link: its open tag, where in that its address is written, the key of the row it leads to, and where in it the caret was. */
  | { kind: "link"; before: string; words: string; open: string; href: Range | null; key: string; caret: number };

export interface Draft extends Range {
  /** Opening brackets typed. */
  marker: 1 | 2;
  bar: number | null;
  origin: Origin;
  /** The row the name was completed from. It is `taken` once the caret went on to the words from there. */
  chosen: { row: Row; taken: boolean } | null;
  /** The key of the row the writer moved the highlight to. */
  pick: string | null;
}

export const rowKey = (row: Row): string =>
  row.kind === "note" ? `note ${row.note.href}` : row.kind === "web" ? `web ${row.href}` : row.kind === "none" ? `none ${row.name}` : row.kind;

/** The draft in the text as it is after a change. `ends` says whether what comes in at its end is its own. */
function moved(d: Draft, changes: ChangeDesc, ends: -1 | 1): Draft | null {
  const first = changes.mapPos(d.from, 1, MapMode.TrackAfter);
  const second = d.marker === 2 ? changes.mapPos(d.from + 1, 1, MapMode.TrackAfter) : null;
  const from = first ?? second;
  if (from === null) return null;
  const bar = d.bar === null ? null : changes.mapPos(d.bar, 1, MapMode.TrackAfter);
  return { ...d, from, marker: first !== null && second !== null ? 2 : 1, bar, to: Math.max(from + 1, changes.mapPos(d.to, ends)) };
}

/** Whether tags in some words are whole pairs of inline elements, which a link can go round. */
function balanced(words: string): boolean {
  const open: string[] = [];
  for (const [, slash, name] of words.matchAll(/<(\/?)([a-zA-Z][\w-]*)[^>]*>/g)) {
    const tag = name!.toLowerCase();
    if (tag === "br" || tag === "img") continue;
    if (!INLINE.has(tag) || (slash && open.pop() !== tag)) return false;
    if (!slash) open.push(tag);
  }
  return open.length === 0;
}

const nameIn = (state: EditorState, d: Draft): string => state.sliceDoc(d.from + d.marker, d.bar ?? d.to);

/** Whether a draft is still one name and words of one line. Not so once another edit has put a tag in the name, or its brackets have closed on a link. */
export function stands(state: EditorState, d: Draft): boolean {
  const text = state.sliceDoc(d.from, d.to);
  if (!text.startsWith("[".repeat(d.marker)) || nameIn(state, d).includes("<") || (d.bar !== null && text[d.bar - d.from] !== "|")) return false;
  // a "[" typed before a whole link is no part of that link, though it reads as one of its name's letters
  const closed = state.field(modelField).elements.some((e) => e.tag === WIKI && e.from <= d.from && d.from < e.openTo && !e.attrs["name"]!.startsWith("["));
  return !closed && (d.bar === null || balanced(state.sliceDoc(d.bar + 1, d.to)));
}

/** The same draft in a text that starts `by` characters earlier, as the note does before a cell. */
export const shifted = (d: Draft | null, by: number): Draft | null => d && { ...d, from: d.from + by, bar: d.bar === null ? null : d.bar + by, to: d.to + by };

export const setDraft = StateEffect.define<Draft | null>();

/**
 * A draft for undo to give back, with its characters. The history moves what it keeps by changes
 * to the text as it is after the edit, where the draft may be gone and the text shorter: the
 * start is in one place in both, but where the edit put tags before the draft.
 */
interface Kept {
  draft: Draft;
  text: string;
  from: number;
}
const giveBack = StateEffect.define<Kept | null>({ map: (kept, changes) => kept && { ...kept, from: changes.mapPos(Math.min(kept.from, changes.length), 1) } });

/** Marks a step that leads to the characters of a draft that can be none now. */
const toLost = StateEffect.define<null>();

/** Whether an undo or redo put back a draft's characters where another hand has written across its ends, so that it can be none. Those of one typed at the caret are the writer's own, and stand as text. */
export const lost = (tr: Transaction): boolean =>
  tr.effects.some((e) => e.is(toLost) || (e.is(giveBack) && e.value && e.value.draft.origin.kind !== "typed" && !tr.state.field(draftField)));
const atLost = StateField.define<boolean>({
  create: () => false,
  // what mends the tags after such a step (heldPaired) leads nowhere else
  update: (was, tr) => (tr.docChanged && tr.annotation(Transaction.addToHistory) !== false ? lost(tr) : was),
});

/**
 * The words selected for a link were cut out of the formats they crossed. Where another hand has
 * changed those since, putting the words back can leave a tag with no partner: that tag goes.
 */
export function heldPaired(trs: readonly Transaction[]): readonly Transaction[] {
  const last = trs.at(-1);
  if (!last?.docChanged || !last.effects.some((e) => e.is(giveBack) || e.is(toLost))) return trs;
  const { startState, state, changes } = last;
  if (defects(state.sliceDoc()) <= defects(startState.sliceDoc())) return trs;
  const { from, to } = extent(changes).after;
  const [start, end] = [state.doc.lineAt(from).from, state.doc.lineAt(to).to];
  const gone = unpaired(state.sliceDoc(start, end)).map((tag) => ({ from: start + tag.from, to: start + tag.to }));
  return [...trs, state.update({ changes: gone, annotations: Transaction.addToHistory.of(false), filter: false })];
}

function toUndo({ docChanged, startState, state }: Transaction): StateEffect<unknown>[] {
  const draft = startState.field(draftField);
  if (docChanged && startState.field(atLost)) return [toLost.of(null)];
  if (!docChanged || draft === state.field(draftField)) return [];
  return [giveBack.of(draft && { draft, text: startState.sliceDoc(draft.from, draft.to), from: draft.from })];
}

/** The draft an undo gives back, where its characters are now. */
function given({ draft, text, from: at }: Kept, was: Draft | null, tr: Transaction): Draft | null {
  const { state, changes } = tr;
  const put = extent(changes).after;
  const find = (part: string): number => {
    const beside = state.sliceDoc(put.from, put.to).indexOf(part);
    return state.sliceDoc(at, at + part.length) === part ? at : beside < 0 ? -1 : put.from + beside;
  };
  const whole = find(text);
  if (whole >= 0) return shifted(draft, whole - draft.from);
  if (draft.bar === null) return null;
  // another hand has been in it since, and so it is what has become of the one in hand, or what the undo has put in
  const live = was && moved(was, changes, 1);
  const from = live ? live.from + live.marker - draft.marker : find(text.slice(0, draft.bar + 1 - draft.from));
  // the tags after a draft, which came with it, are opened there and so no part of its words
  const to = live ? live.to : put.to - /(?:<(?!\/)[^<>]*>)*$/.exec(state.sliceDoc(put.from, put.to))![0].length;
  const bar = from < 0 ? -1 : state.sliceDoc(from, to).indexOf("|");
  return bar < 0 ? null : { ...draft, from, to, bar: from + bar, origin: reworded(draft.origin, state.sliceDoc(from + bar + 1, to)) };
}

/** Where a draft came from, once another hand has changed the words in it: those are what it goes back to. */
function reworded(origin: Origin, words: string): Origin {
  if (origin.kind === "typed") return origin;
  if (origin.kind === "words") return { kind: "words", before: words, words, lead: "", tail: "" };
  // a [[Name]] goes on leading to that name
  const open = origin.open === WIKI ? `${WIKI}${origin.words}|` : origin.open;
  const before = open + words + origin.before.slice(origin.open.length + origin.words.length);
  return { ...origin, open, before, words, caret: Math.min(origin.caret, before.length) };
}

/** A draft with no claim to the tags put round it, once another hand has written between them and it, or changed them. */
function untagged(state: EditorState, d: Draft): Draft {
  const { origin } = d;
  if (origin.kind !== "words") return d;
  const stand = state.sliceDoc(Math.max(0, d.from - origin.lead.length), d.from) === origin.lead && state.sliceDoc(d.to, d.to + origin.tail.length) === origin.tail;
  return stand ? d : { ...d, origin: reworded(origin, origin.words) };
}

const wordsIn = (state: EditorState, d: Draft): string | null => (d.bar === null ? null : state.sliceDoc(d.bar + 1, d.to));

/** The draft after a change that says nothing of it. A name that is not what it was has nothing chosen for it yet. */
function follow(was: Draft, tr: Transaction): Draft | null {
  if (tr.effects.some((e) => e.is(notesChanged))) {
    const row = rowsOf(tr.startState)[highlighted(tr.startState)];
    return row ? { ...was, pick: rowKey(row) } : was;
  }
  if (!tr.docChanged) return was;
  const outside = tr.annotation(Transaction.addToHistory) === false;
  const next = moved(was, tr.changes, outside ? -1 : 1);
  if (!next) return null;
  // a name another hand has written in is no name to look for, and to take one would lose what it wrote
  if (nameIn(tr.state, next) !== nameIn(tr.startState, was)) return outside ? null : { ...next, chosen: null, pick: null };
  const words = wordsIn(tr.state, next);
  return outside && words !== null && words !== wordsIn(tr.startState, was) ? { ...next, origin: reworded(was.origin, words) } : next;
}

export const draftField = StateField.define<Draft | null>({
  create: () => null,
  update(was, tr) {
    // undoing several edits at once brings one effect for each, the earliest last
    const [said, kept] = [tr.effects.filter((e) => e.is(setDraft)).at(-1), tr.effects.filter((e) => e.is(giveBack)).at(-1)];
    const next = kept ? kept.value && given(kept.value, was, tr) : said ? said.value : was && follow(was, tr);
    if (!next || !tr.state.field(modelField, false)) return null;
    if (!tr.docChanged) return next;
    return stands(tr.state, next) ? untagged(tr.state, next) : null;
  },
});

export interface Reading {
  draft: Draft;
  nameFrom: number;
  nameTo: number;
  /** The name as the file has it, and as it reads. */
  source: string;
  name: string;
  /** The words, as the file has them. */
  words: string;
  part: "name" | "words" | "outside";
}

/** The draft as the text and the caret have it now. */
export function readDraft(state: EditorState): Reading | null {
  const draft = state.field(draftField, false);
  if (!draft) return null;
  const nameFrom = draft.from + draft.marker;
  const nameTo = draft.bar ?? draft.to;
  const { from, to, head } = state.selection.main;
  const inside = from >= nameFrom && to <= draft.to;
  const source = state.sliceDoc(nameFrom, nameTo);
  return {
    draft, nameFrom, nameTo, source, name: textOf(source),
    words: wordsIn(state, draft) ?? "",
    part: !inside ? "outside" : head <= nameTo ? "name" : "words",
  };
}

// ---- where it leads ----------------------------------------------------------------------

/** How many notes are offered before anything is typed. */
const RECENT = 8;

const noteNamed = (host: NoteHost, name: string): Row | null => {
  const note = host.noteNamed(name);
  return note && { kind: "note", note };
};

/** As noteNamed, for the list: it offers no unlisted page, by its whole name either. */
const offeredNamed = (host: NoteHost, name: string): Row | null => {
  const row = noteNamed(host, name);
  return row?.kind === "note" && row.note.unlisted ? null : row;
};

/** The row for exactly what was typed: the note of that name, or none yet. */
export const rowNamed = (state: EditorState, name: string): Row => noteNamed(state.facet(noteHost), name) ?? { kind: "none", name };

/** A row chosen a while ago: its note may have gone since, or come. */
function now(host: NoteHost, row: Row): Row {
  if (row.kind === "note") return host.noteAt(row.note.href) ? row : { kind: "none", name: row.note.title };
  return (row.kind === "none" && offeredNamed(host, row.name)) || row;
}

function listFor(host: NoteHost, { draft, name }: Reading): Row[] {
  // the first "]" of a "]]" is not part of the name
  const typed = (draft.marker === 2 ? name.replace(/\]$/, "") : name).trim();
  const notes = host.suggestNotes(typed).map((note): Row => ({ kind: "note", note }));
  if (!typed) return [...(draft.origin.kind === "link" ? [{ kind: "unlink" } as const] : []), ...notes.slice(0, RECENT)];
  const named = offeredNamed(host, typed);
  const address = addressOf(typed);
  const chosen = draft.chosen && now(host, draft.chosen.row);
  // the first of each: what the name was completed from, a web page, the note of exactly that name
  const first = [chosen, address && ({ kind: "web", ...address } as const)].filter((row) => row !== null);
  const rest = named && !notes.some((row) => rowKey(row) === rowKey(named)) ? [named, ...notes] : notes;
  const rows = [...first, ...rest, ...(named ? [] : [{ kind: "none", name: typed } as const])];
  const keys = rows.map(rowKey);
  return rows.filter((_row, i) => keys.indexOf(keys[i]!) === i);
}

const listed = new WeakMap<EditorState, Row[]>();

/** The rows for what is typed, best first. */
export function rowsOf(state: EditorState): Row[] {
  let rows = listed.get(state);
  if (!rows) {
    const reading = readDraft(state);
    listed.set(state, (rows = reading ? listFor(state.facet(noteHost), reading) : []));
  }
  return rows;
}

/** Which row is highlighted: the first, unless the writer has moved. */
export const highlighted = (state: EditorState): number =>
  Math.max(0, rowsOf(state).findIndex((row) => rowKey(row) === state.field(draftField)?.pick));

/** What the draft leads to: in the name the highlighted row, and after it what was chosen. */
export function leadsTo(state: EditorState, { draft, part }: Reading): Row | null {
  if (part !== "name" && draft.chosen) return now(state.facet(noteHost), draft.chosen.row);
  return rowsOf(state)[highlighted(state)] ?? null;
}

/** The name a row completes to. */
export const nameOf = (row: Row): string =>
  row.kind === "note" ? row.note.title : row.kind === "web" ? row.href : row.kind === "none" ? row.name : "";

/** The words a link shows when none were given. */
export const wordsFor = (row: Row): string =>
  row.kind === "note" ? (row.note.alias ?? plainName(row.note.title)) : row.kind === "web" ? row.shown : plainName(nameOf(row));

/** A row as a sentence says it. */
export const describe = (row: Row): string =>
  row.kind === "note" ? row.note.title : row.kind === "web" ? row.shown : row.kind === "none" ? `${row.name}, no note yet` : "nothing: the link goes, the words stay";

export const drafts: Extension = [
  draftField,
  atLost,
  // undo gives back the draft along with its characters
  invertedEffects.of(toUndo),
];
