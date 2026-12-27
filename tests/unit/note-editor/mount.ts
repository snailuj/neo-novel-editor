import { EditorView } from '@codemirror/view';
import { createHtmlEditor, type EditorOptions, type HtmlEditor, type NoteHost } from '../../../src/note-editor/index.ts';

/** The note's editor, or the one in its table cell. */
type Typed = Pick<HtmlEditor, 'view'>;

export const host: NoteHost = {
  resourceUrl: (src) => (src === "harbour.png" ? "blob:harbour" : null),
  linkExists: (href) => href.startsWith("keeper.html"),
  openLink: () => {},
  noteNamed: (name) => ({ "Keeper": { title: "Keeper", href: "keeper.html" }, "Salt & Road": { title: "Salt & Road", href: "salt.html" } })[name] ?? null,
  noteAt: (href) => (href.startsWith("keeper.html") ? { title: "Keeper", href: "keeper.html" } : null),
  openName: () => {},
  suggestNotes: (query) => [{ title: "Keeper", href: "keeper.html" }].filter((n) => n.title.toLowerCase().includes(query.toLowerCase())),
};

export function mount(doc: string, options: Partial<EditorOptions> = {}): HtmlEditor {
  const parent = document.body.appendChild(document.createElement("div"));
  return createHtmlEditor(parent, { doc, host, ...options });
}

/** What CodeMirror does for a keystroke it did not handle itself. */
export function type(editor: Typed, text: string): void {
  for (const char of text) {
    const { from, to } = editor.view.state.selection.main;
    editor.view.dispatch({ changes: { from, to, insert: char }, selection: { anchor: from + 1 }, userEvent: "input.type" });
  }
}

/** What the browser is told to compose over by a phone keyboard: its own selection, not the editor's. */
function pick(editor: Typed, [from, to]: readonly [number, number]): void {
  const a = editor.view.domAtPos(from);
  const b = editor.view.domAtPos(to);
  document.getSelection()!.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
}

/**
 * What the browser does as an input method rewrites its text: each time, only what differs
 * changes. The text goes over the selection, or over the word at `over`. `meanwhile` is what
 * else happens after a step. What comes before the promise is kept is before the text is settled.
 */
export async function composeThrough(
  editor: Typed, texts: readonly string[], over?: readonly [number, number], meanwhile?: (step: number) => void,
): Promise<void> {
  const { view } = editor;
  const start = view.state;
  if (over) pick(editor, over);
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
  const moved = !view.state.doc.eq(start.doc) || !view.state.selection.eq(start.selection);
  let [from, to] = over && !moved ? over : [view.state.selection.main.from, view.state.selection.main.to];
  let was = view.state.sliceDoc(from, to);
  texts.forEach((text, step) => {
    const most = Math.min(was.length, text.length);
    let same = 0;
    while (same < most && was[same] === text[same]) same++;
    let tail = 0;
    while (tail < most - same && was.at(-1 - tail) === text.at(-1 - tail)) tail++;
    if (was !== text) {
      view.dispatch({
        changes: { from: from + same, to: to - tail, insert: text.slice(same, text.length - tail) },
        // Chrome leaves the caret before the first text it puts in
        selection: { anchor: step ? from + text.length : from },
        userEvent: `input.type.compose${step ? "" : ".start"}`,
      });
    }
    if (was === text) view.dispatch({ selection: { anchor: from + text.length }, userEvent: "select" });
    meanwhile?.(step);
    // the editor may have put it on the other side of a link's end
    const { head } = view.state.selection.main;
    if (step || head !== from) from = view.state.sliceDoc(head - text.length, head) === text ? head - text.length : head;
    to = from + text.length;
    was = text;
  });
  if (view.state.selection.main.head !== to) view.dispatch({ selection: { anchor: to }, userEvent: "select" });
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: was }));
  // what it means for a link is settled a moment later
  await new Promise((resolve) => { setTimeout(resolve, 1); });
}

export const select = (editor: Typed, anchor: number, head = anchor): void => editor.view.dispatch({ selection: { anchor, head } });

export function press(editor: Typed, key: string, mods: Partial<KeyboardEventInit> = {}): void {
  editor.view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods }));
}

export function paste(editor: Typed, data: { html?: string; text?: string }): void {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const values: Record<string, string> = { "text/html": data.html ?? "", "text/plain": data.text ?? "" };
  Object.defineProperty(event, "clipboardData", { value: { getData: (type: string) => values[type] ?? "", types: Object.keys(values) } });
  editor.view.contentDOM.dispatchEvent(event);
}

/** Copy or cut, returning what reached the clipboard. */
export function copy(editor: Typed, type: "copy" | "cut" = "copy"): Record<string, string> {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const values: Record<string, string> = {};
  Object.defineProperty(event, "clipboardData", { value: { setData: (k: string, v: string) => (values[k] = v), clearData: () => {} } });
  editor.view.contentDOM.dispatchEvent(event);
  return values;
}

/** A table's cell on screen, by row and column. */
export const tableCell = (editor: HtmlEditor, row: number, col: number, table = 0): HTMLTableCellElement =>
  editor.view.dom.querySelectorAll<HTMLTableElement>('.hne-table table')[table]!.rows[row]!.cells[col]!;

export const cellWithCaret = (editor: HtmlEditor): HTMLTableCellElement | null => editor.view.dom.querySelector('.hne-cell-on, .hne-cell-read');

/** The small editor in the cell with the caret. */
export function inCell(editor: HtmlEditor): Typed {
  const view = EditorView.findFromDOM(cellWithCaret(editor)!);
  if (!view || view === editor.view) throw new Error('no cell is being typed into');
  return { view };
}

/** Presses the mouse on something, as far as the button going down. */
export const pressOn = (target: Element, init: MouseEventInit = {}): boolean =>
  target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, detail: 1, ...init }));
