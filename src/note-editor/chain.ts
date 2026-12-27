// Composing edits that were worked out one after another.

import { ChangeSet, type ChangeDesc } from '@codemirror/state';
import type { Edit } from './edits.ts';
import type { Model, Range } from './model.ts';
import type { Change } from './patch.ts';

export function changeList(set: ChangeSet): Change[] {
  const out: Change[] = [];
  set.iterChanges((from, to, _a, _b, insert) => out.push({ from, to, insert: insert.sliceString(0, insert.length, "\n") }));
  return out;
}

/** Two edits, the second made against the result of the first, as one. */
export function chain(model: Model, first: Edit, second: Edit): Edit {
  const one = ChangeSet.of(first.changes, model.source.length, "\n");
  const both = one.compose(ChangeSet.of(second.changes, one.newLength, "\n"));
  return { changes: changeList(both), cursor: second.cursor };
}

/** Where a position ends up, and on which side of what is put just there. */
export const moved = ({ source }: Model, { changes }: Edit, pos: number, side: -1 | 1): number => ChangeSet.of(changes, source.length, "\n").mapPos(pos, side);

/** From the first place some changes touch to the last, before them and after. */
export function extent(changes: ChangeDesc): { before: Range; after: Range } {
  const before = { from: Infinity, to: 0 };
  const after = { from: Infinity, to: 0 };
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    before.from = Math.min(before.from, fromA);
    before.to = Math.max(before.to, toA);
    after.from = Math.min(after.from, fromB);
    after.to = Math.max(after.to, toB);
  });
  return { before, after };
}
