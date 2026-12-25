import { EditorView } from '@codemirror/view';
import { createHtmlEditor, type EditorOptions, type HtmlEditor, type NoteHost } from '../../../src/note-editor/index.ts';

/** The note's editor, or the one in its table cell. */
type Typed = Pick<HtmlEditor, 'view'>;

export const host: NoteHost = {
  resourceUrl: (src) => (src === "harbour.png" ? "blob:harbour" : null),
  linkExists: (href) => href.startsWith("keeper.html"),
  openLink: () => {},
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
