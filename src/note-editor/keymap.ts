// Live mode's keys. Each makes the same pure edit the filter would, so keys and
// the browser's own editing cannot disagree.

import { EditorSelection, Prec, Transaction, type Extension } from '@codemirror/state';
import { EditorView, type KeyBinding } from '@codemirror/view';
import { outsideCells } from './cell-state.ts';
import { runCommand } from './commands.ts';
import type { CommandName } from './index.ts';
import { backspace, deleteForward, deleteRange, deleteWord, softBreak, splitBlock, type Edit } from './edits.ts';
import { chain } from './chain.ts';
import { sound } from './filter.ts';
import { held, takeBack } from './mend.ts';
import type { Model } from './model.ts';
import { moveLeft, moveRight } from './motion.ts';
import { applyChanges } from './patch.ts';
import { forErasing, forTyping } from './phone.ts';
import { inSource, modelField, trusted } from './state.ts';
import { runAt } from './units.ts';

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
  if (from === to) return apply(view, op(forTyping(model, from), from), userEvent);
  const cleared = deleteRange(model, from, to);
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

const COMMANDS: [string, CommandName][] = [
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
  ...COMMANDS.map(([key, command]): KeyBinding => ({ key, run: (v) => !inSource(v.state) && runCommand(v, command), preventDefault: true })),
];

/** Keys that CodeMirror answers by measuring where the cursor is (with Ctrl, on a Mac). */
const measures = (event: KeyboardEvent): boolean =>
  /^(?:Arrow|Home$|End$|Page)/.test(event.key) || (event.ctrlKey && /^[aenpv]$/.test(event.key));

/**
 * Says which side of a paragraph's end the cursor is on. An edit leaves that
 * unsaid, CodeMirror then measures from the gap below, and Home, End and the up
 * and down arrows act on the next line.
 */
function takeSide(event: KeyboardEvent, view: EditorView): boolean {
  const range = view.state.selection.main;
  if (!measures(event) || range.assoc || !range.empty || event.isComposing) return false;
  const run = runAt(view.state.field(modelField), range.head);
  if (run && run.from < range.head && range.head === run.to) {
    // A bare range would be read as two positions, dropping the side.
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(range.head, -1)]), annotations: Transaction.addToHistory.of(false) });
    }
  return false;
}

export const liveKeys: Extension = [Prec.highest(EditorView.domEventHandlers({ keydown: takeSide })), outsideCells(bindings)];
