// Links in a note: making, opening, changing and removing them, and the keys of one being
// typed (draft.ts). The keys are the note's or, in a table, those of the editor in the cell.

import { isolateHistory } from '@codemirror/commands';
import { Prec, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, type KeyBinding } from '@codemirror/view';
import { outsideCells } from './cell-state.ts';
import { cancel, currentLink, dropSigns, finishAsked, inCode, leave, open, spareBracket, take, whyNot } from './draft-edits.ts';
import { drafts, highlighted, readDraft, rowKey, rowsOf, setDraft, type Reading, type Row } from './draft.ts';
import { deleteRange } from './edits.ts';
import { sound } from './filter.ts';
import { noteHost } from './host.ts';
import { escapeAttr } from './markup.ts';
import { addMark, enclosing, linkAtCursor, MARKS } from './marks.ts';
import type { Elem, Model } from './model.ts';
import { Patch } from './patch.ts';
import { PHONE } from './phone.ts';
import { phoneLinks } from './phone-links.ts';
import { modelField, trusted } from './state.ts';
import { isLink, nextUnit, prevUnit, runAt, snap } from './units.ts';
import { WIKI } from './wiki.ts';

// ---- finished links ----------------------------------------------------------------------

export function sendLink(view: EditorView, patch: Patch, cursor: number): void {
  const changes = patch.changes();
  if (!sound(patch.source, { changes, cursor })) return;
  view.dispatch({
    changes,
    selection: { anchor: cursor },
    userEvent: "input.complete",
    annotations: [trusted.of(true), isolateHistory.of("full")],
  });
}

/** Has a finished link lead to another address, its words and the rest of its tag as they were. */
function pointAt(patch: Patch, link: Elem, href: string): void {
  const at = link.attrRanges["href"];
  if (at) {
    patch.delete(at.from, at.to);
    patch.insert(at.from, `href="${escapeAttr(href)}"`);
    return;
  }
  patch.delete(link.from, link.openTo);
  patch.insert(link.from, `<a href="${escapeAttr(href)}">`);
  patch.delete(link.closeFrom, link.to);
  patch.insert(link.closeFrom, "</a>");
}

/** Makes the selected text a link, or has the link it is in lead there. */
export function linkRange(view: EditorView, a: number, b: number, href: string): void {
  const model = view.state.field(modelField);
  const from = snap(model, a, -1);
  const to = snap(model, b, 1);
  const patch = new Patch(model.source);
  const link = currentLink(view.state);
  if (link) {
    pointAt(patch, link, href);
    sendLink(view, patch, patch.map(link.to, 1));
    return;
  }
  for (const run of model.runs) {
    const start = Math.max(from, run.from);
    const end = Math.min(to, run.to);
    if (end > start && !run.pre) addMark(model, patch, run, start, end, MARKS.link, `<a href="${escapeAttr(href)}">`);
  }
  sendLink(view, patch, patch.map(to, -1));
}

