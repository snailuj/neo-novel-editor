// Text an input method composes: accents, Chinese or Japanese, a phone keyboard's words. The
// browser rewrites it many times before it is done, and starts again beside what it wrote if
// the text or what is drawn round it is moved meanwhile. So beside a link the text is given a
// place of its own as it starts, on the side of the link where it belongs for as long as it
// runs; from then on it is let be; and what it means for the link is settled once, at its end.

import { Prec, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { chain, moved } from './chain.ts';
import { typing } from './draft-edits.ts';
import { draftField, setDraft } from './draft.ts';
import { deleteRange, insertText, type Edit } from './edits.ts';
import { held, setHeld, textAt } from './mend.ts';
import type { Elem, Model, Range, Run } from './model.ts';
import { applyChanges, difference } from './patch.ts';
import { PHONE } from './phone.ts';
import { decodeEntity } from './render.ts';
import { composed, inSource, modelField, pending, setComposed, trusted, type Stood } from './state.ts';
import { isLink, linkEdge, nextUnit, openAt, prevUnit, runAt, sameSpot } from './units.ts';

/**
 * Text as it is written while it is composed. An "&" is let be, since drawn in place of its
 * reference it would be a thing apart from the letters beside it. A "<" could start a tag.
 */
const asComposed = (text: string): string => text.replace(/\r/g, "").replace(/</g, "&lt;");
const asRead = (source: string): string => source.replace(/&lt;/g, "<");

/** One more change to text whose meaning for a link beside it is settled at its end. */
export function unsettled(from: number, to: number, text: string): Edit {
  const insert = asComposed(text);
  return { changes: [{ from, to, insert }], cursor: from + insert.length };
}

/** What the browser is about to compose over. A phone keyboard picks a word without the editor being told. */
function pickedBy(view: EditorView): Range {
  const { from, to } = view.state.selection.main;
  const picked = view.contentDOM.ownerDocument.getSelection();
  if (from !== to || !picked?.anchorNode || !picked.focusNode || picked.isCollapsed) return { from, to };
  if (!view.contentDOM.contains(picked.anchorNode) || !view.contentDOM.contains(picked.focusNode)) return { from, to };
  const a = view.posAtDOM(picked.anchorNode, picked.anchorOffset);
  const b = view.posAtDOM(picked.focusNode, picked.focusOffset);
  return { from: Math.min(a, b), to: Math.max(a, b) };
}

/** True when a link is in a stretch of a run, or nothing can be seen between them. */
const besideLink = (model: Model, run: Run, from: number, to: number): boolean =>
  run.inlines.some((e) => isLink(e) && ((e.from < to && from < e.to) || sameSpot(model, e.to, from) || sameSpot(model, e.from, to)));

interface Cleared {
  edit: Edit;
  /** Where the text goes: at `edit.cursor`, or over one character left in a link or format. */
  place: Range;
  words: Range;
  /** True when those are all the words of a link. */
  all: boolean;
}

/**
 * The deletion of what is to be composed over, when a link is in it or beside it. Left to it,
 * the browser puts the text in what remains of the first word, which may be the wrong side of
 * the link. All the words of a link or format cannot go without it, so one character of them stays.
 */
function clearFirst(model: Model, picked: Range): Cleared | null {
  const run = runAt(model, picked.from);
  if (!run || picked.to > run.to) return null;
  const from = nextUnit(model, run, picked.from)?.from ?? run.to;
  const to = prevUnit(model, run, picked.to)?.to ?? run.from;
  if (to <= from || !besideLink(model, run, from, to)) return null;
  const words = { from, to };
  const lastOf = (e: Elem) => prevUnit(model, run, e.closeFrom)!;
  const whole = openAt(run, from).filter((e) => from < e.closeFrom && sameSpot(model, e.openTo, from) && lastOf(e).to <= to);
  const kept = whole.find(isLink) ?? whole[0];
  if (!kept) {
    const edit = deleteRange(model, from, to);
    return { edit, place: { from: edit.cursor, to: edit.cursor }, words, all: false };
  }
  const last = lastOf(kept);
  const after = deleteRange(model, last.to, to);
  const edit = chain(model, after, deleteRange(model.read(applyChanges(model.source, after.changes)), from, last.from));
  const at = moved(model, edit, last.from, 1);
  return { edit, place: { from: at, to: at + last.to - last.from }, words, all: isLink(kept) };
}

/** Gives text composed at the caret its place, when that is beside a link. */
function startAt(view: EditorView, model: Model, at: Range): void {
  const run = runAt(model, at.from);
  // Formats waiting to be typed are put round the first letter, as when it is typed.
  if (!run || view.state.field(pending).length || !besideLink(model, run, at.from, at.to)) return;
  const stood: Stood = { ...at, source: "", words: { from: 0, to: 0 }, hold: view.state.field(held) };
  view.dispatch({ effects: setComposed.of({ ...at, stood }) });
}

/** Clears the way for text composed over other text, when a link is in that or beside it. */
function startOver(view: EditorView, model: Model, picked: Range): void {
  const cleared = clearFirst(model, picked);
  if (!cleared) return;
  const { edit, place, words, all } = cleared;
  // What a writer selects and what is being put right is replaced in the link, whatever it becomes.
  const hold = view.state.field(held) ?? (view.state.selection.main.empty ? null : { all });
  const from = Math.min(words.from, ...edit.changes.map((c) => c.from));
  const to = Math.max(words.to, ...edit.changes.map((c) => c.to));
  const stood: Stood = {
    from, to: moved(model, edit, to, 1), source: model.source.slice(from, to), words: { from: words.from - from, to: words.to - from }, hold,
  };
  view.dispatch({
    changes: edit.changes,
    selection: { anchor: place.from, head: place.to },
    effects: setComposed.of({ ...place, stood }),
    userEvent: "delete.backward",
    annotations: trusted.of(true),
  });
}

function onStart(view: EditorView): void {
  const { state } = view;
  if (state.readOnly || inSource(state)) return;
  const was = state.field(composed);
  const picked = pickedBy(view);
  // One word straight after another leaves no time to settle the first: they are settled as one.
  if (was?.stood && was.from <= picked.from && picked.to <= was.to) return;
  const start = picked.from === picked.to ? startAt : startOver;
  start(view, state.field(modelField), picked);
}

/** One thing the eye sees, and what it reads as. */
interface Sign extends Range {
  text: string;
}

function signsIn(model: Model, run: Run, { from, to }: Range): Sign[] {
  const out: Sign[] = [];
  for (let unit = nextUnit(model, run, from); unit && unit.from < to; unit = nextUnit(model, run, unit.to)) {
    const source = model.source.slice(unit.from, unit.to);
    out.push({ ...unit, text: /^&.+;$/.test(source) ? decodeEntity(source) : run.pre ? source : source.replace(/^\s*\n\s*$/, " ") });
  }
  return out;
}

const wordsOf = (signs: readonly Sign[]): string => signs.map((s) => s.text).join("");

/** How many signs `text` starts with and how many more it ends with, and what is between those. */
function compare(signs: readonly Sign[], text: string): { lead: number; tail: number; middle: string } {
  let [lead, tail, from, to] = [0, 0, 0, text.length];
  while (lead < signs.length && text.startsWith(signs[lead]!.text, from)) from += signs[lead++]!.text.length;
  while (lead + tail < signs.length && text.slice(from, to).endsWith(signs.at(-1 - tail)!.text)) to -= signs.at(-1 - tail++)!.text.length;
  return { lead, tail, middle: text.slice(from, to) };
}

/**
 * Text put over signs, or at `at` when there are none. Only the signs that differ are replaced,
 * in the formats the first of them has, so that the others keep their bytes.
 */
function putOver(model: Model, signs: readonly Sign[], at: number, text: string): Edit {
  const { lead, tail, middle } = compare(signs, text);
  const [first, last] = [signs[lead], signs.at(-1 - tail)];
  const end = signs[lead - 1]?.to ?? first?.from ?? at;
  const edit = lead + tail < signs.length ? insertText(model, first!.from, last!.to, middle) : textAt(end, end, middle);
  return tail ? { ...edit, cursor: moved(model, edit, signs.at(-1)!.to, 1) } : edit;
}

/** The text put over the first `count` of some signs, or at `at` when that is none, and the others deleted. */
function replaced(model: Model, signs: readonly Sign[], count: number, at: number, text: string): Edit {
  const others = signs.slice(count);
  const put = (now: Model) => putOver(now, signs.slice(0, count), at, text);
  if (!others[0]) return put(model);
  const cleared = deleteRange(model, others[0].from, others.at(-1)!.to);
  return chain(model, cleared, put(model.read(applyChanges(model.source, cleared.changes))));
}

/** True when a link has its place and its ends after an edit. */
function stands(model: Model, link: Elem, edit: Edit): boolean {
  const to = moved(model, edit, link.to, -1);
  return model.read(applyChanges(model.source, edit.changes)).elements.some((e) => e.from === link.from && e.openTo === link.openTo && e.to === to);
}

const linkOf = (run: Run, { from }: Range): Elem | null => run.inlines.find((e) => isLink(e) && e.openTo <= from && from < e.closeFrom) ?? null;

/** How many of some signs are in one link, or in none, before the first that is not. */
function countIn(run: Run, signs: readonly Sign[], link: Elem | null): number {
  const other = signs.findIndex((s) => linkOf(run, s) !== link);
  return other < 0 ? signs.length : other;
}

/** What the text does to the words it was composed over: it goes whole to where they start, in a link or out of it. */
function kept(model: Model, run: Run, words: Range, hold: Stood["hold"], text: string): Edit {
  const signs = signsIn(model, run, words);
  if (signs[0] && wordsOf(signs) === text) return { changes: [], cursor: signs.at(-1)!.to };
  const own = signs[0] ? linkOf(run, signs[0]) : null;
  const count = countIn(run, signs, own);
  const home = signs.slice(0, count);
  const edge = own || hold ? linkEdge(model, home.at(-1)?.to ?? words.from) : null;
  const link = edge?.end ? edge.link : null;
  const beyond = (rest: string) => {
    const others = signs.slice(count);
    return replaced(model, others, countIn(run, others, null), link!.to, rest);
  };
  // Letters only added to the link's last word are typed after the link.
  if (link && !hold && text.startsWith(wordsOf(home))) return beyond(text.slice(wordsOf(home).length));
  const edit = replaced(model, signs, count, words.from, text);
  if (!link || stands(model, link, edit)) return edit;
  // What broke the link's brackets, or left it no words, cannot be in it.
  const after = beyond(text);
  if (!home[0]) return after;
  const next = model.read(applyChanges(model.source, after.changes));
  const cleared = deleteRange(next, home[0].from, home.at(-1)!.to);
  return { ...chain(model, after, cleared), cursor: moved(next, cleared, after.cursor, 1) };
}

/** What the end of a composition does to the note: what stood there is put back, and the text put over that. */
function settled(state: EditorState): TransactionSpec | null {
  const was = state.field(composed);
  if (!was?.stood) return was && { effects: setComposed.of(null) };
  const { from, to, source, words, hold } = was.stood;
  const now = state.sliceDoc();
  const model = state.field(modelField).read(now.slice(0, from) + source + now.slice(to));
  const place = { from: from + words.from, to: from + words.to };
  const run = runAt(model, place.from);
  if (!run) return { effects: setComposed.of(null) };
  const edit = kept(model, run, place, hold, asRead(now.slice(was.from, was.to)));
  const then = applyChanges(model.source, edit.changes);
  const changes = difference(now, then);
  const atEnd = state.selection.main.head === was.to;
  const holds = atEnd && hold && linkEdge(model.read(then), edit.cursor)?.end;
  return {
    ...(changes && { changes }),
    ...(atEnd && { selection: { anchor: edit.cursor } }),
    effects: [setComposed.of(null), setHeld.of(holds ? { ...hold, at: edit.cursor } : null)],
    // one with the composing before it, to undo
    userEvent: "input.type.compose",
    annotations: trusted.of(true),
  };
}

/** A sign composed by itself does what it does from a key to a link being typed, now that it is done. */
function asKey(view: EditorView, before: EditorState): void {
  const { state } = view;
  const change = difference(before.sliceDoc(), state.sliceDoc());
  const sign = change?.insert ?? "";
  if (!change || !/^[[\]| ]$/.test(sign) || !typing(before, change, sign)) return;
  const { from, to } = change;
  view.dispatch({
    changes: { from, to: from + 1, insert: before.sliceDoc(from, to) }, selection: before.selection,
    effects: setDraft.of(before.field(draftField)), userEvent: "input.type.compose", annotations: trusted.of(true),
  });
  view.dispatch({ changes: { from, to, insert: sign }, selection: { anchor: from + 1 }, userEvent: "input.type" });
}

/** Settles a composition a moment after its end, since the browser may still be telling of its last change. */
const settling = ViewPlugin.fromClass(class {
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The note as it was when the composing began. */
  private before: EditorState | null = null;
  private readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
  }

  begin(): void {
    this.before ??= this.view.state;
  }

  now(): void {
    clearTimeout(this.timer);
    if (this.view.compositionStarted) return;
    const { before } = this;
    this.before = null;
    const spec = settled(this.view.state);
    if (spec) this.view.dispatch(spec);
    if (before) asKey(this.view, before);
  }

  soon(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.now());
  }

  destroy(): void {
    clearTimeout(this.timer);
  }
});

/** Settles at once what has been composed, for a key or a press that goes on from it. */
export const settle = (view: EditorView): boolean => {
  view.plugin(settling)?.now();
  return false;
};

/** On a phone nothing is given a place or settled. */
export const composition: Extension = PHONE ? [] : [
  settling,
  Prec.highest(EditorView.domEventObservers({
    compositionstart(_event, view) {
      view.plugin(settling)?.begin();
      onStart(view);
    },
    compositionend: (_event, view) => view.plugin(settling)?.soon(),
  })),
  // A key or a press straight after it finds it settled.
  Prec.highest(EditorView.domEventHandlers({
    keydown: (_event, view) => settle(view),
    mousedown: (_event, view) => settle(view),
  })),
];
