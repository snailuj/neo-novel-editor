// Text an input method composes: accents, Chinese or Japanese, a phone keyboard's words. The
// browser rewrites it many times before it is done, and starts again beside what it wrote if
// the text or what is drawn round it is moved meanwhile. So beside a link the text is given a
// place of its own as it starts, on the side of the link where it belongs for as long as it
// runs; from then on it is let be; and what it means for the link is settled once, at its end.

import { Prec, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { chain } from './chain.ts';
import { deleteRange, type Edit } from './edits.ts';
import { held, setHeld } from './mend.ts';
import { parseModel, type Model, type Range, type Run } from './model.ts';
import { applyChanges, Patch } from './patch.ts';
import { decodeEntity } from './render.ts';
import { composed, inSource, modelField, pending, setComposed, trusted, type Around, type Composed } from './state.ts';
import { isLink, linkEdge, nextUnit, prevUnit, runAt, sameSpot } from './units.ts';

/**
 * Text as it is written while it is composed. An "&" is let be, since drawn in place of its
 * reference it would be a thing apart from the letters beside it. A "<" could start a tag.
 */
const asComposed = (text: string): string => text.replace(/\r/g, "").replace(/</g, "&lt;");
const asKept = (source: string): string => source.replace(/&(?!lt;)/g, "&amp;");
const decoded = (source: string): string => source.replace(/&[^;\s&]+;/g, decodeEntity);

/** One more change to text whose meaning for a link beside it is settled at its end. */
export function unsettled(from: number, to: number, text: string): Edit {
  const insert = asComposed(text);
  return { changes: [{ from, to, insert }], cursor: from + insert.length };
}

/** What the browser is about to compose over. A phone keyboard picks a word without the editor being told. */
function pickedBy(view: EditorView): Range {
  const { from, to } = view.state.selection.main;
  const picked = view.contentDOM.ownerDocument.getSelection();
  if (from !== to || !picked?.anchorNode || !picked.focusNode || picked.isCollapsed) return { from, to };
  if (!view.contentDOM.contains(picked.anchorNode) || !view.contentDOM.contains(picked.focusNode)) return { from, to };
  const a = view.posAtDOM(picked.anchorNode, picked.anchorOffset);
  const b = view.posAtDOM(picked.focusNode, picked.focusOffset);
  return { from: Math.min(a, b), to: Math.max(a, b) };
}

/** True when a link is in a stretch of a run, or nothing can be seen between them. */
const besideLink = (model: Model, run: Run, from: number, to: number): boolean =>
  run.inlines.some((e) => isLink(e) && ((e.from < to && from < e.to) || sameSpot(model, e.to, from) || sameSpot(model, e.from, to)));

interface Cleared {
  edit: Edit;
  /** Where the text goes: at `edit.cursor`, or over one character of a link that has no other words. */
  place: Range;
  /** What goes from the words of the link it starts in, or null when it starts in none. */
  words: string | null;
}

/**
 * The deletion of what is to be composed over, when a link is in it or beside it. Left to it,
 * the browser puts the text in what remains of the first word, which may be the wrong side of
 * the link. All of a link's words cannot go without the link, so one character of them stays.
 */
function clearFirst(model: Model, picked: Range): Cleared | null {
  const run = runAt(model, picked.from);
  if (!run || picked.to > run.to) return null;
  const from = nextUnit(model, run, picked.from)?.from ?? run.to;
  const to = prevUnit(model, run, picked.to)?.to ?? run.from;
  if (to <= from || !besideLink(model, run, from, to)) return null;
  const link = run.inlines.find((e) => isLink(e) && e.openTo <= from && from < e.closeFrom) ?? null;
  const words = link && model.source.slice(from, Math.min(to, link.closeFrom));
  const last = link && sameSpot(model, link.openTo, from) ? prevUnit(model, run, link.closeFrom) : null;
  if (!last || to < last.to) {
    const edit = deleteRange(model, from, to);
    return { edit, place: { from: edit.cursor, to: edit.cursor }, words };
  }
  const after = deleteRange(model, last.to, to);
  const edit = chain(model, after, deleteRange(parseModel(applyChanges(model.source, after.changes)), from, last.from));
  return { edit, place: { from: edit.cursor, to: edit.cursor + last.to - last.from }, words };
}

/** The link whose words the text at `place` will be the last of. */
function endOf(model: Model, place: Range, words: string | null, hold: Around["hold"]): Around | null {
  const edge = linkEdge(model, place.to);
  return edge?.end ? { from: edge.link.from, openTo: edge.link.openTo, to: edge.link.to, words, hold } : null;
}

/** Gives text composed at the caret its place, when that is beside a link. */
function startAt(view: EditorView, model: Model, at: Range): void {
  const run = runAt(model, at.from);
  // Formats waiting to be typed are put round the first letter, as when it is typed.
  if (!run || view.state.field(pending).length || !besideLink(model, run, at.from, at.to)) return;
  const holding = view.state.field(held);
  view.dispatch({ effects: setComposed.of({ ...at, settles: true, link: holding && endOf(model, at, null, holding) }) });
}

/** Clears the way for text composed over other text, when a link is in that or beside it. */
function startOver(view: EditorView, model: Model, picked: Range): void {
  const cleared = clearFirst(model, picked);
  if (!cleared) return;
  const { edit, place, words } = cleared;
  // What a writer selects and what is being put right is replaced in the link, whatever it becomes.
  const chosen = view.state.selection.main.empty ? null : { all: place.from < place.to };
  const hold = view.state.field(held) ?? chosen;
  const next = parseModel(applyChanges(model.source, edit.changes));
  view.dispatch({
    changes: edit.changes,
    selection: { anchor: place.from, head: place.to },
    effects: setComposed.of({ ...place, settles: true, link: words === null ? null : endOf(next, place, hold ? null : words, hold) }),
    userEvent: "delete.backward",
    annotations: trusted.of(true),
  });
}

function onStart(view: EditorView): void {
  const { state } = view;
  if (state.readOnly || inSource(state)) return;
  const was = state.field(composed);
  const picked = pickedBy(view);
  // One word straight after another leaves no time to settle the first: they are settled as one.
  if (was?.settles && was.from <= picked.from && picked.to <= was.to) return;
  const start = picked.from === picked.to ? startAt : startOver;
  start(view, state.field(modelField), picked);
}

/** The text as it is to be kept: what goes in the link, and what goes after it. */
function shared(model: Model, text: string, link: Around | null): { inside: string; after: string } {
  if (!link) return { inside: asKept(text), after: "" };
  const { from, openTo, to, words } = link;
  // What broke the link's brackets, or cut its words short, cannot be in it.
  if (!model.elements.some((e) => e.from === from && e.openTo === openTo && e.to === to)) return { inside: "", after: asKept(text) };
  const over = words && asComposed(decoded(words.replace(/<[^>]*>/g, "")));
  // Letters only added to the link's last word are typed after the link. Its own come back as they were written.
  if (over && text.startsWith(over)) return { inside: words.includes("<") ? asKept(over) : words, after: asKept(text.slice(over.length)) };
  return { inside: asKept(text), after: "" };
}

/** The text put where it is to be kept. A link with nothing left in it goes. */
function putAway(model: Model, { from, to, link }: Composed, inside: string, after: string): Edit {
  const emptied = link !== null && !inside && from === link.openTo;
  if (emptied && !after) return deleteRange(model, link.from, link.to);
  const patch = new Patch(model.source);
  if (inside !== model.source.slice(from, to)) {
    patch.delete(from, to);
    patch.insert(from, inside);
  }
  if (!link || !after) return { changes: patch.changes(), cursor: patch.map(from) + inside.length };
  if (emptied) patch.delete(link.from, link.to);
  patch.insert(link.to, after);
  return { changes: patch.changes(), cursor: patch.map(link.to, 1) };
}

/** What the end of a composition does to the note. */
function settled(state: EditorState): TransactionSpec | null {
  const was = state.field(composed);
  if (!was?.settles) return was && { effects: setComposed.of(null) };
  const model = state.field(modelField);
  const { inside, after } = shared(model, state.sliceDoc(was.from, was.to), was.link);
  const { changes, cursor } = putAway(model, was, inside, after);
  const atEnd = state.selection.main.head === was.to;
  const hold = atEnd && !after ? (was.link?.hold ?? null) : null;
  return {
    changes,
    ...(atEnd && { selection: { anchor: cursor } }),
    effects: [setComposed.of(null), setHeld.of(hold && { ...hold, at: cursor })],
    // one with the composing before it, to undo
    userEvent: "input.type.compose",
    annotations: trusted.of(true),
  };
}

/** Settles a composition a moment after its end, since the browser may still be telling of its last change. */
const settling = ViewPlugin.fromClass(class {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
  }

  now(): void {
    clearTimeout(this.timer);
    const spec = this.view.compositionStarted ? null : settled(this.view.state);
    if (spec) this.view.dispatch(spec);
  }

  soon(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.now());
  }

  destroy(): void {
    clearTimeout(this.timer);
  }
});

const settle = (view: EditorView): boolean => {
  view.plugin(settling)?.now();
  return false;
};

export const composition: Extension = [
  settling,
  Prec.highest(EditorView.domEventObservers({
    compositionstart: (_event, view) => onStart(view),
    compositionend: (_event, view) => view.plugin(settling)?.soon(),
  })),
  // A key or a press straight after it finds it settled.
  Prec.highest(EditorView.domEventHandlers({
    keydown: (_event, view) => settle(view),
    mousedown: (_event, view) => settle(view),
  })),
];
