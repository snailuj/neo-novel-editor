// What the editor holds of a note against a fresh read of its text: after any step at all,
// a refused undo or redo too, the two are the same.

import { expect } from './kit.ts';
import { gridOf } from '../../../src/note-editor/cell-state.ts';
import { readGrid, type Grid } from '../../../src/note-editor/grid.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { parseModel, type Elem, type Model } from '../../../src/note-editor/model.ts';
import { modelField } from '../../../src/note-editor/state.ts';

const elem = (e: Elem) => [e.tag, e.role, e.from, e.openTo, e.closeFrom, e.to, e.closed, e.parent?.tag, e.parent?.from, e.attrs["name"]];

/** A model as plain data, without the object links. */
export const plain = (model: Model) => ({
  source: model.source,
  body: model.body,
  elements: model.elements.map(elem),
  blocks: model.blocks.map(elem),
  comments: model.comments,
  runs: model.runs.map((r) => [r.from, r.to, r.pre, elem(r.block), r.task && elem(r.task), r.inlines.map(elem), model.elements.includes(r.block) || r.block === model.root]),
  linked: model.elements.every((e) => e.parent!.children.includes(e)),
});

/** A table's cells without what is kept of an earlier read: a space in its first tag makes it a text not seen before. */
export function readAfresh(source: string): Grid | null {
  const grid = readGrid(source.replace(/^<table/i, '$& '));
  return grid && {
    ...grid,
    source,
    cells: grid.cells.map((c) => ({ ...c, start: c.start - 1, from: c.from - 1, to: c.to - 1, end: c.end - 1 })),
    rows: grid.rows.map((r) => r && { start: r.start - 1, from: r.from - 1, to: r.to - 1, end: r.end - 1 }),
  };
}

/** Holds the editor's model, its blocks, positions and table cells, to what a fresh read gives. */
export function assertHeld(editor: HtmlEditor): void {
  const [doc, held] = [editor.getDoc(), editor.view.state.field(modelField)];
  const { from, to } = editor.view.state.selection.main;
  expect(from <= to, `the selection's ends are crossed, ${from} to ${to}`).toBe(true);
  expect(plain(held), 'the model held is not what the text reads as').toEqual(plain(parseModel(doc)));
  for (const table of held.blocks.filter((b) => b.tag === 'table')) {
    expect(gridOf(held, table), 'the cells held are not what the text reads as').toEqual(readAfresh(doc.slice(table.from, table.to)));
  }
}
