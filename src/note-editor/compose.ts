// Text an input method composes: accents, Chinese or Japanese, a phone keyboard's words. The
// browser rewrites it many times before it is done, and starts again beside what it wrote if
// the text is moved meanwhile. mend.ts keeps it where it started; this makes a selection
// ready for it.

import { Prec, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { deleteRange, type Edit } from './edits.ts';
import type { Model, Range } from './model.ts';
import { inSource, modelField, trusted } from './state.ts';
import { isLink, linkOfWords, overStart, prevUnit, runAt, snap } from './units.ts';

/**
 * The deletion of a selection that is to be composed over beside a link. Left to it, the
 * browser puts the text in what remains of the selection's first word, which may be the
 * wrong side of the link. All of a link's words cannot go without the link, so one
 * character of them stays, `kept`, for the text to replace.
 */
function clearFirst(model: Model, a: number, b: number): { edit: Edit; kept: Range | null } | null {
  const to = snap(model, b, 1);
  const from = overStart(model, snap(model, a, -1), to);
  const run = runAt(model, from);
  if (!run || to > run.to || !run.inlines.some((e) => isLink(e) && e.from <= to && from <= e.to)) return null;
  const kept = linkOfWords(model, from, to) && prevUnit(model, run, to);
  return { edit: deleteRange(model, from, kept ? kept.from : Math.max(from, to)), kept };
}

function onStart(view: EditorView): void {
  const { from, to } = view.state.selection.main;
  if (from === to || view.state.readOnly || inSource(view.state)) return;
  const cleared = clearFirst(view.state.field(modelField), from, to);
  if (!cleared) return;
  const changes = view.state.changes(cleared.edit.changes);
  const { kept } = cleared;
  const selection = kept ? { anchor: changes.mapPos(kept.from, 1), head: changes.mapPos(kept.to, -1) } : { anchor: cleared.edit.cursor };
  view.dispatch({ changes, selection, userEvent: "delete.backward", annotations: trusted.of(true) });
}

export const composition: Extension = Prec.highest(EditorView.domEventObservers({ compositionstart: (_event, view) => onStart(view) }));
