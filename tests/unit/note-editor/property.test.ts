// The properties of DESIGN.md, held over random editing of the real editor.

import { afterEach, describe, expect, it, mock } from './kit.ts';
import { writeFileSync } from 'node:fs';
import { history, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import type { CommandName, HtmlEditor } from '../../../src/note-editor/index.ts';
import { parseModel } from '../../../src/note-editor/model.ts';
import { modelField } from '../../../src/note-editor/state.ts';
import { copy, mount, paste, press } from './mount.ts';
import { NOTES } from './notes.ts';
import { find, strictParse, type Node } from './strict.ts';

const STEPS = 450;
const BASE_SEED = Number(process.env["HNE_SEED"] ?? 20261222);

afterEach(() => {
  document.body.textContent = "";
});

function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(list: readonly T[]): T => list[int(list.length)]! };
}

type Random = ReturnType<typeof random>;

const CHARS = ["a", "b", "c", "e", "o", " ", " ", " ", "<", ">", "&", "*", "*", "`", "[", "]", "-", "-", "#", "1", ".", '"', "é", "🚢"];
const COMMANDS: CommandName[] = [
  "bold", "italic", "strike", "code", "link", "paragraph", "heading1", "heading2", "heading3",
  "bulletList", "numberedList", "taskList", "quote", "rule",
];
const PASTES: { html?: string; text?: string }[] = [
  { text: "plain" },
  { text: "two\n\nparas <&>" },
  { text: "line\nbreak" },
  { html: "<p><strong>rich</strong> bit</p>" },
  { html: "<h2>head</h2><ul><li>x</li><li><em>y</em><ul><li>z</li></ul></li></ul><p>tail</p>" },
  { html: "<ol><li>n</li></ol>" },
  { html: "<blockquote><p>q</p></blockquote>" },
  { html: '<div><a href="k.html">k</a><br>after<table><tr><td>cell</td></tr></table></div>' },
  { text: "https://example.org/x" },
];
const MARKERS = ["# ", "## ", "- ", "1. ", "> ", "[] ", "---", "**w**", "*w*", "`w`", "[["];

function typeChar(editor: HtmlEditor, char: string): void {
  const { from, to } = editor.view.state.selection.main;
  editor.view.dispatch({ changes: { from, to, insert: char }, selection: { anchor: from + char.length }, userEvent: "input.type" });
}

/** A position anywhere in the file, tags and head included, mostly in the body. */
function anywhere(editor: HtmlEditor, rng: Random): number {
  const length = editor.view.state.doc.length;
  const body = Math.max(0, editor.getDoc().indexOf("<body>"));
  return rng.next() < 0.9 ? body + rng.int(length - body + 1) : rng.int(length + 1);
}

function nearby(editor: HtmlEditor, rng: Random): number {
  const from = anywhere(editor, rng);
  const span = rng.next() < 0.7 ? rng.int(25) : rng.int(160);
  return Math.min(editor.view.state.doc.length, from + span);
}

