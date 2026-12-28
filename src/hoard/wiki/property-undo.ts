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
import { type PropertyTag, propertyTags } from '../../librarian/html-note.ts';
import { headOf, keyOf, moveProperty, type PropertyChange } from '../../librarian/note-props.ts';
import { ofStep, ownRule } from '../../note-editor/outside.ts';
import { type Change, difference, differences } from '../../note-editor/patch.ts';
import { trusted } from '../../note-editor/state.ts';

/** The property a transaction changes, and the head on each side of it. */
const changed = StateEffect.define<PropertyChange>();

/** A step taken back or put back: `kept` where the property was changed outside since, and stays as it is. */
export interface Taken { key: string; kept: boolean }

type Pair = readonly [PropertyTag, PropertyTag];

/** Which tag of one stretch is which of another: each in its place where there are as many, or else those that read the same, in order. */
function paired(was: string, now: string, mine: PropertyTag[], theirs: PropertyTag[]): Pair[] {
  if (mine.length === theirs.length) return mine.map((tag, i) => [tag, theirs[i]!]);
  let next = 0;
  return mine.flatMap((tag): Pair[] => {
    const same = theirs.findIndex((put, i) => i >= next && now.slice(put.at, put.end) === was.slice(tag.at, tag.end));
    if (same === -1) return [];
    next = same + 1;
    return [[tag, theirs[same]!]];
  });
}

/**
 * Where two texts of a note differ that differ in one property and in the day, tag by tag. A
 * tag that is not theirs is never in a change, and one of theirs that has only a new value is
 * changed in its value alone. The history places letters typed in the raw HTML of a tag by
 * what stands round them, so they stay in that tag, whatever comes back before them.
 */
function tagByTag(key: string, was: string, now: string): Change[] {
  const [a, b] = [[...propertyTags(was)], [...propertyTags(now)]];
  const others = (tags: PropertyTag[], but: string[]) => tags.filter((tag) => !but.includes(keyOf(tag)));
  const alike = (but: string[]) => {
    const [mine, theirs] = [others(a, but), others(b, but)];
    return mine.map(keyOf).join('\n') === theirs.map(keyOf).join('\n') ? paired(was, now, mine, theirs) : null;
  };
  // a day the note had none of before, or has none of now, is a tag of the change's own
  const pairs = alike([key]) ?? alike([key, 'modified']);
  if (!pairs) return differences(was, now);
  const out: Change[] = [];
  let [i, j] = [0, 0];
  const until = (at: number, to: number, by: typeof difference | typeof differences) => {
    out.push(...[by(was.slice(i, at), now.slice(j, to)) ?? []].flat().map((c) => ({ ...c, from: c.from + i, to: c.to + i })));
    [i, j] = [at, to];
  };
  const past = (tag: PropertyTag, put: PropertyTag) => { until(tag.at, put.at, differences); until(tag.end, put.end, difference); };
  for (const [tag, put] of [...pairs, [undefined, undefined] as const]) {
    const mine = a.filter(({ at }) => at >= i && at < (tag?.at ?? Infinity));
    const theirs = b.filter(({ at }) => at >= j && at < (put?.at ?? Infinity));
    for (const own of paired(was, now, mine, theirs)) past(...own);
    if (tag) past(tag, put);
  }
  until(was.length, now.length, differences);
  return out;
}

/** The note's text from `was` to `now`, which differ in one property, as one step of its history; null for none. */
export function propertyChange(key: string, was: string, now: string): TransactionSpec | null {
  const changes = tagByTag(key, was, now);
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
  const whole = undoing.compose(ChangeSet.of(want === null ? [] : tagByTag(change.key, was, want), was.length, '\n'));
  // what the history has put back as it is to be stays, and with it the places of letters typed in it
  const changes: Change[] = [];
  whole.iterChanges((from, to, _from, _to, put) => {
    for (const c of differences(state.sliceDoc(from, to), put.sliceString(0, put.length, '\n'))) changes.push({ ...c, from: from + c.from, to: from + c.to });
  });
  return { step, right: { changes, annotations: [trusted.of(true), ofStep.of(true), Transaction.addToHistory.of(false)], ...(want === null && { selection: startState.selection }) } };
}

/**
 * For the note's editor. `follow` hears of each change to the text once it is as it is to be, so
 * it reads the editor's own state; `step` is the property taken back or put back by it.
 */
export function propertySteps(follow: (update: ViewUpdate, step: Taken | null) => void): Extension {
  return [turned, ownRule.of((tr) => tr.effects.some((e) => e.is(changed))), EditorView.updateListener.of((update) => {
    const found = judged(update);
    if (found?.right) update.view.dispatch(found.right);
    if (found || update.docChanged) follow(update, found?.step ?? null);
  })];
}
