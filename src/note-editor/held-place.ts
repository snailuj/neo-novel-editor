// A place in a note held for something still on its way there, a template being read say. It is kept
// in the editor's state, so that an undo or redo puts it back exactly where it was among the words.
//
// - Before-Stays-Before: words that stood before the place as it was held stay before it, whatever is
//   undone and redone. What the writer puts at it since goes after it; words another hand adds there
//   go on the text before it, so that no word is cut in two.
// - What was chosen is given up once it, or anything touching it, has changed; the place is then after
//   it, or after what the writer put in its stead.

import { invertedEffects, isolateHistory } from '@codemirror/commands';
import { ChangeSet, StateEffect, StateField, Transaction, type EditorState, type Extension, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { landing } from './edits.ts';
import type { Model, Range } from './model.ts';
import { differences } from './patch.ts';
import { modelField } from './state.ts';
import { isBlank, runAt } from './units.ts';

/** What a place was in as it was held: a block with words, or an empty one at the top of the body or further in, or no text at all. */
export type Began = 'words' | 'empty' | 'empty-inside' | 'nowhere';

interface Spot extends Range {
  left: boolean;
  /** The writer put something in the stead of the words that ended here: what they type on is that too. */
  over: boolean;
  began: Began;
}

type Held = ReadonlyMap<HeldPlace, Spot>;
const put = StateEffect.define<{ place: HeldPlace; spot: Spot | null }>();
/** Kept by the history: the places, and the text they were in, that an undo or redo goes back to. */
const wasIn = StateEffect.define<{ held: Held; doc: Text }>();

const heldField = StateField.define<Held>({
  create: () => new Map(),
  update(held, tr) {
    const next = held.size && (tr.docChanged || tr.selection) ? new Map([...held].map(([place, spot]) => [place, follow(place, spot, tr)])) : new Map(held);
    for (const effect of tr.effects) {
      if (!effect.is(put)) continue;
      const { place, spot } = effect.value;
      if (spot) next.set(place, spot);
      else next.delete(place);
    }
    return next;
  },
});

export const heldPlaces: Extension = [heldField, invertedEffects.of(({ docChanged, startState }) => {
  const held = startState.field(heldField);
  return docChanged && held.size ? [wasIn.of({ held, doc: startState.doc })] : [];
})];

export class HeldPlace implements Range {
  readonly #view: EditorView;
  constructor(view: EditorView) {
    this.#view = view;
    // a group of history ends here, so that no undo goes back past the pick by half a step
    view.dispatch({ effects: put.of({ place: this, spot: spotOf(view.state) }), annotations: isolateHistory.of('full') });
  }

  get #spot(): Spot | undefined { return this.#view.state.field(heldField).get(this); }
  get from(): number { return this.#spot?.from ?? 0; }
  get to(): number { return this.#spot?.to ?? 0; }
  get began(): Began { return this.#spot?.began ?? 'words'; }
  /** The writer has typed, or moved the caret, since. */
  get left(): boolean { return this.#spot?.left ?? false; }
  /** The editor has gone on to another note, or the place was released. */
  get lost(): boolean { return !this.#spot; }

  /** Follows no more edits. */
  release(): void {
    if (!this.lost) this.#view.dispatch({ effects: put.of({ place: this, spot: null }) });
  }
}

/** Where the caret is, or what is chosen. A caret between two blocks stands for the text beside it. */
function spotOf(state: EditorState): Spot {
  const { from, to } = state.selection.main;
  const model = state.field(modelField, false);
  if (!model || from < to || inert(model, from)) return { from, to, left: false, over: false, began: 'words' };
  const at = landing(model, from);
  return { from: at, to: at, left: false, over: false, began: begins(model, at) };
}

/** Whether a place is in a table, or another block that is no text of the note's own. */
export const inert = (model: Model, at: number): boolean => model.blocks.some((b) => b.from < at && at < b.to);

function begins(model: Model, at: number): Began {
  const run = runAt(model, at);
  if (!run || (run.block === model.root && isBlank(model, run))) return 'nowhere';
  // the empty title of a note is the writer's to fill, and nothing goes before it
  if (!isBlank(model, run) || run.block.tag === 'h1') return 'words';
  return run.block.parent === model.root ? 'empty' : 'empty-inside';
}

type By = 'writer' | 'history' | 'outside';

function follow(place: HeldPlace, spot: Spot, tr: Transaction): Spot {
  const by: By = tr.annotation(Transaction.addToHistory) === false ? 'outside' : tr.isUserEvent('undo') || tr.isUserEvent('redo') ? 'history' : 'writer';
  const left = spot.left || (by !== 'outside' && (tr.docChanged || !tr.newSelection.eq(tr.startState.selection)));
  if (!tr.docChanged) return { ...spot, left };
  // of the steps one undo takes back, the first is the last here
  const back = tr.effects.findLast((e) => e.is(wasIn) && e.value.held.has(place))?.value as { held: Held; doc: Text } | undefined;
  if (!back) return { ...moved(spot, tr, by), left };
  const then = { ...back.held.get(place)!, left };
  if (back.doc.eq(tr.newDoc)) return then;
  // another hand has been in the note since: the place is among what this put in at it
  const swap = swapAt(tr, spot.to);
  if (!swap?.come) return { ...moved(spot, tr, by), left };
  const since = ChangeSet.of(differences(back.doc.toString(), tr.newDoc.toString()), back.doc.length, '\n');
  const at = Math.max(swap.from, Math.min(swap.from + swap.come.length, since.mapPos(then.to, -1)));
  return { ...then, from: at, to: at };
}

/** What a change put in at a place, and instead of what. */
interface Swap { from: number; gone: string; come: string; /** how much of what went was before the place */ before: number }

function swapAt({ changes, startState }: Transaction, at: number): Swap | null {
  let swap: Swap | null = null;
  changes.iterChanges((fromA, toA, from, _to, insert) => {
    if (fromA <= at && at <= toA) swap = { from, gone: startState.sliceDoc(fromA, toA), come: insert.toString(), before: at - fromA };
  });
  return swap;
}

function moved(spot: Spot, tr: Transaction, by: By): Spot {
  const { changes } = tr;
  const { from, to } = spot;
  let { over } = spot;
  if (from < to) {
    let [touched, cut] = [false, false];
    changes.iterChangedRanges((a, b) => {
      touched ||= a <= to && b >= from;
      cut ||= a < to && b > from;
    });
    if (!touched) return { ...spot, from: changes.mapPos(from, 1), to: changes.mapPos(to, -1) };
    over = cut && by === 'writer';
  }
  const swap = swapAt(tr, to);
  let at = swap ? swap.from : changes.mapPos(to, -1);
  if (swap?.gone && swap.before && swap.come) [at, over] = instead(swap, over, by);
  else if (swap && !swap.gone) at += beside(swap, tr, over, by);
  return { ...spot, from: at, to: at, over };
}

/** How much of what was put in at a place is before it: none, but for words that stood there already, or that another hand wrote on there. */
function beside({ from, come }: Swap, { newSelection }: Transaction, over: boolean, by: By): number {
  // words from before the place was held, whose caret says on which side of them the writer was
  const caret = newSelection.main.to - from;
  if (by === 'history') return caret >= 0 && caret <= come.length ? caret : come.length;
  if (over) return come.length;
  return by === 'outside' ? /^[^<>]*/.exec(come)![0].length : 0;
}

const wordsOf = (html: string): string => html.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/** The place where something came instead of what was before it, and whether the writer typed that over the words that ended there. */
function instead({ from, gone, come, before }: Swap, over: boolean, by: By): [number, boolean] {
  const isLast = before === gone.length;
  const words = wordsOf(gone.slice(0, before));
  // typed over words on both sides of it, which are gone
  if (by === 'writer' && !isLast && !wordsOf(come).startsWith(words)) return [from, over];
  if (!words) return [isLast && !wordsOf(come) ? from + come.length : from, over];
  const at = ChangeSet.of(differences(gone, come), gone.length, '\n').mapPos(before, -1);
  return [from + at, over || (by === 'writer' && isLast && wordsOf(gone) !== wordsOf(come))];
}