const OPERATIONS: [string, number, (editor: HtmlEditor, rng: Random) => void][] = [
  ["move", 14, (e, r) => e.view.dispatch({ selection: { anchor: anywhere(e, r) } })],
  ["select", 6, (e, r) => e.view.dispatch({ selection: { anchor: anywhere(e, r), head: nearby(e, r) } })],
  ["arrow", 4, (e, r) => press(e, r.pick(["ArrowLeft", "ArrowRight"]), { shiftKey: r.next() < 0.3 })],
  ["type", 24, (e, r) => typeChar(e, r.pick(CHARS))],
  ["marker", 5, (e, r) => [...r.pick(MARKERS)].forEach((c) => typeChar(e, c))],
  ["delete range", 6, (e, r) => {
    const from = anywhere(e, r);
    const to = Math.min(e.view.state.doc.length, from + r.int(r.next() < 0.8 ? 30 : 200));
    e.view.dispatch({ changes: { from, to }, userEvent: r.pick(["delete.selection", "delete.backward", "delete.forward"]) });
  }],
  ["replace range", 4, (e, r) => {
    const from = anywhere(e, r);
    const to = Math.min(e.view.state.doc.length, from + r.int(60));
    e.view.dispatch({ changes: { from, to, insert: r.pick(["x", "<", "new text", "\n", "a\n\nb"]) }, userEvent: "input.type" });
  }],
  ["drag", 1, (e, r) => {
    const from = anywhere(e, r);
    const to = Math.min(e.view.state.doc.length, from + 1 + r.int(20));
    const drop = anywhere(e, r);
    if (drop >= from && drop <= to) return;
    e.view.dispatch({ changes: [{ from, to }, { from: drop, insert: "moved" }], userEvent: "move.drop" });
  }],
  ["Enter", 9, (e) => press(e, "Enter")],
  ["Shift-Enter", 2, (e) => press(e, "Enter", { shiftKey: true })],
  ["Backspace", 9, (e) => press(e, "Backspace")],
  ["Delete", 5, (e) => press(e, "Delete")],
  ["word delete", 2, (e, r) => press(e, r.pick(["Backspace", "Delete"]), { ctrlKey: true })],
  ["command", 11, (e, r) => e.run(r.pick(COMMANDS))],
  ["paste", 5, (e, r) => paste(e, r.pick(PASTES))],
  ["cut", 2, (e) => copy(e, "cut")],
  ["select all", 1, (e) => e.view.dispatch({ selection: { anchor: 0, head: e.view.state.doc.length } })],
];

const TOTAL = OPERATIONS.reduce((sum, [, weight]) => sum + weight, 0);

function choose(rng: Random): (typeof OPERATIONS)[number] {
  let at = rng.int(TOTAL);
  return OPERATIONS.find(([, weight]) => (at -= weight) < 0)!;
}

/** The blocks directly in the body (or the file, when there is no body). */
function topBlocks(source: string): Node[] {
  const tree = strictParse(source);
  return (find(tree, "body") ?? tree).children;
}

/**
 * Locality: an edit may change the blocks the selection touches and the one on
 * each side of them (a join, or a list closing up), and nothing further away.
 */
function assertLocal(before: string, after: string, from: number, to: number): void {
  if (before === after) return;
  const blocks = topBlocks(before);
  const body = before.indexOf("<body>");
  const start = body < 0 ? 0 : body + "<body>".length;
  const close = before.lastIndexOf("</body>");
  const end = close < 0 ? before.length : close;
  const first = blocks.findLastIndex((b) => b.from <= from);
  const last = blocks.findIndex((b) => b.to >= to);
  // Loose text in the body belongs to no element, so the window reaches two out.
  const low = blocks[first - 2]?.from ?? start;
  const high = last < 0 ? end : (blocks[last + 2]?.to ?? end);
  expect(after.slice(0, low), "changed before the blocks being edited").toBe(before.slice(0, low));
  expect(after.slice(after.length - (before.length - high)), "changed after the blocks being edited").toBe(before.slice(high));
}

/** Undo to the first byte, then redo to where it was. */
function assertReversible(editor: HtmlEditor, start: string): void {
  const now = editor.getDoc();
  while (undoDepth(editor.view.state) > 0) undo(editor.view);
  expect(editor.getDoc(), "undo did not return the starting bytes").toBe(start);
  while (redoDepth(editor.view.state) > 0) redo(editor.view);
  expect(editor.getDoc(), "redo did not return the edited bytes").toBe(now);
}

interface Tally {
  operations: number;
  changed: number;
}