/** Takes the link away and leaves its words, with the caret where it was among them. */
export function removeHere(view: EditorView): boolean {
  const link = currentLink(view.state);
  if (!link || view.state.readOnly) return false;
  const { head } = view.state.selection.main;
  const patch = new Patch(view.state.sliceDoc());
  patch.delete(link.from, link.openTo);
  patch.delete(link.closeFrom, link.to);
  sendLink(view, patch, patch.map(Math.min(Math.max(head, link.openTo), link.closeFrom), -1));
  return true;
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

/** Where a link of the note leads. An <a> can have a name attribute of its own, which is no note's. */
const targetOf = (link: Elem): Target =>
  link.tag === WIKI ? { href: null, name: link.attrs["name"]! } : { href: link.attrs["href"] ?? null, name: null };

/** Opens the link the caret is in. */
export function openHere(view: EditorView): boolean {
  const link = currentLink(view.state);
  return !!link && openTarget(view, targetOf(link), false);
}

/** What a link is on screen. */
export const DRAWN = "[data-href], [data-name]";

/** The link a place on screen is in. */
export const linkAt = (node: EventTarget | null): Element | null => {
  const from = node instanceof Element ? node : (node as Node | null)?.parentElement;
  return from?.closest(DRAWN) ?? null;
};

/** Opens a link by what is drawn of it. */
export const openDrawn = (view: EditorView, link: Element, newTab: boolean): boolean =>
  openTarget(view, { href: link.getAttribute("data-href"), name: link.getAttribute("data-name") }, newTab);

/** Has the caret in a link that was clicked: on its first or last half letter it goes one letter in, as the edge is outside. */
export function goIn(view: EditorView, drawn: Element, head = view.state.selection.main.head): void {
  const model = view.state.field(modelField, false);
  const at = view.posAtDOM(drawn);
  const run = model && runAt(model, at);
  const link = run?.inlines.findLast((e) => isLink(e) && e.from <= at && at <= e.to);
  const first = link && nextUnit(model!, run!, link.openTo);
  const last = link && prevUnit(model!, run!, link.closeFrom);
  if (first && last) view.dispatch({ selection: { anchor: Math.max(Math.min(head, last.from), first.to) } });
}

/** A press opens the link, as in reading; one that ends a drag has selected its words instead. */
function follow(event: MouseEvent, view: EditorView): boolean {
  const link = linkAt(event.target);
  const modified = event.ctrlKey || event.metaKey || event.button === 1;
  if (!link || event.button > 1 || (!modified && !view.state.selection.main.empty)) return false;
  event.preventDefault();
  if (!modified && !PHONE) goIn(view, link);
  return openDrawn(view, link, modified);
}

/** Opens the link the cursor is in, or has just left. */
function followAtCursor(view: EditorView): boolean {
  const { head, empty } = view.state.selection.main;
  const model = view.state.field(modelField, false);
  const run = model && runAt(model, head);
  const link = run && (empty ? linkAtCursor(run, head) : enclosing(run, head, MARKS.link));
  return !!link && openTarget(view, targetOf(link), false);
}

// ---- a link being typed ------------------------------------------------------------------

const send = (view: EditorView, spec: TransactionSpec | null): true => {
  if (spec) view.dispatch(spec);
  return true;
};

/** The caret to the end of the name, where the list of notes shows. */
export function toName(view: EditorView): true {
  const r = readDraft(view.state);
  return send(view, r && { selection: { anchor: r.nameTo }, scrollIntoView: true });
}

/** Finishes the draft with a row of the list. */
export function choose(view: EditorView, row: Row): void {
  const r = readDraft(view.state);
  if (r) send(view, finishAsked(view.state, r, row));
}

/** The link command: a draft at the caret, round the selected words, or from the link they are in. Says why where there can be none. */
export function startLink(view: EditorView): true {
  const { state } = view;
  const r = readDraft(state);
  if (r) return r.part === "words" ? toName(view) : true;
  const { main } = state.selection;
  const spec = open(state, main, false);
  if (!spec) {
    const why = inCode(state.field(modelField), main.from) ? "A link cannot go inside code." : "A link has to stay inside one paragraph. Select fewer words.";
    state.facet(noteHost).tell?.(why);
  }
  return send(view, spec);
}

/** What a key does while the caret is in a draft. */
const inDraft = (run: (view: EditorView, r: Reading) => boolean) => (view: EditorView): boolean => {
  const r = readDraft(view.state);
  return !!r && r.part !== "outside" && run(view, r);
};

const highlight = (step: 1 | -1) => inDraft((view, { draft, part }) => {
  if (part !== "name") return false;
  const rows = rowsOf(view.state);
  const row = rows[(highlighted(view.state) + step + rows.length) % rows.length];
  return send(view, row ? { effects: setDraft.of({ ...draft, pick: rowKey(row) }) } : null);
});

/** Whether Backspace at a place would take the "|". */
const afterBar = (model: Model, { draft }: Reading, pos: number): boolean => prevUnit(model, runAt(model, pos)!, pos)?.from === draft.bar;

/** One key too many never merges the words into the name, nor takes more than the bracket. */
const eraseBack = inDraft((view, r) => {
  const { state } = view;
  const model = state.field(modelField);
  const { head, empty } = state.selection.main;
  const eraseSign = (at: number) => send(view, { changes: deleteRange(model, at, at + 1).changes, userEvent: "delete.backward", annotations: trusted.of(true) });
  if (!empty) return false;
  if (r.part === "words") return afterBar(model, r, head) && (r.words ? toName(view) : eraseSign(r.draft.bar!));
  if (head !== r.nameFrom) return false;
  return r.draft.marker === 2 && !r.source ? eraseSign(r.draft.from) : send(view, dropSigns(r));
});

/** The caret goes out of the draft on one side. */
const walkOut = (side: -1 | 1) => inDraft((view, r) => {
  const { head, empty } = view.state.selection.main;
  if (!empty || head !== (side < 0 ? r.nameFrom : r.draft.to)) return false;
  const spec = leave(view.state, r, side);
  view.dispatch(spec);
  // to the left of characters that stay the arrow goes on by itself
  return side > 0 || !!spec.changes;
});

const draftKeys: KeyBinding[] = [
  { key: "ArrowDown", run: highlight(1) },
  { key: "ArrowUp", run: highlight(-1) },
  { key: "ArrowLeft", run: walkOut(-1) },
  { key: "ArrowRight", run: walkOut(1) },
  { key: "Enter", run: inDraft((view, r) => send(view, finishAsked(view.state, r))) },
  { key: "Tab", run: inDraft((view, r) => send(view, r.part === "name" ? take(view.state, r, "name") : null)) },
  { key: "Escape", run: inDraft((view, r) => send(view, cancel(r))) },
  { key: "Backspace", run: eraseBack, shift: eraseBack },
  { key: "Mod-Backspace", mac: "Alt-Backspace", run: eraseBack },
];

/** Always present, in HTML view too, so that an undo finds its draft whatever the view is then. */
export const linkState: Extension = PHONE ? phoneLinks : [drafts, whyNot, spareBracket, Prec.highest(outsideCells(draftKeys))];

export const links: Extension = [
  Prec.highest(outsideCells([{ key: "Mod-Enter", run: followAtCursor }])),
  EditorView.domEventHandlers({ click: follow, auxclick: follow }),
];
