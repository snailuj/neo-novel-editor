// Markdown habits. The typed characters go in first and the conversion follows
// as its own history step, so one undo gives the characters back.

import { isolateHistory } from '@codemirror/commands';
import { ChangeSet, type Extension, type Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { addRule, setBlock, type BlockName } from './blocks.ts';
import { draftField } from './draft.ts';
import { sound } from './filter.ts';
import { isBare, type Model, type Run } from './model.ts';
import { applyChanges, Patch, type Change } from './patch.ts';
import { modelField, trusted } from './state.ts';

interface Result {
  changes: ChangeSet;
  cursor: number;
}

const BLOCK_MARKERS: [RegExp, BlockName][] = [
  [/^# $/, "heading1"],
  [/^## $/, "heading2"],
  [/^### $/, "heading3"],
  [/^[-*] $/, "bulletList"],
  [/^1\. $/, "numberedList"],
  [/^> $/, "quote"],
  [/^\[ ?\] $/, "taskList"],
];

function blockShortcut(model: Model, run: Run, cursor: number): Result | null {
  const typed = model.source.slice(run.from, cursor);
  const found = BLOCK_MARKERS.find(([pattern]) => pattern.test(typed));
  if (!found) return null;
  const target = found[1];
  const plain = run.block.tag === "p" || isBare(run.block);
  // "[] " also turns a plain list item into a task.
  if (!plain && !(run.block.tag === "li" && target === "taskList" && !run.task)) return null;
  if (run.block.tag === "p" && run.block.parent?.tag === "blockquote" && target === "quote") return null;
  const strip = [{ from: run.from, to: cursor, insert: "" }];
  const next = model.read(applyChanges(model.source, strip));
  const patch = new Patch(next.source);
  setBlock(next, patch, run.from, run.from, target);
  const first = ChangeSet.of(strip, model.source.length, "\n");
  const second = ChangeSet.of(patch.changes(), next.source.length, "\n");
  return { changes: first.compose(second), cursor: second.mapPos(run.from, 1) };
}

function ruleShortcut(model: Model, run: Run): Result | null {
  if (model.source.slice(run.from, run.to) !== "---" || !(run.block.tag === "p" || isBare(run.block))) return null;
  const strip = [{ from: run.from, to: run.to, insert: "" }];
  const next = model.read(applyChanges(model.source, strip));
  const patch = new Patch(next.source);
  const cursor = addRule(next, patch, run.from);
  const first = ChangeSet.of(strip, model.source.length, "\n");
  return { changes: first.compose(ChangeSet.of(patch.changes(), next.source.length, "\n")), cursor };
}

const INLINE_MARKERS: [RegExp, string][] = [
  [/\*\*([^\s*](?:[^*<>]*[^\s*<>])?)\*\*$/, "strong"],
  [/(?<![*\p{L}\p{N}])\*([^\s*](?:[^*<>]*[^\s*<>])?)\*$/u, "em"],
  [/`([^`<>]+)`$/, "code"],
];

function inlineShortcut(model: Model, run: Run, cursor: number): Result | null {
  const typed = model.source.slice(run.from, cursor);
  for (const [pattern, tag] of INLINE_MARKERS) {
    const m = pattern.exec(typed);
    if (!m) continue;
    const from = cursor - m[0].length;
    // An asterisk inside an open code span is just an asterisk.
    if (tag !== "code" && (typed.slice(0, m.index).split("`").length - 1) % 2 === 1) return null;
    if (run.inlines.some((e) => e.tag === "code" && e.openTo <= from && cursor <= e.closeFrom)) return null;
    const insert = `<${tag}>${m[1]}</${tag}>`;
    const changes: Change[] = [{ from, to: cursor, insert }];
    return { changes: ChangeSet.of(changes, model.source.length, "\n"), cursor: from + insert.length };
  }
  return null;
}

function shortcutAt(model: Model, cursor: number): Result | null {
  const run = model.runs.find((r) => r.from <= cursor && cursor <= r.to);
  if (!run || run.pre) return null;
  return ruleShortcut(model, run) ?? blockShortcut(model, run, cursor) ?? inlineShortcut(model, run, cursor);
}

/** True for one character typed by hand. */
function typedOne(tr: Transaction): boolean {
  if (!tr.isUserEvent("input.type")) return false;
  let length = 0;
  tr.changes.iterChanges((_a, _b, from, to) => (length += to - from));
  return length >= 1 && length <= 8;
}

export const shortcuts: Extension = EditorView.updateListener.of((update) => {
  if (!update.transactions.some(typedOne)) return;
  const { state, view } = update;
  const range = state.selection.main;
  if (!range.empty || view.composing || state.field(draftField, false)) return;
  const model = state.field(modelField);
  const result = shortcutAt(model, range.head);
  if (!result) return;
  const changes: Change[] = [];
  result.changes.iterChanges((from, to, _a, _b, insert) => changes.push({ from, to, insert: insert.sliceString(0, insert.length, "\n") }));
  if (!sound(model.source, { changes, cursor: result.cursor })) return;
  view.dispatch({
    changes: result.changes,
    selection: { anchor: result.cursor },
    userEvent: "input.shortcut",
    annotations: [trusted.of(true), isolateHistory.of("full")],
  });
});
