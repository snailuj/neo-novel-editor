// A place in a note held for something still on its way there, a template being read say. It goes
// along with the words round it. What is typed at it goes after it; what was chosen there is given
// up once any of it has changed, and the place is then after what came instead.

import { Transaction } from '@codemirror/state';
import type { Range } from './model.ts';

export class HeldPlace implements Range {
  from: number;
  to: number;
  /** The writer has typed, or moved the caret, since. */
  left = false;
  /** The editor has gone on to another note. */
  lost = false;
  /** After what was chosen, and all that was typed at its end. */
  #after: number;
  /** What was chosen has changed, so the place is after it from now on. */
  #kept = false;

  /** Follows no more edits. */
  readonly release: () => void;

  constructor({ from, to }: Range, release: (place: HeldPlace) => void) {
    this.release = () => { release(this); };
    [this.from, this.to, this.#after] = [from, to, to];
  }

  follow(tr: Transaction): void {
    const outside = tr.annotation(Transaction.addToHistory) === false;
    if (!outside && (tr.docChanged || !tr.newSelection.eq(tr.startState.selection))) this.left = true;
    const isChosen = this.from < this.to;
    if (isChosen) tr.changes.iterChangedRanges((from, to) => { this.#kept ||= from < this.to && to > this.from; });
    this.#after = tr.changes.mapPos(this.#after, 1);
    const from = tr.changes.mapPos(this.from, isChosen ? 1 : -1);
    [this.from, this.to] = this.#kept ? [this.#after, this.#after] : [from, Math.max(from, tr.changes.mapPos(this.to, -1))];
  }
}
