// Which steps of the history no longer have a place. The history moves a step's place through a
// change made elsewhere, which is right where that change only put text in beside words the step
// is to take out: those are the writer's still. It is not where it took out some of them, as what
// is left is part of a new sentence, nor where the step is to put words back and others stand
// there now. So each step carries how many such changes there had been when it was made, and is
// held against what came later (guard.ts passes over one that is not to be done).
import { Annotation, Facet, StateEffect, StateField, Transaction } from '@codemirror/state';
import { draftField } from './draft.ts';
import type { Range } from './model.ts';
import { throughCell } from './state.ts';

/**
 * Whether a step is worked out anew by its maker, for the note as it then stands, whenever it
 * comes back (a property's, in the hoard). Such a step has a place always, so none is judged here.
 */
export const ownRule = Facet.define<(tr: Transaction) => boolean>();
/** A change that puts such a step right as it comes back: a part of the step, and not from outside. */
export const ofStep = Annotation.define<true>();

/** `over`: it took text out, and did not only put some in. */
interface Written { from: number; to: number; nth: number; over: boolean }

const isOutside = (tr: Transaction): boolean =>
  tr.docChanged && tr.annotation(Transaction.addToHistory) === false && !tr.annotation(ofStep) && !tr.effects.some((e) => e.is(throughCell));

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
export const madeNow = (tr: Transaction): StateEffect<unknown>[] => (ofLink(tr) || tr.startState.facet(ownRule).some((is) => is(tr)) ? [] : [madeAfter.of(tr.startState.field(written).count)]);

/** What the history keeps with a step passed over. It never changed the note, so there is no more to undo or redo of it. */
export const passed: StateEffect<unknown> = madeAfter.of(-1);
export const wasPassed = (tr: Transaction): boolean => tr.effects.some((e) => e.is(madeAfter) && e.value === -1);

/** Whole tags that stand by themselves, as those of a note's properties do: words beside them never run into them. */
const ALONE = /^(?:\s*<(?:meta|link)\b[^<>]*>)+\s*$/i;

/** Whether a step only puts in or takes out such tags, and beside text from outside. */
function beside(tags: string, { from, to }: Range, there: Written): boolean {
  return ALONE.test(tags) && (there.to <= from || there.from >= to);
}

/** Whether an undo or redo would write where text has come from outside since its step was made, or has nothing left to write. */
export function writtenOver(tr: Transaction): boolean {
  const made = tr.effects.flatMap((e) => (e.is(madeAfter) ? [e.value] : []));
  if (!made.length) return false;
  const since = tr.startState.field(written).at.filter(({ nth }) => nth >= Math.min(...made));
  let is = !tr.docChanged;
  tr.changes.iterChanges((from, to, _from, _to, put) => {
    const [gone, come] = [tr.startState.sliceDoc(from, to), put.sliceString(0, put.length, "\n")];
    is ||= since.some((there) => from <= there.to && to >= there.from && (there.over || come !== "") && !beside(gone + come, { from, to }, there));
  });
  return is;
}
