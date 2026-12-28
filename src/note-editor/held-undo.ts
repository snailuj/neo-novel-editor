// An undo or redo that waits. A step can stand for something kept outside the note too, such as a
// status that is also written in another note's file: the page takes that back first, holds the
// step until it is done, and then asks for the undo again. The history pops past every filter,
// so this is asked before the note is told.

import { Facet, type Transaction } from '@codemirror/state';

/** Whether an undo or redo has to wait. */
export const holdsUndo = Facet.define<(tr: Transaction) => boolean>();

/** Leaves out the undos and redos that the page holds. */
export const unheld = (trs: readonly Transaction[]): readonly Transaction[] =>
  trs.filter((tr) => !(tr.isUserEvent("undo") || tr.isUserEvent("redo")) || !tr.startState.facet(holdsUndo).some((holds) => holds(tr)));
