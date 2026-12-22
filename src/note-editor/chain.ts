// Composing edits that were worked out one after another.

import { ChangeSet } from '@codemirror/state';
import type { Edit } from './edits.ts';
import type { Model } from './model.ts';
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
