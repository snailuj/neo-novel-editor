// Live mode's keys. Each makes the same pure edit the filter would, so keys and
// the browser's own editing cannot disagree.

import { selectLineBoundaryBackward, selectLineBoundaryForward, selectLineBoundaryLeft, selectLineBoundaryRight } from '@codemirror/commands';
import { EditorSelection, Prec, Transaction, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, type Command, type KeyBinding } from '@codemirror/view';
import { outsideCells } from './cell-state.ts';
import { runCommand } from './commands.ts';
import type { CommandName } from './index.ts';
import { backspace, deleteForward, deleteRange, deleteWord, newLineOver, softBreak, splitBlock, withoutBreaks, type Edit } from './edits.ts';
import { chain } from './chain.ts';
import { sound } from './filter.ts';
import { held, takeBack } from './mend.ts';
import { isCell, type Model } from './model.ts';
import { moveLeft, moveRight } from './motion.ts';
import { applyChanges } from './patch.ts';
import { forErasing, forTyping } from './phone.ts';
import { inSource, modelField, trusted } from './state.ts';
import { nextUnit, runAt } from './units.ts';

export function apply(view: EditorView, edit: Edit, userEvent: string): boolean {
  if (view.state.readOnly) return false;
  if (!sound(view.state.field(modelField).source, edit)) return true;
  view.dispatch({
    changes: edit.changes,
    selection: { anchor: edit.cursor },
    userEvent,
    scrollIntoView: true,
    annotations: trusted.of(true),
  });
  return true;
}

/** Deletes the selection first, then does what the key does at a cursor. */
function atCursor(view: EditorView, userEvent: string, op: (model: Model, pos: number) => Edit): boolean {
  if (inSource(view.state)) return false;
  const model = view.state.field(modelField);
  const { from, to } = view.state.selection.main;
  const fresh = newLineOver(model, from, to);
  if (fresh) return apply(view, fresh, userEvent);
  if (from === to) return apply(view, op(forTyping(model, from), from), userEvent);
  const cleared = deleteRange(model, from, to, true);
  const next = forTyping(model.read(applyChanges(model.source, cleared.changes)), cleared.cursor);
  return apply(view, chain(model, cleared, op(next, cleared.cursor)), userEvent);
}

function erase(view: EditorView, userEvent: string, op: (model: Model, pos: number) => Edit): boolean {
  if (inSource(view.state)) return false;
  const model = view.state.field(modelField);
  const { from, to } = view.state.selection.main;
  return apply(view, from === to ? op(model, from) : deleteRange(model, from, to), userEvent);
}

const eraseBack = (view: EditorView): boolean =>
  erase(view, "delete.backward", (model, pos) => takeBack(model, view.state.field(held), pos) ?? backspace(forErasing(model, pos), pos));

function arrow(view: EditorView, move: (model: Model, pos: number) => number, extend: boolean): boolean {
  if (inSource(view.state)) return false;
  const model = view.state.field(modelField);
  const range = view.state.selection.main;
  const forward = move === moveRight;
  const head = !extend && !range.empty ? (forward ? range.to : range.from) : move(model, range.head);
  view.dispatch({ selection: EditorSelection.single(extend ? range.anchor : head, head), scrollIntoView: true, userEvent: "select" });
  return true;
}

/**
 * A selection made to a line's end or start begins no earlier than the first letter shown: hidden tags
 * may open the line, and a cut would take them. A cursor alone is left to the rule for link edges.
 */
const byLine = (select: Command): Command => (view) => {
  if (inSource(view.state) || !select(view)) return false;
  const model = view.state.field(modelField);
  const { from, to, anchor, head } = view.state.selection.main;
  const run = runAt(model, from);
  const first = run && nextUnit(model, run, run.from)?.from;
  if (typeof first === "number" && from < first && first <= to) {
    const past = (pos: number) => (pos === from ? first : pos);
    view.dispatch({ selection: EditorSelection.single(past(anchor), past(head)), userEvent: "select" });
  }
  return true;
};

export const COMMANDS: readonly [string, CommandName][] = [
  ["Mod-b", "bold"],
  ["Mod-i", "italic"],
  ["Mod-Shift-x", "strike"],
  ["Mod-e", "code"],
  ["Mod-k", "link"],
  ["Mod-Alt-0", "paragraph"],
  ["Mod-Alt-1", "heading1"],
  ["Mod-Alt-2", "heading2"],
  ["Mod-Alt-3", "heading3"],
  ["Mod-Shift-8", "bulletList"],
  ["Mod-Shift-7", "numberedList"],
  ["Mod-Shift-9", "taskList"],
  ["Mod-Shift-.", "quote"],
];

