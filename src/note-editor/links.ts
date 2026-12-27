// Linking to another note: "[[" while typing, or the link command over text.

import { autocompletion, startCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { Prec, StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { outsideCells } from './cell-state.ts';
import { sound } from './filter.ts';
import { noteHost, type NoteRef } from './host.ts';
import { escapeAttr, escapeText } from './markup.ts';
import { addMark, enclosing, linkAtCursor, MARKS } from './marks.ts';
import { Patch } from './patch.ts';
import { modelField, trusted } from './state.ts';
import { runAt, snap } from './units.ts';
import { WIKI } from './wiki.ts';

const setTarget = StateEffect.define<{ from: number; to: number }>();

/** The selection a link is being chosen for. */
const linkTarget = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(target, tr) {
    for (const effect of tr.effects) if (effect.is(setTarget)) return effect.value;
    return tr.docChanged || tr.selection ? null : target;
  },
});

function send(view: EditorView, patch: Patch, cursor: number): void {
  const changes = patch.changes();
  if (!sound(patch.source, { changes, cursor })) return;
  view.dispatch({
    changes,
    selection: { anchor: cursor },
    userEvent: "input.complete",
    annotations: [trusted.of(true), isolateHistory.of("full")],
  });
}

const open = (href: string): string => `<a href="${escapeAttr(href)}">`;

/** Makes the selected text a link. */
export function linkRange(view: EditorView, a: number, b: number, href: string): void {
  const model = view.state.field(modelField);
  const from = snap(model, a, -1);
  const to = snap(model, b, 1);
  const patch = new Patch(model.source);
  for (const run of model.runs) {
    const start = Math.max(from, run.from);
    const end = Math.min(to, run.to);
    if (end > start && !run.pre) addMark(model, patch, run, start, end, MARKS.link, open(href));
  }
  send(view, patch, patch.map(to, -1));
}

/** Replaces the "[[query" behind the cursor with a whole link. */
function insertLink(view: EditorView, from: number, to: number, note: NoteRef): void {
  const patch = new Patch(view.state.sliceDoc());
  const link = `${open(note.href)}${escapeText(note.title)}</a>`;
  patch.delete(from, to);
  patch.insert(from, link);
  send(view, patch, from + link.length);
}

async function options(context: CompletionContext, query: string, apply: (view: EditorView, note: NoteRef) => void): Promise<Completion[]> {
  const notes = await context.state.facet(noteHost).suggestNotes(query.replace(/&lt;/g, "<").replace(/&amp;/g, "&"));
  return notes.map((note) => ({
    label: note.title,
    ...(note.detail === undefined ? {} : { detail: note.detail }),
    apply: (view: EditorView) => apply(view, note),
  }));
}

async function source(context: CompletionContext): Promise<CompletionResult | null> {
  const model = context.state.field(modelField, false);
  if (!model || context.state.readOnly) return null;
  const target = context.state.field(linkTarget);
  if (target) {
    const query = context.state.sliceDoc(target.from, target.to).replace(/<[^>]*>/g, "");
    const list = await options(context, query, (view, note) => linkRange(view, target.from, target.to, note.href));
    return { from: context.pos, options: list, filter: false };
  }
  const typed = context.matchBefore(/\[\[[^[\]<>\n]*/);
  if (!typed) return null;
  const run = runAt(model, context.pos);
  if (!run || run.pre || typed.from < run.from || enclosing(run, context.pos, MARKS.link)) return null;
  const list = await options(context, typed.text.slice(2), (view, note) => insertLink(view, typed.from, view.state.selection.main.head, note));
  return { from: typed.from + 2, options: list, filter: false };
}

/** The link command with no link under the cursor. */
export function startLink(view: EditorView, from: number, to: number): boolean {
  if (from === to) {
    view.dispatch({ changes: { from, insert: "[[" }, selection: { anchor: from + 2 }, userEvent: "input.type" });
  } else view.dispatch({ effects: setTarget.of({ from, to }) });
  return startCompletion(view);
}

/** Where a link leads: the address written in an <a>, or the name typed in [[ ]]. */
interface Target {
  href: string | null;
  name: string | null;
}

function openTarget(view: EditorView, { href, name }: Target, newTab: boolean): boolean {
  const host = view.state.facet(noteHost);
  if (name !== null) host.openName(name, newTab);
  else if (href !== null) host.openLink(href, newTab);
  else return false;
  return true;
}

/** The link a place on screen is in. */
export const linkAt = (node: EventTarget | null): Element | null => {
  const from = node instanceof Element ? node : (node as Node | null)?.parentElement;
  return from?.closest("[data-href], [data-name]") ?? null;
};

/** Opens a link by what is drawn of it. */
export const openDrawn = (view: EditorView, link: Element, newTab: boolean): boolean =>
  openTarget(view, { href: link.getAttribute("data-href"), name: link.getAttribute("data-name") }, newTab);

/** A press opens the link, as in reading; one that ends a drag has selected its words instead. */
function follow(event: MouseEvent, view: EditorView): boolean {
  const link = linkAt(event.target);
  const modified = event.ctrlKey || event.metaKey || event.button === 1;
  if (!link || event.button > 1 || (!modified && !view.state.selection.main.empty)) return false;
  event.preventDefault();
  return openDrawn(view, link, modified);
}

/** Opens the link the cursor is in. */
function followAtCursor(view: EditorView): boolean {
  const { head, empty } = view.state.selection.main;
  const model = view.state.field(modelField, false);
  const run = model && runAt(model, head);
  const link = run && (empty ? linkAtCursor(run, head) : enclosing(run, head, MARKS.link));
  if (!link) return false;
  // An <a> can have a name attribute of its own, which is no note's.
  const target = link.tag === WIKI ? { href: null, name: link.attrs["name"]! } : { href: link.attrs["href"] ?? null, name: null };
  return openTarget(view, target, false);
}

/** Always present, in HTML view too, so a list still being fetched when the view changes finds its state. */
export const linkState: Extension = [linkTarget, autocompletion({ override: [source], icons: false })];

export const links: Extension = [
  Prec.highest(outsideCells([{ key: "Mod-Enter", run: followAtCursor }])),
  EditorView.domEventHandlers({ click: follow, auxclick: follow }),
];
