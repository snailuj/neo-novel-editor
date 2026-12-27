// When a link being typed is left. A caret moved out of it, a press or the focus elsewhere in
// the page are one event, and it is the note's own editor that answers it for its table cells
// too: it is there when the cell's small editor has gone.

import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type PluginValue } from '@codemirror/view';
import { editorAtCaret, placeOf } from './cell-state.ts';
import { leave, take } from './draft-edits.ts';
import { readDraft, type Reading } from './draft.ts';
import { toName } from './links.ts';
import { letGo } from './mend.ts';
import { throughCell } from './state.ts';

class Leaving implements PluginValue {
  /** The button is down on the note. A draft that got shorter then would move the text from under it. */
  private pressing = false;

  private readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
    for (const [type, answer] of this.events) view.dom.ownerDocument.addEventListener(type, answer, true);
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
    const r = readDraft(this.view.state);
    if (r) this.settle(r, leave(this.view.state, r));
  }

  /** The note's own edit of a draft, held to the cell it is in like any edit made there. */
  private settle({ draft }: Reading, spec: ReturnType<typeof leave>): void {
    const { view } = this;
    const place = spec.changes ? placeOf(view.state, draft.from, draft.to) : null;
    view.dispatch(spec, ...(place ? [{ effects: throughCell.of(place.from) }] : []));
  }

  /** The caret has moved, or what is around it. A draft that undo has brought back is returned to, not left again. */
  check(undone = false): void {
    const { view } = this;
    const r = readDraft(view.state);
    if (!r || this.pressing || editorAtCaret(view).compositionStarted) return;
    const strayed = r.part === "words" && !r.draft.chosen?.taken;
    if (undone && (strayed || r.part === "outside")) toName(view);
    else if (r.part === "outside") this.settle(r, leave(view.state, r));
    // going into the words takes the highlighted note, as "|" does
    else if (strayed) this.settle(r, take(view.state, r, "stay") ?? {});
  }
}

const leaver = ViewPlugin.fromClass(Leaving);

export const leaving: Extension = [
  leaver,
  EditorView.updateListener.of(({ view, docChanged, selectionSet, transactions }) => {
    if (docChanged || selectionSet) view.plugin(leaver)?.check(transactions.some((tr) => tr.isUserEvent("undo") || tr.isUserEvent("redo")));
  }),
];