const bindings: KeyBinding[] = [
  { key: "Enter", run: (v) => atCursor(v, "input", splitBlock), shift: (v) => atCursor(v, "input", softBreak) },
  { key: "Backspace", run: eraseBack, shift: eraseBack },
  { key: "Delete", run: (v) => erase(v, "delete.forward", deleteForward) },
  { key: "Mod-Backspace", mac: "Alt-Backspace", run: (v) => erase(v, "delete.backward", (m, p) => deleteWord(m, p, -1)) },
  { key: "Mod-Delete", mac: "Alt-Delete", run: (v) => erase(v, "delete.forward", (m, p) => deleteWord(m, p, 1)) },
  { key: "ArrowRight", run: (v) => arrow(v, moveRight, false), shift: (v) => arrow(v, moveRight, true) },
  { key: "ArrowLeft", run: (v) => arrow(v, moveLeft, false), shift: (v) => arrow(v, moveLeft, true) },
  { key: "Home", shift: byLine(selectLineBoundaryBackward), preventDefault: true },
  { key: "End", shift: byLine(selectLineBoundaryForward), preventDefault: true },
  { mac: "Cmd-ArrowLeft", shift: byLine(selectLineBoundaryLeft), preventDefault: true },
  { mac: "Cmd-ArrowRight", shift: byLine(selectLineBoundaryRight), preventDefault: true },
  ...COMMANDS.map(([key, command]): KeyBinding => ({ key, run: (v) => !inSource(v.state) && runCommand(v, command), preventDefault: true })),
];

/** Keys that CodeMirror answers by measuring where the cursor is (with Ctrl, on a Mac). */
const measures = (event: KeyboardEvent): boolean =>
  /^(?:Arrow|Home$|End$|Page)/.test(event.key) || (event.ctrlKey && /^[aenpv]$/.test(event.key));

/**
 * Puts the cursor, or the moving end of a selection, on the text's side of a paragraph's end. An
 * edit leaves the side unsaid and End can leave it after, so CodeMirror then measures from the gap
 * below, and Home, End and the up and down arrows act on the next line.
 */
function takeSide(event: KeyboardEvent, view: EditorView): boolean {
  const { anchor, head, assoc } = view.state.selection.main;
  if (!measures(event) || assoc < 0 || event.isComposing) return false;
  const run = runAt(view.state.field(modelField), head);
  if (run && run.from < head && head === run.to) {
    // A bare range would be read as two positions, dropping the side.
    const range = EditorSelection.range(anchor, head, undefined, undefined, -1);
    view.dispatch({ selection: EditorSelection.create([range]), annotations: Transaction.addToHistory.of(false) });
  }
  return false;
}

/**
 * Whether a selection has an end outside the text, where the browser's own differs: it can
 * show none there, so it ends in the next line, and a letter typed takes that line along.
 */
function endsOutsideText(state: EditorState): boolean {
  if (state.readOnly || inSource(state)) return false;
  const model = state.field(modelField);
  const { from, to } = state.selection.main;
  return from !== to && !isCell(model) && (!runAt(model, from) || !runAt(model, to));
}

/** Types over the editor's selection where the browser would type over its own. */
const typesOver = EditorView.domEventHandlers({
  beforeinput(event, view) {
    if (event.inputType !== "insertText" || !event.data || !event.cancelable || event.isComposing || !endsOutsideText(view.state)) return false;
    event.preventDefault();
    const { main } = view.state.selection;
    const inner = withoutBreaks(view.state.field(modelField), main.from, main.to);
    const { from, to } = inner.from < inner.to ? inner : main;
    // The filter sets the cursor only where it changes the edit.
    view.dispatch({ changes: { from, to, insert: event.data }, selection: { anchor: from + event.data.length }, userEvent: "input.type" });
    return true;
  },
});

/**
 * The same edit as one change over the selection and the cursor. The history undoes what is
 * typed next together with a change only where the two touch, and keeps no selection for no change.
 */
function asOne(source: string, { changes, cursor }: Edit, { from, to }: { from: number; to: number }): Edit {
  const after = applyChanges(source, changes);
  const grown = after.length - source.length;
  const start = Math.min(cursor, from, ...changes.map((c) => c.from));
  const end = Math.max(cursor - grown, to, ...changes.map((c) => c.to));
  return { changes: [{ from: start, to: end, insert: after.slice(start, end + grown) }], cursor };
}

/**
 * A word being composed cannot be put in for the browser, so a selection with neither end in
 * text gives way to an empty line before its first letter. An observer, to come before
 * CodeMirror's, which takes one over several lines out and leaves the cursor in the text above.
 */
const composesOver = EditorView.domEventObservers({
  compositionstart(_event, view) {
    if (!endsOutsideText(view.state)) return;
    const model = view.state.field(modelField);
    const range = view.state.selection.main;
    const fresh = newLineOver(model, range.from, range.to);
    if (fresh) apply(view, asOne(model.source, fresh, range), "input.type");
  },
});

export const liveKeys: Extension = [
  Prec.highest(EditorView.domEventHandlers({ keydown: takeSide })),
  typesOver,
  composesOver,
  outsideCells(bindings),
];
