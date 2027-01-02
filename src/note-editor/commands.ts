// What the toolbar and the keyboard ask for by name.

import { isolateHistory, redo, undo } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { addRule, blockNames, setBlock, type BlockName } from './blocks.ts';
import { cancel, leave } from './draft-edits.ts';
import { readDraft } from './draft.ts';
import { sound } from './filter.ts';
import type { CommandName } from './index.ts';
import { startLink } from './links.ts';
import { PHONE } from './phone.ts';
import { startOnPhone } from './phone-links.ts';
import { addMark, enclosing, linkAtCursor, MARKS, removeMark, wordAt, type MarkName } from './marks.ts';
import { isCell, type Elem, type Model, type Range, type Run } from './model.ts';
import { Patch } from './patch.ts';
import { inSource, modelField, pending, setPending, trusted } from './state.ts';
import { nextUnit, prevUnit, runAt, snap } from './units.ts';

/** Sends a patch, keeping the selection on the same text. */
function send(view: EditorView, patch: Patch, anchor?: number): boolean {
  const changes = patch.changes();
  if (!changes.length) return false;
  if (!sound(patch.source, { changes, cursor: 0 })) return false;
  const set = view.state.changes(changes);
  const { from, to } = view.state.selection.main;
  // A cursor stays in front of a close tag added where it stands, and goes behind an open one.
  const side = changes.some((c) => c.from === from && /^\s*<\//.test(c.insert)) ? -1 : 1;
  const selection =
    anchor !== undefined
      ? EditorSelection.cursor(anchor)
      : from === to
        ? EditorSelection.cursor(set.mapPos(from, side))
        : EditorSelection.single(set.mapPos(from, 1), set.mapPos(to, -1));
  view.dispatch({ changes: set, selection, userEvent: "input.format", scrollIntoView: true, annotations: [trusted.of(true), isolateHistory.of("full")] });
  return true;
}

function segments(model: Model, from: number, to: number): { run: Run; a: number; b: number }[] {
  return model.runs
    .map((run) => ({ run, a: Math.max(from, run.from), b: Math.min(to, run.to) }))
    .filter(({ run, a, b }) => b > a && nextUnit(model, run, a) !== null && nextUnit(model, run, a)!.from < b);
}

/** True when every visible thing in the selection already has the format. */
function covered(model: Model, run: Run, a: number, b: number, name: MarkName): boolean {
  const mark = MARKS[name];
  for (let unit = nextUnit(model, run, a); unit && unit.from < b; unit = nextUnit(model, run, unit.to)) {
    if (!enclosing(run, unit.from, mark)) return false;
  }
  return true;
}

function formatRange(view: EditorView, model: Model, from: number, to: number, name: MarkName): boolean {
  const parts = segments(model, from, to).filter(({ run }) => !(name === "code" && run.pre));
  const off = parts.every(({ run, a, b }) => covered(model, run, a, b, name));
  const patch = new Patch(model.source);
  for (const { run, a, b } of parts) (off ? removeMark : addMark)(model, patch, run, a, b, MARKS[name]);
  return send(view, patch);
}

/** A word, or as much of it as a link being typed shows, whose ends no format can cross. */
function ownWord(view: EditorView, word: Range | null): Range | null {
  const draft = word && readDraft(view.state)?.draft;
  if (!draft) return word;
  const [from, to] = [Math.max(word.from, (draft.bar ?? draft.from) + 1), Math.min(word.to, draft.to)];
  return from < to ? { from, to } : null;
}

/** With nothing selected: leave the element, format the word, or wait for typing. */
function formatCursor(view: EditorView, model: Model, pos: number, name: MarkName): boolean {
  const run = runAt(model, pos);
  if (!run || (name === "code" && run.pre)) return false;
  const mark = MARKS[name];
  const inside = enclosing(run, pos, mark);
  const waiting = view.state.field(pending);
  if (inside && !waiting.length) {
    const next = nextUnit(model, run, pos);
    const previous = prevUnit(model, run, pos);
    const edge = !next || next.from >= inside.closeFrom ? inside.to : !previous || previous.to <= inside.openTo ? inside.from : null;
    if (edge !== null) {
      view.dispatch({ selection: EditorSelection.cursor(edge) });
      return true;
    }
  }
  const word = ownWord(view, wordAt(model, run, pos));
  if (word) return formatRange(view, model, word.from, word.to, name);
  const marks = waiting.includes(mark.tag) ? waiting.filter((t) => t !== mark.tag) : [...waiting, mark.tag];
  view.dispatch({ effects: setPending.of(marks) });
  return true;
}

/** The link a command with no selection, or one starting at `pos`, means. */
const linkFor = (view: EditorView, run: Run, pos: number): Elem | undefined =>
  view.state.selection.main.empty ? linkAtCursor(run, pos) : enclosing(run, pos, MARKS.link);

function unlink(view: EditorView, model: Model, pos: number): boolean {
  const run = runAt(model, pos);
  const link = run && linkFor(view, run, pos);
  if (!link) return false;
  const patch = new Patch(model.source);
  patch.delete(link.from, link.openTo);
  patch.delete(link.closeFrom, link.to);
  return send(view, patch);
}

function selection(view: EditorView, model: Model): { from: number; to: number } {
  const { from, to } = view.state.selection.main;
  const a = snap(model, from, -1);
  return { from: a, to: from === to ? a : snap(model, to, 1) };
}

const link = (view: EditorView, model: Model, from: number, to: number): boolean =>
  PHONE ? unlink(view, model, from) || startOnPhone(view, from, to) : startLink(view);

/** Puts back what a link being typed was made from, unless the caret is in its words, which can be formatted like any. */
function cancelDraft(view: EditorView): void {
  const r = readDraft(view.state);
  if (r && r.part !== "words") view.dispatch(r.part === "name" ? cancel(r) : leave(view.state, r));
}

export function runCommand(view: EditorView, command: CommandName): boolean {
  if (view.state.readOnly) return false;
  if (command === "undo") return undo(view);
  if (command === "redo") return redo(view);
  if (!view.state.field(modelField, false) || inSource(view.state)) return false;
  if (command !== "link") cancelDraft(view);
  const model = view.state.field(modelField);
  const { from, to } = selection(view, model);
  if (command === "link") return link(view, model, from, to);
  if (command === "bold" || command === "italic" || command === "strike" || command === "code") {
    return from === to ? formatCursor(view, model, from, command) : formatRange(view, model, from, to, command);
  }
  // the rest make blocks, and a cell holds one run of words
  if (isCell(model)) return false;
  const patch = new Patch(model.source);
  if (command === "rule") return send(view, patch, addRule(model, patch, from));
  setBlock(model, patch, from, to, command as BlockName);
  return send(view, patch);
}

export function activeCommands(view: EditorView): Set<CommandName> {
  const out = new Set<CommandName>();
  const model = view.state.field(modelField, false);
  if (!model) return out;
  const { from, to } = selection(view, model);
  const run = runAt(model, from) ?? runAt(model, to);
  if (!run) return out;
  for (const name of blockNames(run)) out.add(name);
  // A selection that starts just outside a format is judged by its first letter.
  const first = from === to ? from : (nextUnit(model, run, from)?.from ?? from);
  const waiting = view.state.field(pending);
  for (const name of Object.keys(MARKS) as MarkName[]) {
    const on = !!(name === "link" ? linkFor(view, run, first) : enclosing(run, first, MARKS[name]));
    if (on !== waiting.includes(MARKS[name].tag)) out.add(name);
  }
  return out;
}
