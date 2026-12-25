// Fixing a typo at the end of a finished link. Text typed at a link's edge goes outside it,
// except straight after a Backspace or Delete took a character from inside: then the letters
// typed at its right edge are the correction, and go in the link.

import { Prec, StateEffect, StateField, type Extension, type Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { chain } from './chain.ts';
import { insertMarkup, insertText, type Edit } from './edits.ts';
import { escapeText } from './markup.ts';
import { parseModel, type Elem, type Model } from './model.ts';
import { applyChanges } from './patch.ts';
import { modelField, setPending } from './state.ts';
import { linkEdge } from './units.ts';

/** What can be part of the word being corrected. A space or a stop belongs to the sentence. */
const LETTERS = /^[\p{L}\p{M}\p{N}'\u2019-]*/u;

/** Keys that leave the correction going: deletes, and those that only start something. */
const CARRIES_ON = new Set(["Backspace", "Delete", "Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "Dead", "Process", "Unidentified"]);

/** Something other than typing has happened. */
const endMend = StateEffect.define<null>();

/** True when a change took something that could be seen from inside this link. */
function erasedFrom(tr: Transaction, link: Elem): boolean {
  // A phone keyboard can shorten or rewrite a word as though it were typing.
  if (!["input.type", "delete.backward", "delete.forward"].some((event) => tr.isUserEvent(event))) return false;
  let hit = false;
  tr.changes.iterChanges((from, to, at) => {
    const taken = tr.startState.sliceDoc(from, to).replace(/<!--[\s\S]*?-->|<[^>]*>/g, "");
    hit ||= at >= link.openTo && at <= link.closeFrom && taken !== "";
  });
  return hit;
}

/** Where the caret is while a link is being mended: inside its right edge. Null otherwise. */
export const mending = StateField.define<number | null>({
  create: () => null,
  update(at, tr) {
    if (tr.effects.some((e) => e.is(endMend) || e.is(setPending))) return null;
    const { head, empty } = tr.state.selection.main;
    if (!tr.docChanged) return empty && head === at ? at : null;
    const edge = empty ? linkEdge(tr.state.field(modelField), head) : null;
    if (!edge?.end) return null;
    return (at !== null && tr.isUserEvent("input.type")) || erasedFrom(tr, edge.link) ? head : null;
  },
});

/** True when text arriving at `pos` belongs to the link being mended. */
export function mends(model: Model, pos: number, mendAt: number | null): boolean {
  if (mendAt === null) return false;
  const edge = linkEdge(model, pos);
  return !!edge?.end && edge.link === linkEdge(model, mendAt)?.link;
}

/** The letters go into the link; whatever follows the first other sign goes after it. */
export function mendedText(model: Model, at: number, text: string): Edit {
  const letters = LETTERS.exec(text)![0];
  if (!letters) return insertText(model, at, at, text);
  const first = insertMarkup(model, at, at, escapeText(letters), undefined, true);
  const rest = text.slice(letters.length);
  if (!rest) return first;
  const next = parseModel(applyChanges(model.source, first.changes));
  return chain(model, first, insertText(next, first.cursor, first.cursor, rest));
}

const carriesOn = (event: KeyboardEvent): boolean =>
  event.isComposing || CARRIES_ON.has(event.key) ||
  // AltGr, which arrives as Ctrl with Alt, types letters.
  (event.key.length === 1 && LETTERS.exec(event.key)![0] !== "" && !event.metaKey && (!event.ctrlKey || event.altKey));

function stop(view: EditorView): void {
  if (view.state.field(mending) !== null) view.dispatch({ effects: endMend.of(null) });
}

/** Any other key, or a press even where the caret stands, ends the mending. */
export const mendEvents: Extension = Prec.highest(EditorView.domEventHandlers({
  keydown: (event, view) => { if (!carriesOn(event)) stop(view); return false; },
  mousedown: (_event, view) => { stop(view); return false; },
}));
