// The one door for user edits in live mode. Whatever produced a change (keys,
// the browser's own editing, drag and drop), it is redone as a balanced edit
// before it reaches the document.

import { EditorSelection, EditorState, Prec, Transaction, type Extension, type TransactionSpec } from '@codemirror/state';
import { defects } from './balance.ts';
import { chain } from './chain.ts';
import { composition, unsettled } from './compose.ts';
import { CLOSES, typing } from './draft-edits.ts';
import { setDraft } from './draft.ts';
import { backspace, deleteForward, deleteRange, insertText, newLineOver, splitBlock, type Edit } from './edits.ts';
import { held, heldText, holdEvents, textAt, typedOverEnd, type Held } from './mend.ts';
import type { Model } from './model.ts';
import { insertPlain } from './paste.ts';
import { applyChanges } from './patch.ts';
import { pendingWrap } from './marks.ts';
import { forTyping, forTypingOver, PHONE, shownIn } from './phone.ts';
import { composed, composing, goesOn, modelField, pending, rawChanges, revealed, trusted, type Raw } from './state.ts';
import { nextUnit, outsideLink, sameSpot } from './units.ts';

/** True when a range removes only markup, so the eye would see nothing go. */
function onlyMarkup(model: Model, from: number, to: number): boolean {
  if (model.blocks.some((b) => b.from >= from && b.to <= to)) return false;
  return model.runs.every((run) => {
    const a = Math.max(from, run.from);
    const b = Math.min(to, run.to);
    if (b <= a) return true;
    const unit = nextUnit(model, run, a);
    return !unit || unit.from >= b;
  });
}

function typedText(model: Model, from: number, to: number, text: string, tr: Transaction, hold: Held | null): Edit {
  if (PHONE) return insertText(model, from, to, text, pendingWrap(model, from, tr.startState.field(pending)), true);
  if (goesOn(tr.startState.field(composed), tr, from, to)) return textAt(from, to, text);
  // A word just begun by an input method goes on one side whole, letters or not.
  const whole = composing(tr);
  if (hold && from === to && sameSpot(model, from, hold.at)) return heldText(model, whole ? { ...hold, all: true } : hold, text);
  const over = !whole && from < to && typedOverEnd(model, from, to, text);
  if (over) return over;
  // Formats waiting to be typed are built for the place the text will really go.
  const wrap = pendingWrap(model, from === to ? outsideLink(model, from) : from, tr.startState.field(pending));
  return insertText(model, from, to, text, wrap);
}

/** A change to text being composed beside a link, made just where it stands. */
function letBe(model: Model, from: number, to: number, text: string, tr: Transaction): Edit | null {
  const was = tr.startState.field(composed);
  if (!was?.stood || !composing(tr) || text.includes("\n")) return null;
  if (goesOn(was, tr, from, to)) return unsettled(from, to, text);
  // The browser may tell of its first letter on the other side of a hidden tag.
  return from === to && sameSpot(model, from, was.to) ? unsettled(was.to, was.to, text) : null;
}

function route(drawn: Model, from: number, to: number, text: string, tr: Transaction, hold: Held | null = null): Edit {
  const model = tr.isUserEvent("input.type") && text !== "\n" ? forTypingOver(drawn, from, to, tr.startState.selection.main) : drawn;
  const kept = letBe(model, from, to, text, tr);
  if (kept) return kept;
  if (text === "") {
    // A delete that would only eat hidden markup means what Backspace means.
    if (onlyMarkup(model, from, to)) return tr.isUserEvent("delete.forward") ? deleteForward(model, from) : backspace(model, to);
    return deleteRange(model, from, to);
  }
  if (text === "\n" && !tr.isUserEvent("input.paste")) {
    const fresh = newLineOver(model, from, to);
    if (fresh) return fresh;
    if (from === to) return splitBlock(forTyping(model, from), from);
    const cleared = deleteRange(model, from, to, true);
    const next = forTyping(model.read(applyChanges(model.source, cleared.changes)), cleared.cursor);
    return chain(model, cleared, splitBlock(next, cleared.cursor));
  }
  if (text.includes("\n") || tr.isUserEvent("input.paste")) return insertPlain(model, from, to, text);
  return typedText(model, from, to, text, tr, hold);
}

/** Several changes at once (a drag that moves text) are redone last first. */
function reroute(model: Model, raw: Raw[], tr: Transaction): Edit {
  let edit: Edit = { changes: [], cursor: 0 };
  let current = model;
  for (const change of raw.reverse()) {
    const next = route(current, change.from, change.to, change.text, tr);
    edit = chain(model, edit, next);
    current = model.read(applyChanges(model.source, edit.changes));
  }
  return edit;
}

const unchanged = (edit: Edit, raw: readonly Raw[]): boolean =>
  edit.changes.length === raw.length && edit.changes.every((c, i) => c.from === raw[i]!.from && c.to === raw[i]!.to && c.insert === raw[i]!.text);

