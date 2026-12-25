// The caret held inside a link's right edge. Text typed at a link's edge goes outside it, but
// straight after a Backspace or Delete took a character from inside, the letters typed there
// are the correction and go in the link. So does everything typed over all of a link's words.
// And when an edit makes or splits a [[link]] around the caret, typing goes on where it was.
//
// Text being composed (accents, Chinese, a phone keyboard's words) is rewritten many times
// before it is done, and the browser starts again beside it if it is moved meanwhile. So its
// side of a link is settled as it starts, and each change after that is made where it stands.

import { Prec, StateEffect, StateField, type Extension, type Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { chain, extent } from './chain.ts';
import { deleteRange, insertText, type Edit } from './edits.ts';
import { escapeText } from './markup.ts';
import { parseModel, type Elem, type Model, type Range } from './model.ts';
import { applyChanges } from './patch.ts';
import { modelField, setPending } from './state.ts';
import { isLink, linkEdge, linkOfWords, openAt, runAt } from './units.ts';
import { WIKI } from './wiki.ts';

/** What can be part of the word being corrected. A space or a stop belongs to the sentence. */
const LETTERS = /^[\p{L}\p{M}\p{N}'\u2019-]*/u;

/** Keys that leave the caret held: deletes, and those that only start something. */
const CARRIES_ON = new Set(["Backspace", "Delete", "Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "Dead", "Process", "Unidentified"]);

/** Something other than typing has happened. */
const letGo = StateEffect.define<null>();

/** True when a change took something from inside this link. */
function erasedFrom(tr: Transaction, link: Elem): boolean {
  // A phone keyboard can shorten or rewrite a word as though it were typing.
  if (!["input.type", "delete.backward", "delete.forward"].some((event) => tr.isUserEvent(event))) return false;
  let hit = false;
  tr.changes.iterChanges((from, to, at) => {
    hit ||= at >= link.openTo && at <= link.closeFrom && to > from;
  });
  return hit;
}

/** True when what was typed took the place of all of a link's words, and of nothing else. */
function overWords(tr: Transaction): boolean {
  if (!tr.isUserEvent("input.type")) return false;
  const { from, to } = extent(tr.changes).before;
  return linkOfWords(tr.startState.field(modelField), from, to) !== null;
}

/** The typed link in whose brackets, or at whose inner edge, `pos` is. */
function bracketsAt(model: Model, pos: number): Elem | null {
  const edge = linkEdge(model, pos)?.link;
  if (edge) return edge.tag === WIKI ? edge : null;
  const within = (from: number, to: number) => from < pos && pos < to;
  return model.elements.find((e) => e.tag === WIKI && (within(e.from, e.openTo) || within(e.closeFrom, e.to))) ?? null;
}

/** True when the caret is where this edit's own text, or its deletion, has just put a typed link's brackets. */
function linkMadeAround(tr: Transaction, pos: number): boolean {
  if (!["input.type", "input.paste", "delete"].some((event) => tr.isUserEvent(event))) return false;
  const link = bracketsAt(tr.state.field(modelField), pos);
  if (!link) return false;
  const kept = (e: Elem) =>
    tr.changes.mapPos(e.from, 1) === link.from && tr.changes.mapPos(e.openTo, -1) === link.openTo &&
    tr.changes.mapPos(e.closeFrom, 1) === link.closeFrom && tr.changes.mapPos(e.to, -1) === link.to;
  return !tr.startState.field(modelField).elements.some((e) => e.tag === WIKI && kept(e));
}

export interface Held {
  at: number;
  /** Everything typed goes in, not just the letters of a word being corrected. */
  all: boolean;
}

export const composing = (tr: Transaction): boolean => tr.isUserEvent("input.type.compose");

/** Whether an edit leaves the caret held where it now is, and for what. */
function heldAfter(was: Held | null, tr: Transaction, head: number): Held | null {
  const model = tr.state.field(modelField);
  const typing = was !== null && tr.isUserEvent("input.type");
  if ((typing && was.all && bracketsAt(model, head)) || linkMadeAround(tr, head)) return { at: head, all: true };
  const edge = linkEdge(model, head);
  if (!edge?.end) return null;
  if (overWords(tr)) return { at: head, all: true };
  return typing || erasedFrom(tr, edge.link) ? { at: head, all: was?.all ?? false } : null;
}

export const held = StateField.define<Held | null>({
  create: () => null,
  update(was, tr) {
    const { head, empty } = tr.state.selection.main;
    if (!empty || tr.effects.some((e) => e.is(letGo) || e.is(setPending))) return null;
    // An input method may move the caret within its text, which lets nothing go.
    if (tr.docChanged) return heldAfter(was ?? (composing(tr) ? (tr.startState.field(composed)?.held ?? null) : null), tr, head);
    return head === was?.at ? was : null;
  },
});

/** True when a change from `from` to `to` is one more to the text being composed. */
export function goesOn(was: Range | null, tr: Transaction, from: number, to: number): boolean {
  return was !== null && composing(tr) && !tr.isUserEvent("input.type.compose.start") && was.from <= from && to <= was.to;
}

interface Composed extends Range {
  /** How the caret was held as it started. */
  held: Held | null;
}

/** Where the composed text is, for as long as the caret stays in it and nothing else is done. */
export const composed: StateField<Composed | null> = StateField.define<Composed | null>({
  create: () => null,
  update(was, tr) {
    if (tr.effects.some((e) => e.is(letGo))) return null;
    if (!tr.docChanged) {
      const { from, to } = tr.state.selection.main;
      return was && was.from <= from && to <= was.to ? was : null;
    }
    if (!composing(tr)) return null;
    const { before, after } = extent(tr.changes);
    if (!was || !goesOn(was, tr, before.from, before.to)) {
      // The browser may put the caret before the text it has just begun, so the caret does not say.
      const all = overWords(tr) ? { at: after.to, all: true } : null;
      return { ...after, held: all ?? tr.state.field(held) ?? tr.startState.field(held) };
    }
    return { ...was, from: tr.changes.mapPos(was.from, -1), to: tr.changes.mapPos(was.to, 1) };
  },
});

/** Backspace straight after a sign that became part of a link's brackets takes back that sign. */
export function takeBack(model: Model, hold: Held | null, pos: number): Edit | null {
  if (hold?.at !== pos) return null;
  const link = bracketsAt(model, pos);
  if (!link || (pos > link.openTo && pos <= link.closeFrom)) return null;
  return { changes: [{ from: pos - 1, to: pos, insert: "" }], cursor: pos - 1 };
}

/** Text put exactly where it is said to go, a link's edge or not. */
export function textAt(from: number, to: number, text: string): Edit {
  const insert = escapeText(text);
  return { changes: [{ from, to, insert }], cursor: from + insert.length };
}

/** Text typed where the caret is held. After the letters of a correction, the rest goes outside the link. */
export function heldText(model: Model, { at, all }: Held, text: string): Edit {
  const into = all ? text : LETTERS.exec(text)![0];
  if (!into) return insertText(model, at, at, text);
  const first = textAt(at, at, into);
  const rest = text.slice(into.length);
  if (!rest) return first;
  const next = parseModel(applyChanges(model.source, first.changes));
  return chain(model, first, insertText(next, first.cursor, first.cursor, rest));
}

/**
 * Typing over the end of a link's words: the same as erasing them and then typing, so that the
 * first sign goes where the rest will. Null when that is not what the selection covers.
 */
export function typedOverEnd(model: Model, from: number, to: number, text: string): Edit | null {
  const run = runAt(model, from);
  const link = run && openAt(run, from).find(isLink);
  if (!link || to < link.closeFrom || linkEdge(model, from)?.end || linkOfWords(model, from, to)) return null;
  const cleared = deleteRange(model, from, to);
  const next = parseModel(applyChanges(model.source, cleared.changes));
  if (!linkEdge(next, cleared.cursor)?.end) return null;
  return chain(model, cleared, heldText(next, { at: cleared.cursor, all: false }, text));
}

/** True for a key that types something `all` of which, or whose letters, the held caret takes. */
const types = (event: KeyboardEvent, all: boolean): boolean =>
  // AltGr, which arrives as Ctrl with Alt, types letters.
  event.key.length === 1 && !event.metaKey && (!event.ctrlKey || event.altKey) && (all || LETTERS.exec(event.key)![0] !== "");

function onKey(event: KeyboardEvent, view: EditorView): boolean {
  if (!event.isComposing && !CARRIES_ON.has(event.key) && !types(event, view.state.field(held)?.all ?? false)) release(view);
  return false;
}

function release(view: EditorView): void {
  if (view.state.field(held) || view.state.field(composed)) view.dispatch({ effects: letGo.of(null) });
}

/** Any other key, or a press even where the caret stands, lets the caret go. */
export const holdEvents: Extension = Prec.highest(EditorView.domEventHandlers({
  keydown: onKey,
  mousedown: (_event, view) => { release(view); return false; },
}));
