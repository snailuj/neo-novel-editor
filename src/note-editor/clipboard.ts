// Live mode's copy, cut, paste and drag.

import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { pastedInto } from './draft-edits.ts';
import { apply } from './keymap.ts';
import { linkRange } from './links.ts';
import { deleteRange, insertMarkup } from './edits.ts';
import { copied, insertBlocks, insertPlain } from './paste.ts';
import { safeHref, sanitise } from './sanitise.ts';
import { inSource, modelField } from './state.ts';

function toClipboard(event: ClipboardEvent, view: EditorView, cut: boolean): boolean {
  if (inSource(view.state) || !event.clipboardData) return false;
  const { from, to } = view.state.selection.main;
  event.preventDefault();
  // With nothing selected CodeMirror would take the whole source line, tags and all.
  if (from === to) return true;
  const model = view.state.field(modelField);
  const data = copied(model, from, to);
  event.clipboardData.setData("text/html", data.html);
  event.clipboardData.setData("text/plain", data.text);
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
  const blocks = html ? sanitise(html) : [];
  if (blocks.length) return apply(view, insertBlocks(model, from, to, blocks), "input.paste");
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
    const { from, to } = state.selection.main;
    return from === to ? text : copied(state.field(modelField), from, to).text;
  }),
];