/** Whether an edit can be kept: it may not leave the tags worse than before. */
export function sound(source: string, edit: Edit): boolean {
  const touchesTags = edit.changes.some((c) => /[<>]/.test(c.insert) || /[<>]/.test(source.slice(c.from, c.to)));
  if (!touchesTags || defects(applyChanges(source, edit.changes)) <= defects(source)) return true;
  console.warn("hne: refused an edit that would have unbalanced the note", edit.changes);
  return false;
}

/** An empty cursor keeps to the note's text and blocks: not the head or the tail. */
function withinNote(state: EditorState, pos: number): number {
  const { runs, blocks } = state.field(modelField);
  const first = Math.min(runs[0]?.task?.from ?? runs[0]?.from ?? Infinity, blocks[0]?.from ?? Infinity);
  const last = Math.max(runs.at(-1)?.to ?? -Infinity, blocks.at(-1)?.to ?? -Infinity);
  return first > last ? pos : Math.min(Math.max(pos, first), last);
}

/** A cursor in front of a checkbox's text belongs at the start of the text. */
function pastCheckbox(state: EditorState, pos: number): number {
  const run = state.field(modelField).runs.find((r) => r.task && r.task.from <= pos && pos < r.from);
  return run ? run.from : pos;
}

function guardSelection(tr: Transaction): TransactionSpec | readonly TransactionSpec[] {
  const range = tr.newSelection.main;
  if (!tr.selection || !range.empty) return tr;
  const moved = pastCheckbox(tr.state, withinNote(tr.state, range.head));
  return moved === range.head ? tr : [tr, { selection: EditorSelection.cursor(moved), sequential: true }];
}

/** An edit as it goes in the note: balanced, or not at all. */
function redone(tr: Transaction, raw: readonly Raw[]): readonly TransactionSpec[] {
  const model = tr.startState.field(modelField);
  const first = raw[0]!;
  const hold = tr.isUserEvent("input.type") ? tr.startState.field(held) : null;
  const edit = raw.length === 1 ? route(model, first.from, first.to, first.text, tr, hold) : reroute(model, raw.slice(), tr);
  if (unchanged(edit, raw)) return [tr];
  if (!sound(model.source, edit)) return [];
  return [{
    changes: edit.changes,
    selection: { anchor: edit.cursor },
    effects: tr.effects,
    userEvent: tr.annotation(Transaction.userEvent),
    scrollIntoView: true,
    annotations: trusted.of(true),
  }];
}

/** What typed text means to a link being typed, which is nothing yet while an input method is still at it. */
function typedIn(tr: Transaction, raw: readonly Raw[]): ReturnType<typeof typing> {
  const [only, more] = raw;
  return PHONE || more || !only?.text || !tr.isUserEvent("input.type") || composing(tr) ? null : typing(tr.startState, only, only.text);
}

function filter(tr: Transaction): TransactionSpec | readonly TransactionSpec[] {
  if (!tr.docChanged) return guardSelection(tr);
  const user = tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move");
  if (!user || tr.annotation(trusted)) return tr;
  const raw = rawChanges(tr);
  const open = tr.startState.field(revealed);
  if (open && raw.every((c) => c.from >= open.from && c.to <= open.to)) return tr;
  const typed = typedIn(tr, raw);
  if (typed && typed !== CLOSES) return typed;
  const edit = redone(tr, raw);
  return typed && edit.length ? [...edit, { effects: setDraft.of(null) }] : edit;
}

/** On a phone the caret is the keyboard's while it types: moved then, it would part it from its text. */
const typesOnPhone = (tr: Transaction): boolean =>
  PHONE && (tr.isUserEvent("input.type") || tr.startState.facet(shownIn).view?.compositionStarted === true);

/**
 * Whatever moved the caret, it does not stop on a link's inner edge. It is moved before
 * anything is typed: a letter being composed cannot be moved without breaking the word.
 */
function keepOutside(tr: Transaction): TransactionSpec | readonly TransactionSpec[] {
  if (typesOnPhone(tr)) return tr;
  // Letting go of the caret moves it out too, though that says nothing of the caret.
  if (!tr.docChanged && !tr.selection && !tr.startState.field(held) && !tr.startState.field(composed)) return tr;
  const { head, empty } = tr.newSelection.main;
  if (!empty || tr.state.field(held)?.at === head || tr.state.field(composed)) return tr;
  const at = outsideLink(tr.state.field(modelField), head);
  return at === head ? tr : [tr, { selection: EditorSelection.cursor(at), sequential: true }];
}

export const editFilter: Extension = [
  held,
  composed,
  composition,
  holdEvents,
  EditorState.transactionFilter.of(filter),
  // Filters run from the last to the first, so this one sees the edit the one above made.
  Prec.highest(EditorState.transactionFilter.of(keepOutside)),
];
