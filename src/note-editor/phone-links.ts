// Linking to another note on a phone: "[[" while typing, or the link command over text. The
// drafts of draft.ts are for real keys so far; a phone's keyboard puts its text in another way.

import { autocompletion, startCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { StateEffect, StateField, type Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { noteHost, type NoteRef } from './host.ts';
import { linkRange, sendLink } from './links.ts';
import { escapeAttr, escapeText } from './markup.ts';
import { enclosing, MARKS } from './marks.ts';
import { Patch } from './patch.ts';
import { modelField } from './state.ts';
import { runAt } from './units.ts';

const setTarget = StateEffect.define<{ from: number; to: number }>();

/** The selection a link is being chosen for. */
const linkTarget = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(target, tr) {
    for (const effect of tr.effects) if (effect.is(setTarget)) return effect.value;
    return tr.docChanged || tr.selection ? null : target;
  },
});

/** Replaces the "[[query" behind the cursor with a whole link. */
function insertLink(view: EditorView, from: number, to: number, note: NoteRef): void {
  const patch = new Patch(view.state.sliceDoc());
  const link = `<a href="${escapeAttr(note.href)}">${escapeText(note.title)}</a>`;
  patch.delete(from, to);
  patch.insert(from, link);
  sendLink(view, patch, from + link.length);
}

function options(context: CompletionContext, query: string, apply: (view: EditorView, note: NoteRef) => void): Completion[] {
  const notes = context.state.facet(noteHost).suggestNotes(query.replace(/&lt;/g, "<").replace(/&amp;/g, "&"));
  return notes.map((note) => ({
    label: note.title,
    ...(note.detail === undefined ? {} : { detail: note.detail }),
    apply: (view: EditorView) => apply(view, note),
  }));
}

function source(context: CompletionContext): CompletionResult | null {
  const model = context.state.field(modelField, false);
  if (!model || context.state.readOnly) return null;
  const target = context.state.field(linkTarget);
  if (target) {
    const query = context.state.sliceDoc(target.from, target.to).replace(/<[^>]*>/g, "");
    const list = options(context, query, (view, note) => linkRange(view, target.from, target.to, note.href));
    return { from: context.pos, options: list, filter: false };
  }
  const typed = context.matchBefore(/\[\[[^[\]<>\n]*/);
  if (!typed) return null;
  const run = runAt(model, context.pos);
  if (!run || run.pre || typed.from < run.from || enclosing(run, context.pos, MARKS.link)) return null;
  const list = options(context, typed.text.slice(2), (view, note) => insertLink(view, typed.from, view.state.selection.main.head, note));
  return { from: typed.from + 2, options: list, filter: false };
}

/** The link command with no link under the cursor. */
export function startOnPhone(view: EditorView, from: number, to: number): boolean {
  if (from === to) {
    view.dispatch({ changes: { from, insert: "[[" }, selection: { anchor: from + 2 }, userEvent: "input.type" });
  } else view.dispatch({ effects: setTarget.of({ from, to }) });
  return startCompletion(view);
}

export const phoneLinks: Extension = [linkTarget, autocompletion({ override: [source], icons: false })];
