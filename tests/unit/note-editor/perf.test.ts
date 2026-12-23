// A 100 KB note must take a keystroke within one frame. This times the work the
// editor adds (filter, model, picture); scripts/browser-check.mjs times the
// whole keystroke in Chromium.

import { describe, expect, it } from './kit.ts';
import { EditorState } from '@codemirror/state';
import { decorations } from '../../../src/note-editor/decorate.ts';
import { editFilter } from '../../../src/note-editor/filter.ts';
import { modelField, pending, revealed } from '../../../src/note-editor/state.ts';
import { bigNote } from './notes.ts';

describe("a 100 KB note", () => {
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
