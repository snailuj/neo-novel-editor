// Live mode's copy, cut, paste and drag.

import { Facet, type EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { pastedInto } from './draft-edits.ts';
import { apply } from './keymap.ts';
import { linkRange } from './links.ts';
import { chain } from './chain.ts';
import { deleteRange, insertMarkup, type Edit } from './edits.ts';
import { isBare, isCell, type Elem, type Model, type Range } from './model.ts';
import { applyChanges } from './patch.ts';
import { copied, insertBlocks, insertPlain } from './paste.ts';
import { safeHref, sanitise } from './sanitise.ts';
import { inSource, modelField } from './state.ts';
import { runAfter } from './units.ts';

/** The note and the stretch of it to copy, for a page that hides more than the editor does; `asRead` when only words are wanted. */
export const copying = Facet.define<(model: Model, sel: Range, asRead: boolean) => { model: Model; sel: Range }>();

/** A stretch with no block shown whole in it, each line of it in its block. */
function textIn(model: Model, from: number, to: number): { html: string; text: string } {
  const runs = model.runs.filter((run) => run.from < to && run.to > from);
  const { html, text } = copied(model, from, to);
  if (runs.length !== 1 || !html) return { html, text };
  const tags = isBare(runs[0]!.block) ? ["p"] : runs[0]!.block.tag === "li" ? [runs[0]!.block.parent!.tag, "li"] : [runs[0]!.block.tag];
  return { html: tags.reduceRight((inner, tag) => `<${tag}>${inner}</${tag}>`, html), text };
}

const spaced = (text: string) => text.replace(/\s+/g, " ").trim();

/** A block shown whole as its HTML, and as its words: a table's in lines of cells with a tab between. */
function wholeIn({ tag }: Elem, html: string): { html: string; text: string } {
  const read = (source: string) => new DOMParser().parseFromString(source, "text/html");
  if (tag !== "table") return { html, text: read(html.replace(/<br\b|<\/(?:p|div|li|summary|h[1-6]|dt|dd|pre|tr|figcaption)>/gi, "\n$&")).body.textContent.replace(/\s*\n\s*/g, "\n").trim() };
  const rows = [...read(html).querySelectorAll("tr")];
  return { html, text: rows.map((row) => [...row.cells].map((cell) => spaced(cell.textContent)).join("\t")).join("\n") };
}

/** What is selected, with the blocks shown whole that are all in it. */
function selected(state: EditorState, asRead: boolean): { html: string; text: string } {
  const plain = { model: state.field(modelField), sel: state.selection.main };
  const { model, sel } = state.facet(copying)[0]?.(plain.model, plain.sel, asRead) ?? plain;
  const whole = model.blocks.filter((b) => sel.from <= b.from && b.to <= sel.to);
  if (!whole.length) return copied(model, sel.from, sel.to);
  const parts = whole.flatMap((b, i) => [textIn(model, whole[i - 1]?.to ?? sel.from, b.from), wholeIn(b, model.source.slice(b.from, b.to))]);
  parts.push(textIn(model, whole.at(-1)!.to, sel.to));
  return { html: parts.map((p) => p.html).filter(Boolean).join("\n"), text: parts.map((p) => p.text).filter(Boolean).join("\n") };
}

/** The edit with the cursor in the line after a table it would stand in, which is made when there is none. */
function pastTable(model: Model, edit: Edit): Edit {
  const next = model.read(applyChanges(model.source, edit.changes));
  const table = next.blocks.find((b) => b.from < edit.cursor && edit.cursor <= b.to);
  const after = table && runAfter(next, table.to);
  if (!table || after) return { ...edit, cursor: after?.from ?? edit.cursor };
  return chain(model, edit, { changes: [{ from: table.to, to: table.to, insert: "\n<p></p>" }], cursor: table.to + 4 });
}

function toClipboard(event: ClipboardEvent, view: EditorView, cut: boolean): boolean {
  if (inSource(view.state) || !event.clipboardData) return false;
  const { from, to } = view.state.selection.main;
  event.preventDefault();
  // With nothing selected CodeMirror would take the whole source line, tags and all.
  if (from === to) return true;
  const model = view.state.field(modelField);
  event.clipboardData.setData("text/html", selected(view.state, false).html);
  event.clipboardData.setData("text/plain", selected(view.state, true).text);
  if (cut && !view.state.readOnly) apply(view, deleteRange(model, from, to), "delete.cut");
  return true;
}

function fromClipboard(event: ClipboardEvent, view: EditorView): boolean {
  if (inSource(view.state) || !event.clipboardData) return false;
  event.preventDefault();
  if (view.state.readOnly) return true;
  const { from, to } = view.state.selection.main;
  const model = view.state.field(modelField);
  const text = event.clipboardData.getData("text/plain");
  const line = pastedInto(view.state, text);
  if (line !== null) return !line || apply(view, insertMarkup(model, from, to, line), "input.paste");
  const address = text.trim();
  if (from !== to && /^(?:https?:\/\/|mailto:)\S+$/i.test(address) && safeHref(address)) {
    linkRange(view, from, to, address);
    return true;
  }
  const html = event.clipboardData.getData("text/html");
  const blocks = html ? sanitise(html, isCell(model)) : [];
  if (blocks.length) return apply(view, pastTable(model, insertBlocks(model, from, to, blocks)), "input.paste");
  return text ? apply(view, insertPlain(model, from, to, text), "input.paste") : true;
}

export const clipboard: Extension = [
  EditorView.domEventHandlers({
    copy: (event, view) => toClipboard(event, view, false),
    cut: (event, view) => toClipboard(event, view, true),
    paste: fromClipboard,
  }),
  // Dragged text is read through this, so it is the words and not the source.
  EditorView.clipboardOutputFilter.of((text, state) => {
    return state.selection.main.empty ? text : selected(state, false).text;
  }),
];