function hammer(name: string, start: string, seed: number, tally: Tally): void {
  const rng = random(seed);
  const complaints: unknown[] = [];
  const warn = mock.method(console, "warn", (...args: unknown[]) => { complaints.push(args); });
  const error = mock.method(console, "error", (...args: unknown[]) => { complaints.push(args); });
  const editor = mount(start, { extensions: [history({ minDepth: 100000 })] });
  const log: string[] = [];
  try {
    for (let step = 0; step < STEPS; step++) {
      const [op, , act] = choose(rng);
      const before = editor.getDoc();
      const { from, to } = editor.view.state.selection.main;
      // A change dispatched over its own range is judged by that range.
      let touched: [number, number] = [from, to];
      let spec: unknown;
      const spy = editor.view.dispatch.bind(editor.view);
      editor.view.dispatch = (...specs: any[]) => {
        const changes = specs[0]?.changes;
        if (changes && /^(delete|input|move)/.test(specs[0].userEvent ?? "") && !specs[0].annotations) {
          spec = specs[0];
          const list = [changes].flat();
          touched = [Math.min(...list.map((c: any) => c.from)), Math.max(...list.map((c: any) => c.to ?? c.from))];
        }
        spy(...(specs as [any]));
      };
      log.push(`${step} ${op} @${from}-${to}`);
      act(editor, rng);
      editor.view.dispatch = spy;
      const after = editor.getDoc();
      tally.operations++;
      if (after !== before) tally.changed++;
      try {
        strictParse(after);
        // The model moved along by plain typing must equal a fresh read.
        const model = editor.view.state.field(modelField);
        expect(model.runs.map((r) => [r.from, r.to, r.block.from, r.block.to])).toEqual(parseModel(after).runs.map((r) => [r.from, r.to, r.block.from, r.block.to]));
        // Several separate keystrokes (a marker) or a two-ended drag are not one local edit.
        if (op !== "marker" && op !== "drag") assertLocal(before, after, touched[0], touched[1]);
        else if (start.includes("<head>")) expect(after.slice(0, after.indexOf("<body>"))).toBe(start.slice(0, start.indexOf("<body>")));
        expect(complaints.map((c) => JSON.stringify(c)), "the editor logged a warning or an error").toEqual([]);
        if (step % 90 === 89) assertReversible(editor, start);
      } catch (cause) {
        // HNE_DUMP=dir saves the failing step for replaying by hand.
        const dump = process.env["HNE_DUMP"];
        if (dump) writeFileSync(`${dump}/${name}-${seed}.json`, JSON.stringify({ before, from, to, touched, spec, op, step, after, complaints: complaints.map(String), cause: String(cause) }, null, 1));
        const recent = log.slice(-6).join("\n  ");
        throw new Error(`note "${name}", seed ${seed}, step ${step}\n  ${recent}\nbefore: ${JSON.stringify(before)}\nafter: ${JSON.stringify(after)}\n${cause}`);
      }
      // Keep notes small enough that the run stays quick.
      if (after.length > 2500) editor.view.dispatch({ changes: { from: after.length >> 2, to: (after.length * 3) >> 2 }, userEvent: "delete.selection" });
    }
    assertReversible(editor, start);
  } finally {
    warn.mock.restore();
    error.mock.restore();
    editor.destroy();
  }
}

describe("random live-mode editing", () => {
  const tally: Tally = { operations: 0, changed: 0 };

  it.each(NOTES)("keeps tags balanced, stays local and undoes exactly: %s", (name, start) => {
    // The note must pass the checker before anything is blamed on an edit.
    expect(() => strictParse(start)).not.toThrow();
    for (let round = 0; round < 2; round++) hammer(name, start, BASE_SEED + round * 7919 + start.length, tally);
  });

  it("actually changed the notes it was given", () => {
    expect(tally.operations).toBeGreaterThanOrEqual(2000);
    expect(tally.changed).toBeGreaterThan(tally.operations / 3);
  });
});

describe("the strict checker", () => {
  it.each([["<p>a"], ["<p><em>a</p></em>"], ["<li>a</li>"], ["<p><ul></ul></p>"], ["<ul>a</ul>"], ["<p>a <b</p>"], ["a & b"]])("rejects %j", (bad) => {
    expect(() => strictParse(bad)).toThrow();
  });
});
