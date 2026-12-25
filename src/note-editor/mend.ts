// The caret held inside a link's right edge. Text typed at a link's edge goes outside it, but
// straight after a Backspace or Delete took a character from inside, the letters typed there
// are the correction and go in the link. So does everything typed over all of a link's words.

import { Prec, StateEffect, StateField, type Extension, type Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { chain } from './chain.ts';
import { deleteRange, insertText, type Edit } from './edits.ts';
import { escapeText } from './markup.ts';
import { parseModel, type Elem, type Model } from './model.ts';
import { applyChanges } from './patch.ts';
import { modelField, setPending } from './state.ts';
import { isLink, linkEdge, linkOfWords, openAt, runAt } from './units.ts';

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
  let from = Infinity;
  let to = 0;
  tr.changes.iterChangedRanges((a, b) => {
    from = Math.min(from, a);
    to = Math.max(to, b);
  });
  return linkOfWords(tr.startState.field(modelField), from, to) !== null;
}

export interface Held {
  at: number;
  /** Everything typed goes in, not just the letters of a word being corrected. */
  all: boolean;
}

export const held = StateField.define<Held | null>({
  create: () => null,
  update(was, tr) {
    if (tr.effects.some((e) => e.is(letGo) || e.is(setPending))) return null;
    const { head, empty } = tr.state.selection.main;
    if (!tr.docChanged) return empty && head === was?.at ? was : null;
    const edge = empty ? linkEdge(tr.state.field(modelField), head) : null;
    if (!edge?.end) return null;
    if (overWords(tr)) return { at: head, all: true };
    return (was && tr.isUserEvent("input.type")) || erasedFrom(tr, edge.link) ? { at: head, all: was?.all ?? false } : null;
  },
});

/** Text typed where the caret is held. After the letters of a correction, the rest goes outside the link. */
export function heldText(model: Model, { at, all }: Held, text: string): Edit {
  const into = all ? text : LETTERS.exec(text)![0];
  const inserted = escapeText(into);
  const first: Edit = { changes: into ? [{ from: at, to: at, insert: inserted }] : [], cursor: at + inserted.length };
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
  const now = view.state.field(held);
  if (now && !event.isComposing && !CARRIES_ON.has(event.key) && !types(event, now.all)) release(view);
  return false;
}

function release(view: EditorView): void {
  if (view.state.field(held)) view.dispatch({ effects: letGo.of(null) });
}

/** Any other key, or a press even where the caret stands, lets the caret go. */
export const holdEvents: Extension = Prec.highest(EditorView.domEventHandlers({
  keydown: onKey,
  mousedown: (_event, view) => { release(view); return false; },
}));
