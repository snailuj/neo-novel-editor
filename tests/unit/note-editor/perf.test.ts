// A 100 KB note must take a keystroke within one frame. This times the work the
// editor adds (filter, model, picture); scripts/browser-check.mjs times the
// whole keystroke in Chromium.

import { describe, expect, it } from './kit.ts';
import { EditorState } from '@codemirror/state';
import { cells } from '../../../src/note-editor/cells.ts';
import { decorations } from '../../../src/note-editor/decorate.ts';
import { editFilter } from '../../../src/note-editor/filter.ts';
import { modelField, pending, revealed, throughCell, trusted } from '../../../src/note-editor/state.ts';
import { bigNote } from './notes.ts';

describe("a 100 KB note", () => {
  it("takes a letter typed in one of its tables in under 16 ms", () => {
    const rows = Array.from({ length: 60 }, (_, i) => `<tr><td>${i} May</td><td>05:10</td><td>three strokes of the <b>bell</b></td><td></td></tr>`);
    const table = `<table>\n<tr><th>Day</th><th>High</th><th>Bell</th><th>Log</th></tr>\n${rows.join("\n")}\n</table>\n`;
    const plain = bigNote(100);
    const middle = plain.indexOf("<h2>", plain.length / 2);
    const doc = plain.slice(0, middle) + table + plain.slice(middle);
    let state = EditorState.create({ doc, extensions: [modelField, revealed, pending, decorations, editFilter, cells] });
    const cell = doc.indexOf("three strokes", middle + table.length / 2);
    const times: number[] = [];
    for (let i = 0; i < 40; i++) {
      const start = performance.now();
      state = state.update({
        changes: { from: cell + 5 + i, insert: "x" }, selection: { anchor: cell + 6 + i }, userEvent: "input.type",
        effects: throughCell.of(cell), annotations: trusted.of(true),
      }).state;
      state.field(modelField);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(`100 KB keystroke in a table cell, editor work only: median ${times[20]!.toFixed(1)} ms, slowest tenth from ${times[36]!.toFixed(1)} ms`);
    expect(state.sliceDoc(cell, cell + 48)).toBe(`three${"x".repeat(40)} st`);
    expect(times[20]).toBeLessThan(16);
  });

  it("takes a typed letter in under 16 ms", () => {
    const doc = bigNote(100);
    expect(doc.length).toBeGreaterThan(100 * 1024);
    let state = EditorState.create({ doc, extensions: [modelField, revealed, pending, decorations, editFilter] });
    let at = doc.indexOf("lamp oil and", doc.length / 2) + 4;
    const times: number[] = [];
    for (let i = 0; i < 40; i++, at++) {
      const start = performance.now();
      state = state.update({ changes: { from: at, insert: "x" }, selection: { anchor: at + 1 }, userEvent: "input.type" }).state;
      state.field(modelField);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(`100 KB keystroke, editor work only: median ${times[20]!.toFixed(1)} ms, slowest tenth from ${times[36]!.toFixed(1)} ms`);
    expect(state.field(modelField).source.length).toBe(doc.length + 40);
    expect(times[20]).toBeLessThan(16);
  });
});
