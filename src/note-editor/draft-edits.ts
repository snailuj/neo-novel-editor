// What each key and each typed character does to a link being typed (draft.ts), as the edit it
// makes. The rules are a table of states and events; the tests hold each cell of it by name.

import { isolateHistory } from '@codemirror/commands';
import { StateEffect, StateField, type EditorState, type TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { placeOf } from './cell-state.ts';
import { describe, draftField, leadsTo, nameOf, readDraft, rowKey, rowNamed, setDraft, stands, wordsFor, type Draft, type Origin, type Reading, type Row } from './draft.ts';
import { insertText } from './edits.ts';
import { noteHost } from './host.ts';
import { closeTag, escapeAttr, escapeText, openTag, openWithoutId } from './markup.ts';
import { pendingWrap, wholeNames } from './marks.ts';
import { held, typedInBrackets } from './mend.ts';
import { INLINE, parseCell, type Elem, type Model, type Range, type Run } from './model.ts';
import { addressOf } from './names.ts';
import { Patch } from './patch.ts';
import { textOf } from './render.ts';
import { modelField, pending, trusted } from './state.ts';
import { isLink, nextUnit, openAt, runAfter, runAt, runBefore, snap } from './units.ts';
import { readsAs, WIKI } from './wiki.ts';

const ends = setDraft.of(null);
/** A step of its own, so that one undo takes back just this. */
const step = (userEvent: string): TransactionSpec => ({ userEvent, scrollIntoView: true, annotations: [trusted.of(true), isolateHistory.of("full")] });

/** Puts some source where the draft is, and ends it. The caret goes `caret` characters into that, or selects from there on. */
function replace({ draft }: Reading, insert: string, caret: number, head = caret, { lead, tail } = { lead: "", tail: "" }): TransactionSpec {
  const from = draft.from - lead.length;
  return { ...step("input.complete"), changes: { from, to: draft.to + tail.length, insert }, selection: { anchor: from + caret, head: from + head }, effects: ends };
}

// ---- finishing and leaving ---------------------------------------------------------------

/** Whether there is anything to see in some words, a picture included. */
const seen = (words: string): boolean =>
  textOf(words.replace(/<\/?([a-zA-Z][\w-]*)[^>]*>/g, (_tag, name: string) => (INLINE.has(name.toLowerCase()) ? "" : "*"))).trim() !== "";

const typedLink = (name: string, words: string): string => (words === name ? `[[${name}]]` : `[[${name}|${words}]]`);

/** The link's source: as it was, but for its words, when it still leads where it did. */
function markup(origin: Origin, row: Row, words: string): string {
  const was = origin.kind === "link" ? origin : null;
  if (was && was.key === rowKey(row)) {
    if (was.href) return `${was.open}${words}</a>`;
    // the name in the brackets, with the heading it goes on to
    return typedLink(was.open === WIKI ? was.words : was.open.slice(WIKI.length, -1), words);
  }
  if (row.kind === "none") return typedLink(escapeText(row.name), words);
  const href = `href="${escapeAttr(row.kind === "note" ? row.note.href : row.kind === "web" ? row.href : "")}"`;
  return `${was?.href ? was.open.slice(0, was.href.from) + href + was.open.slice(was.href.to) : `<a ${href}>`}${words}</a>`;
}

/** Whether a typed link reads as one where an edit puts it, here and in the reading view: to its name, and with all of its words. */
function holds(state: EditorState, changes: TransactionSpec["changes"], at: Range, name: string): boolean {
  const next = state.update({ changes, filter: false }).state;
  // the note itself does not read the words in a table's cell
  const cell = placeOf(next, at.from, at.to);
  const model = cell ? parseCell(next.sliceDoc(cell.from, cell.to)) : next.field(modelField);
  const [from, to] = [at.from - (cell?.from ?? 0), at.to - (cell?.from ?? 0)];
  const link = model.elements.find((e) => e.tag === WIKI && e.from === from && e.to === to && e.attrs["name"] === name);
  const run = link && runAt(model, from);
  if (!run) return false;
  const text = (a: number, b: number) => textOf(model.source.slice(a, b));
  return readsAs(text(run.from, run.to), text(run.from, from).length, text(from, to), name);
}

/** The finished link in place of the draft, with the caret after it. Null where nothing is chosen, or where it could not be read as that link. */
export function finish(state: EditorState, r: Reading, row = leadsTo(state, r)): TransactionSpec | null {
  if (!row) return null;
  const { origin } = r.draft;
  if (row.kind === "unlink") return replace(r, r.words, r.words.length);
  if (origin.kind === "link" && origin.key === rowKey(row) && r.words === origin.words) return replace(r, origin.before, origin.before.length);
  // spaces at either end of the words belong to the sentence
  const [, before, given, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(r.words)!;
  const link = markup(origin, row, seen(given!) ? given! : escapeText(wordsFor(row)));
  const text = before + link + after;
  const spec = replace(r, text, text.length);
  const from = r.draft.from + before!.length;
  return link.startsWith("<") || holds(state, spec.changes, { from, to: from + link.length }, nameOf(row).replace(/[#^].*$/, "").trim()) ? spec : null;
}

const refuse = StateEffect.define<string>();

/** Why the draft could not be finished, until the writer does something else. */
export const whyNot = StateField.define<string>({
  create: () => "",
  update(was, tr) {
    for (const effect of tr.effects) if (effect.is(refuse)) return effect.value;
    return tr.docChanged || tr.selection || tr.startState.field(draftField) !== tr.state.field(draftField) ? "" : was;
  },
});

function reason(state: EditorState, { words, draft }: Reading): string {
  const sign = ["]", "[["].find((s) => textOf(words).includes(s));
  if (sign) return `The words of a link to a note not written yet cannot have a "${sign}" in them. Take it out, or choose a note there is.`;
  const [, before] = /([![])(?:<[^<>]*>)*$/.exec(state.sliceDoc(state.doc.lineAt(draft.from).from, draft.from)) ?? [];
  return before
    ? `A link to a note not written yet cannot come straight after a "${before}". Put a space before the link, or choose a note there is.`
    : "This would not read as a link here. Choose a note there is.";
}

/** The same as a writer asks for it, who is told why when it cannot be had: the draft stays as it is then. */
export function finishAsked(state: EditorState, r: Reading, row = leadsTo(state, r)): TransactionSpec | null {
  const spec = finish(state, r, row);
  return row && !spec ? { effects: refuse.of(reason(state, r)) } : spec;
}

/** Selected words and a finished link go back as they were; what was typed stays, without its signs. */
export function cancel(r: Reading): TransactionSpec {
  const { origin } = r.draft;
  if (origin.kind === "words") return replace(r, origin.before, 0, origin.before.length, origin);
  return origin.kind === "link" ? replace(r, origin.before, origin.caret) : dropSigns(r);
}

/** Leaves the words as text, or the name when there are none. */
export function dropSigns(r: Reading): TransactionSpec {
  const { origin } = r.draft;
  if (origin.kind === "words" && r.words === origin.words) return replace(r, origin.before, origin.before.length, undefined, origin);
  const kept = seen(r.words) ? r.words : r.source;
  return replace(r, kept, kept.length);
}

/**
 * The caret has gone elsewhere, or goes to one `side` now. A link whose note was taken is
 * finished; otherwise nothing the writer had before is lost, and what was typed stays as it is.
 */
export function leave(state: EditorState, r: Reading, side?: -1 | 1): TransactionSpec {
  const { origin, chosen } = r.draft;
  const done = chosen?.taken ? finish(state, { ...r, part: "words" }) : null;
  const spec = done ?? (origin.kind === "typed" ? { effects: ends } : chosen?.taken && origin.kind === "words" ? dropSigns(r) : cancel(r));
  if (!spec.changes) return spec;
  const { from, insert } = spec.changes as { from: number; insert: string };
  return { ...spec, scrollIntoView: !!side, selection: side && { anchor: side < 0 ? from : from + insert.length } };
}

/** The note as it would be if the draft were left now. */
export function settledDoc(state: EditorState): string {
  const reading = readDraft(state);
  const { changes } = reading ? leave(state, reading) : {};
  return (changes ? state.changes(changes).apply(state.doc) : state.doc).toString();
}

/**
 * Completes the name in the draft from a row. The caret goes to the end of the `name`; or of
 * the words, with a "|" put before them if there is none; or it is in the words and stays.
 */
export function take(state: EditorState, r: Reading, to: "name" | "words" | "stay"): TransactionSpec | null {
  const row = leadsTo(state, { ...r, part: "name" });
  if (!row) return null;
  const { bar, chosen, from, marker } = r.draft;
  const name = escapeText(nameOf(row));
  const sign = bar === null && to === "words" ? "|" : "";
  const nameTo = from + marker + name.length;
  const draft: Draft = {
    ...r.draft,
    bar: bar === null && !sign ? null : nameTo,
    to: r.draft.to + name.length - r.source.length + sign.length,
    chosen: { row, taken: to !== "name" || (!!chosen?.taken && rowKey(chosen.row) === rowKey(row)) },
    pick: null,
  };
  return {
    ...step("input.complete"),
    ...(name + sign !== r.source && { changes: { from: r.nameFrom, to: r.nameTo, insert: name + sign } }),
    ...(to !== "stay" && { selection: { anchor: to === "name" ? nameTo : draft.to } }),
    effects: [setDraft.of(draft), ...(to === "words" ? [EditorView.announce.of(`Leads to ${describe(row)}`)] : [])],
  };
}

// ---- opening one -------------------------------------------------------------------------

/** The link with both ends of the selection in it. The edge of a link is outside it, but for one with a single letter, which has no inside. */
export function currentLink(state: EditorState): Elem | null {
  const model = state.field(modelField, false);
  const { from, to, empty } = state.selection.main;
  const run = model && runAt(model, from);
  // while a link's end is being mended the caret is as good as after it
  if (!model || !run || state.field(held, false)) return null;
  const link = run.inlines.findLast((e) => isLink(e) && e.from <= from && to <= e.to);
  if (!link || !empty || (from > link.openTo && from < link.closeFrom)) return link ?? null;
  const first = nextUnit(model, run, link.openTo);
  const second = first && nextUnit(model, run, first.to);
  return first && first.from < link.closeFrom && !(second && second.from < link.closeFrom) ? link : null;
}

/** Whether the text at a place is code, which holds no links. */
export const inCode = (model: Model, pos: number): boolean => {
  const run = runAt(model, pos);
  return !!run && (run.pre || openAt(run, pos).some((e) => ["code", "kbd", "samp"].includes(e.tag)));
};

const FRESH = { marker: 1, chosen: null, pick: null } as const;

function openAtCaret(state: EditorState, { from, to }: Range): TransactionSpec | null {
  const model = state.field(modelField);
  if (inCode(model, from)) return null;
  const { changes, cursor } = insertText(model, from, to, "[", pendingWrap(model, from, state.field(pending)));
  return {
    changes, selection: { anchor: cursor }, userEvent: "input.type", scrollIntoView: true,
    effects: setDraft.of({ ...FRESH, from: cursor - 1, to: cursor, bar: null, origin: { kind: "typed" } }),
    // what is typed next is undone with the bracket, and what came before it is not
    annotations: [trusted.of(true), isolateHistory.of("before")],
  };
}

const sees = (model: Model, run: Run, from: number, to: number): boolean => {
  const unit = nextUnit(model, run, from);
  return !!unit && unit.from < to;
};

/** Words of one paragraph, cut out so that a draft can stand there, with the tags that go round it. */
interface Cut extends Range {
  words: string;
  lead: string;
  tail: string;
}

/** The elements a place is in and another is not. */
const crossed = (run: Run, pos: number, other: number): Elem[] => openAt(run, pos).filter((e) => other < e.openTo || other > e.closeFrom);

/** One end of a selection, out of each element that has nothing to see between it and that element's end. */
function steppedOut(model: Model, run: Run, end: number, other: number): number {
  return crossed(run, end, other).reduceRight((at, e) => (!sees(model, run, e.openTo, at) ? e.from : !sees(model, run, at, e.closeFrom) ? e.to : at), end);
}

/** Some of a paragraph with no link in it, but for the words. */
function unlinked(model: Model, run: Run, { from, to }: Range): string {
  const flat = new Patch(model.source);
  for (const e of run.inlines.filter(isLink)) {
    if (e.from >= from && e.openTo <= to) flat.delete(e.from, e.openTo);
    if (e.closeFrom >= from && e.to <= to) flat.delete(e.closeFrom, e.to);
  }
  return flat.remaining(from, to);
}

/** The one paragraph that a selection takes words of. An end can lie between paragraphs, as one of three clicks does. */
function onlyRun(model: Model, { from, to }: Range): Run | null {
  const first = runAt(model, from) ?? runAfter(model, from);
  const last = runAt(model, to) ?? runBefore(model, to);
  return first && first === last ? first : null;
}

/** Selected words made whole, with no link left in them, or null when no link can go round them. */
function cutOut(model: Model, range: Range): Cut | null {
  const run = onlyRun(model, range);
  if (!run) return null;
  const [a, b] = [Math.max(range.from, run.from), Math.min(range.to, run.to)];
  if (inCode(model, a) && inCode(model, b)) return null;
  let [from, to] = wholeNames(run, snap(model, a, -1), snap(model, b, 1));
  if (!sees(model, run, from, to)) return null;
  from = steppedOut(model, run, from, to);
  to = steppedOut(model, run, to, from);
  const [before, after] = [crossed(run, from, to), crossed(run, to, from)];
  const opened = (list: Elem[]) => list.map((e) => openWithoutId(model, e)).join("");
  const closed = (list: Elem[]) => list.map(closeTag).reverse().join("");
  const kept = (list: Elem[]) => list.filter((e) => !isLink(e));
  return { from, to, words: opened(kept(before)) + unlinked(model, run, { from, to }) + closed(kept(after)), lead: closed(before), tail: opened(after) };
}

/** Text on one line, with `by` for each of the signs that no name can hold. */
const asName = (text: string, by: string): string => text.replace(/[[\]|]/g, by).replace(/\s+/g, " ").trim();

/** Opens a draft round selected words, which are also the name it looks for first. */
function openOnWords(state: EditorState, range: Range): TransactionSpec | null {
  const model = state.field(modelField);
  const cut = cutOut(model, range);
  if (!cut) return null;
  const { words, lead, tail } = cut;
  const origin: Origin = { kind: "words", before: model.source.slice(cut.from, cut.to), words, lead, tail };
  return draftOver(cut, escapeText(asName(textOf(words), " ")), words, { ...FRESH, origin }, lead, tail);
}

/** Puts a draft with a name and words in place of some source, and selects the name. */
function draftOver(at: Range, name: string, words: string, draft: Pick<Draft, "marker" | "chosen" | "pick" | "origin">, lead = "", tail = ""): TransactionSpec {
  const from = at.from + lead.length;
  const bar = from + 1 + name.length;
  return {
    ...step("input.complete"),
    changes: { from: at.from, to: at.to, insert: `${lead}[${name}|${words}${tail}` },
    selection: { anchor: from + 1, head: bar },
    effects: setDraft.of({ ...draft, from, bar, to: bar + 1 + words.length }),
  };
}

/** A finished link as a draft again. */
export function reopen(state: EditorState, link: Elem): TransactionSpec {
  const model = state.field(modelField);
  const { source } = model;
  const row = rowOf(state, link);
  const at = link.attrRanges["href"];
  const origin: Origin = {
    kind: "link", before: source.slice(link.from, link.to), words: source.slice(link.openTo, link.closeFrom), open: openTag(model, link),
    href: at ? { from: at.from - link.from, to: at.to - link.from } : null, key: rowKey(row),
    caret: Math.min(Math.max(state.selection.main.head, link.from), link.to) - link.from,
  };
  return draftOver(link, escapeText(nameOf(row)), origin.words, { ...FRESH, chosen: { row, taken: true }, origin });
}

/** Where a finished link leads. */
export function rowOf(state: EditorState, link: Elem): Row {
  if (link.tag === WIKI) return rowNamed(state, link.attrs["name"]!);
  const host = state.facet(noteHost);
  const href = link.attrs["href"] ?? "";
  const note = host.noteAt(href);
  if (note) return { kind: "note", note };
  if (host.linkExists(href)) return { kind: "web", href, shown: addressOf(href)?.shown ?? href };
  const file = href.replace(/#.*$/, "").replace(/^.*\//, "").replace(/\.(?:html|md)$/i, "");
  try {
    return { kind: "none", name: decodeURIComponent(file) };
  } catch {
    // a stray "%" is the name's own
    return { kind: "none", name: file };
  }
}

/** A "[" typed over a range, or the link command there: a draft at the caret, round the words, or from the link they are in. Null where no link can be. */
export function open(state: EditorState, range: Range, typed: boolean): TransactionSpec | null {
  const link = currentLink(state);
  const { from, to, empty } = state.selection.main;
  if (link && (!typed || !empty)) return reopen(state, link);
  if (link && from > link.openTo && to < link.closeFrom) return null;
  return empty ? openAtCaret(state, range) : openOnWords(state, range);
}

// ---- typing in one -----------------------------------------------------------------------

const setSpare = StateEffect.define<number | null>();

/** Where a "]" is dropped: behind a link that one "]" finished and two were due. */
export const spareBracket = StateField.define<number | null>({
  create: () => null,
  update(at, tr) {
    for (const effect of tr.effects) if (effect.is(setSpare)) return effect.value;
    return tr.docChanged || tr.selection ? null : at;
  },
});

/** The character goes in as any would, and the draft's characters are plain text from then on. */
export const CLOSES = Symbol("closes the draft");
type Typed = TransactionSpec | readonly TransactionSpec[] | typeof CLOSES;
const NOTHING: Typed = [];

/** "]" where it finishes the draft at once. */
function finishAtOnce(state: EditorState, r: Reading): Typed {
  const spec = finishAsked(state, r);
  if (!spec?.changes || r.draft.marker === 1) return spec ?? NOTHING;
  return { ...spec, effects: [ends, setSpare.of((spec.selection as { anchor: number }).anchor)] };
}

function closing(state: EditorState, r: Reading, at: number): Typed | null {
  const { draft, name } = r;
  if (draft.bar !== null || draft.origin.kind !== "typed") return finishAtOnce(state, r);
  const typed = name.replace(/\]$/, "").trim();
  if (draft.marker === 1 || !typed || at !== r.nameTo) return CLOSES;
  return name.endsWith("]") ? (finishAsked(state, r, rowNamed(state, typed)) ?? NOTHING) : null;
}

/** A second bracket straight after the first belongs to it. At a third, the first is left as a plain character. None goes before words that would close it. */
function anotherBracket(state: EditorState, { draft }: Reading): Typed {
  const { from, to, bar, marker, origin } = draft;
  const next: Draft = { ...draft, marker: 2, from: from + marker - 1, bar: bar === null ? null : bar + 1, to: to + 1 };
  const at = marker === 2 && origin.kind === "words" ? from - origin.lead.length : from;
  const changes = { from: at, insert: "[" };
  if (origin.kind !== "typed" && !stands(state.update({ changes, filter: false }).state, next)) return NOTHING;
  return { changes, effects: setDraft.of(next), userEvent: "input.type", annotations: trusted.of(true) };
}

function typedInName(state: EditorState, r: Reading, { from, to }: Range, text: string): Typed | null {
  const mine = r.draft.origin.kind === "typed";
  const over = from === r.nameFrom && to === r.nameTo;
  // characters typed can go back to being only that; words and links that were there cannot
  const closes = mine ? CLOSES : NOTHING;
  switch (text) {
    case "|": return take(state, r, "words") ?? closes;
    case "]": return closing(state, r, from);
    case " ": if (over) return closes; break;
    // no name holds a "[", so what came before was an aside, and the link starts here
    case "[": return over ? anotherBracket(state, r) : mine ? openAtCaret(state, { from, to }) : NOTHING;
  }
  return mine && r.draft.marker === 2 && r.name.endsWith("]") && from === r.nameTo ? CLOSES : null;
}

/** What typing something over a range does where there is no draft: a "[" starts one. */
function typedInText(state: EditorState, range: Range, text: string): Typed | null {
  const { from, to } = range;
  if (text === "]" && from === to && state.field(spareBracket) === from) return { effects: setSpare.of(null) };
  const { main } = state.selection;
  return text === "[" && from >= main.from && to <= main.to && !typedInBrackets(state) ? open(state, range, true) : null;
}

/** What typing something over a range does to a draft, or how it starts one. Null when it only goes in the text. */
export function typing(state: EditorState, range: Range, text: string): Typed | null {
  const r = readDraft(state);
  const { from, to } = range;
  if (!r) return typedInText(state, range, text);
  if (from < r.nameFrom || to > r.draft.to) return null;
  if (text === "\n") return finishAsked(state, r) ?? NOTHING;
  if (to <= r.nameTo) return typedInName(state, r, range, text);
  return text === "]" && from > r.nameTo ? finishAtOnce(state, r) : null;
}

/** Pasted text as it goes in a draft: one line, in the name none of the signs it cannot hold, and in the words behind a "[[" none that would close it. Null when it goes nowhere in one. */
export function pastedInto(state: EditorState, text: string): string | null {
  const r = readDraft(state);
  if (!r || r.part === "outside") return null;
  if (r.part === "name") return escapeText(asName(text, ""));
  const words = escapeText(text.replace(/\s+/g, " "));
  return r.draft.marker === 2 ? words.replaceAll("]", "&#93;") : words;
}
