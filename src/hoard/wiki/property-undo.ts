// Taking back a change to a note's property, and putting it back. The change is a step of the
// note's own history, in order with the words typed, and with nothing changed since the history
// puts back the very letters. A change from outside NEO moves what the history holds, though, and
// letters moved into or beside a tag break it. So each step also says which property it is of and
// what the head was: when it comes back it is worked out again for that property as the note now
// stands, and where the history's letters are not that, they are put right within the same call,
// before anything is drawn or saved.
//
// The letters stay in the history, rather than only the property's name and values, for the steps
// before this one: text typed in the raw HTML of the same tag is placed by them, and would be
// dropped if the tag seemed to be changed from outside.
import { invertedEffects, isolateHistory } from '@codemirror/commands';
import { ChangeSet, StateEffect, Transaction, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { headOf, moveProperty, type PropertyChange } from '../../librarian/note-props.ts';
import { differences } from '../../note-editor/patch.ts';
import { trusted } from '../../note-editor/state.ts';

/** The property a transaction changes, and the head on each side of it. */
const changed = StateEffect.define<PropertyChange>();

/** A step taken back or put back: `kept` where the property was changed outside since, and stays as it is. */
export interface Taken { key: string; kept: boolean }

/** The note's text from `was` to `now`, which differ in one property, as one step of its history; null for none. */
export function propertyChange(key: string, was: string, now: string): TransactionSpec | null {
  // each tag by itself: what the history holds of the tags between is not to be moved by it
  const changes = differences(was, now);
  return changes.length === 0 ? null : {
    changes, effects: changed.of({ key, from: headOf(was), to: headOf(now) }),
    annotations: [trusted.of(true), isolateHistory.of('full')],
  };
}

const turned = invertedEffects.of((tr) => tr.effects.flatMap((e) => (e.is(changed) ? [changed.of({ key: e.value.key, from: e.value.to, to: e.value.from })] : [])));

/** The note with the property as the step would have it, or null where it is not the step's any more. */
function asItStands(html: string, change: PropertyChange): string | null {
  try {
    return moveProperty(html, change);
  } catch (err) {
    console.error('hoard: page column: a property was not taken back', { key: change.key }, err);
    return null;
  }
}

/** What a step of the history that has just been taken back or put back did, and what puts its text right, if it is not. */
function judged({ transactions, state }: ViewUpdate): { step: Taken; right: TransactionSpec | null } | null {
  const i = transactions.findIndex((tr) => (tr.isUserEvent('undo') || tr.isUserEvent('redo')) && tr.effects.some((e) => e.is(changed)));
  if (i === -1) return null;
  const { startState, effects } = transactions[i]!;
  const change = effects.find((e) => e.is(changed))!.value as PropertyChange;
  const was = startState.sliceDoc();
  const want = asItStands(was, change);
  const step = { key: change.key, kept: want === null };
  if (state.sliceDoc() === (want ?? was)) return { step, right: null };
  // by way of the text before the step, so that no word but the step's is touched
  const undoing = transactions.slice(i).map((tr) => tr.changes).reduce((all, next) => all.compose(next)).invert(startState.doc);
  // the editor splits lines by \n only, and with no word of that a \r\n put in would lose its \r
  const changes = undoing.compose(ChangeSet.of(differences(was, want ?? was), was.length, '\n'));
  return { step, right: { changes, annotations: [trusted.of(true), Transaction.addToHistory.of(false)], ...(want === null && { selection: startState.selection }) } };
}

/**
 * For the note's editor. `follow` hears of each change to the text once it is as it is to be, so
 * it reads the editor's own state; `step` is the property taken back or put back by it.
 */
export function propertySteps(follow: (update: ViewUpdate, step: Taken | null) => void): Extension {
  return [turned, EditorView.updateListener.of((update) => {
    const found = judged(update);
    if (found?.right) update.view.dispatch(found.right);
    if (found || update.docChanged) follow(update, found?.step ?? null);
  })];
}
