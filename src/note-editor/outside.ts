// Which steps of the history no longer have a place. The history moves a step's place through a
// change made elsewhere, which is right where that change only put text in beside words the step
// is to take out: those are the writer's still. It is not where it took out some of them, as what
// is left is part of a new sentence, nor where the step is to put words back and others stand
// there now. So each step carries how many such changes there had been when it was made, and is
// held against what came later (guard.ts passes over one that is not to be done).
import { StateEffect, StateField, Transaction } from '@codemirror/state';
import { draftField } from './draft.ts';
import { throughCell } from './state.ts';

/** `over`: it took text out, and did not only put some in. */
interface Written { from: number; to: number; nth: number; over: boolean }

const isOutside = (tr: Transaction): boolean =>
  tr.docChanged && tr.annotation(Transaction.addToHistory) === false && !tr.effects.some((e) => e.is(throughCell));

/** What came from outside: how many times, and where each stands by now. */
export const written = StateField.define<{ count: number; at: readonly Written[] }>({
  create: () => ({ count: 0, at: [] }),
  update({ count, at }, tr) {
    if (!tr.docChanged) return { count, at };
    const moved = at.map(({ from, to, ...rest }) => ({ from: tr.changes.mapPos(from, -1), to: tr.changes.mapPos(to, 1), ...rest }));
    if (!isOutside(tr)) return { count, at: moved };
    tr.changes.iterChangedRanges((was, wasTo, from, to) => { moved.push({ from, to, nth: count, over: wasTo > was }); });
    return { count: count + 1, at: moved };
  },
});

const madeAfter = StateEffect.define<number>();

/** Whether a step is one of a link being typed or made, which are held to the link's own rules (draft.ts) and stand or go together. */
const ofLink = (tr: Transaction): boolean =>
  tr.isUserEvent("input.complete") || [tr.startState, tr.state].some((at) => !!at.field(draftField, false));

/** What the history keeps with a step of the writer's. */
export const madeNow = (tr: Transaction): StateEffect<unknown>[] => (ofLink(tr) ? [] : [madeAfter.of(tr.startState.field(written).count)]);

/** Whether an undo or redo would write where text has come from outside since its step was made, or has nothing left to write. */
export function writtenOver(tr: Transaction): boolean {
  const made = tr.effects.flatMap((e) => (e.is(madeAfter) ? [e.value] : []));
  if (!made.length) return false;
  const since = tr.startState.field(written).at.filter(({ nth }) => nth >= Math.min(...made));
  let is = !tr.docChanged;
  tr.changes.iterChanges((from, to, _from, _to, put) => {
    is ||= since.some((there) => from <= there.to && to >= there.from && (there.over || put.length > 0));
  });
  return is;
}
