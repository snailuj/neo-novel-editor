// When a link being typed is left. A caret moved out of it, a press or the focus elsewhere in
// the page are one event, and it is the note's own editor that answers it for its table cells
// too: it is there when the cell's small editor has gone.

import { redo, undo } from '@codemirror/commands';
import type { Extension, TransactionSpec } from '@codemirror/state';
import { EditorView, ViewPlugin, type PluginValue, type ViewUpdate } from '@codemirror/view';
import { editorAtCaret, placeOf } from './cell-state.ts';
import { leave, take } from './draft-edits.ts';
import { lost, readDraft, type Reading } from './draft.ts';
import { toName } from './links.ts';
import { letGo } from './mend.ts';
import { throughCell } from './state.ts';

/** The note's own edit of a draft, held to the cell that is in like any edit made there. */
function edit(note: EditorView, { draft }: Reading, spec: TransactionSpec): void {
  const place = spec.changes ? placeOf(note.state, draft.from, draft.to) : null;
  note.dispatch(spec, ...(place ? [{ effects: throughCell.of(place.from) }] : []));
}

/** Leaves the link being typed in a note, if there is one. */
export function leaveDraft(note: EditorView): void {
  const r = readDraft(note.state);
  if (r) edit(note, r, leave(note.state, r));
}

class Leaving implements PluginValue {
  /** The button is down on the note. A draft that got shorter then would move the text from under it. */
  private pressing = false;
  /** Undo or redo has changed the note, and what it brought back is still to be looked at. */
  private undone = false;

  /** What goes on from a step that put back a draft's characters but no draft. */
  private goOn: typeof undo | null = null;

  private readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
    for (const [type, answer] of this.events) view.dom.ownerDocument.addEventListener(type, answer, true);
  }

  /** Before the caret's cell answers an undo, which can move the caret once more. */
  update({ transactions }: ViewUpdate): void {
    const back = transactions.find((tr) => tr.isUserEvent("undo") || tr.isUserEvent("redo"));
    if (!back) return;
    this.undone = true;
    this.goOn = lost(back) ? (back.isUserEvent("undo") ? undo : redo) : null;
  }

  destroy(): void {
    for (const [type, answer] of this.events) this.view.dom.ownerDocument.removeEventListener(type, answer, true);
  }

  private readonly down = ({ target }: Event): void => {
    this.pressing = this.view.dom.contains(target as Node);
    if (!this.pressing) this.goElsewhere();
  };

  private readonly up = (): void => {
    if (!this.pressing) return;
    this.pressing = false;
    this.soon();
  };

  /** Another window is not elsewhere: the writer may be fetching an address. */
  private readonly focus = ({ target }: Event): void => { if (!this.view.dom.contains(target as Node)) this.goElsewhere(); };
  private readonly soon = (): void => { setTimeout(() => this.check(), 0); };

  private readonly events: readonly [string, (event: Event) => void][] = [
    ["mousedown", this.down], ["mouseup", this.up], ["dragend", this.up], ["focusin", this.focus], ["compositionend", this.soon],
  ];

  private goElsewhere(): void {
    letGo(editorAtCaret(this.view));
    leaveDraft(this.view);
  }

  /** The caret has moved, or what is around it. A draft that undo has brought back is returned to, not left again. */
  check(): void {
    const { view, undone, goOn } = this;
    this.goOn = null;
    // a name and signs are no words of the note, so undo goes on to before them, and redo to after them
    if (goOn?.(view)) return;
    this.undone = false;
    const r = readDraft(view.state);
    if (!r || this.pressing || editorAtCaret(view).compositionStarted) return;
    const strayed = r.part === "words" && !r.draft.chosen?.taken;
    if (undone && (strayed || r.part === "outside")) toName(view);
    else if (r.part === "outside") leaveDraft(view);
    // going into the words takes the highlighted note, as "|" does
    else if (strayed) edit(view, r, take(view.state, r, "stay") ?? {});
  }
}

const leaver = ViewPlugin.fromClass(Leaving);

export const leaving: Extension = [
  leaver,
  EditorView.updateListener.of(({ view, docChanged, selectionSet }) => {
    if (docChanged || selectionSet) view.plugin(leaver)?.check();
  }),
];
