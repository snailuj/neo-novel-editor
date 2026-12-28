// An undo or redo that waits. A step can stand for something kept outside the note too, such as a
// status that is also written in another note's file: the page takes that back first, holds the
// step until it is done, and then asks for the undo again. The history pops past every filter,
// so this is asked before the note is told.
//
// Asked for again it comes late, and the writer may be typing by then. The history would put the
// caret where that change was made, so such a step leaves it in the words it is in.

import { Facet, Transaction } from '@codemirror/state';

/** What becomes of an undo or redo: it waits, or it goes and the caret stays; null for one like any other. */
export type Held = "waits" | "caret stays" | null;

export const holdsUndo = Facet.define<(tr: Transaction) => Held>();

/** The caret back where it was before a step, moved only as the words around it are. */
function caretKept(tr: Transaction): Transaction {
  const { anchor, head } = tr.startState.selection.main;
  const now = (pos: number) => tr.changes.mapPos(pos, -1);
  return tr.state.update({ selection: { anchor: now(anchor), head: now(head) }, annotations: Transaction.addToHistory.of(false), filter: false });
}

/** Leaves out the undos and redos that the page holds, and keeps the caret in place through those it lets go late. */
export const unheld = (trs: readonly Transaction[]): readonly Transaction[] => trs.flatMap((tr) => {
  if (!tr.isUserEvent("undo") && !tr.isUserEvent("redo")) return [tr];
  const says = tr.startState.facet(holdsUndo).map((holds) => holds(tr));
  if (says.includes("waits")) return [];
  return says.includes("caret stays") ? [tr, caretKept(tr)] : [tr];
});
