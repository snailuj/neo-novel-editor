import { createHtmlEditor, type EditorOptions, type HtmlEditor, type NoteHost } from '../../../src/note-editor/index.ts';

export const host: NoteHost = {
  resourceUrl: (src) => (src === "harbour.png" ? "blob:harbour" : null),
  linkExists: (href) => href.startsWith("keeper.html"),
  openLink: () => {},
  nameExists: (name) => name === "Keeper" || name === "Salt & Road",
  openName: () => {},
  suggestNotes: (query) => [{ title: "Keeper", href: "keeper.html" }].filter((n) => n.title.toLowerCase().includes(query.toLowerCase())),
};

export function mount(doc: string, options: Partial<EditorOptions> = {}): HtmlEditor {
  const parent = document.body.appendChild(document.createElement("div"));
  return createHtmlEditor(parent, { doc, host, ...options });
}

/** What CodeMirror does for a keystroke it did not handle itself. */
export function type(editor: HtmlEditor, text: string): void {
  for (const char of text) {
    const { from, to } = editor.view.state.selection.main;
    editor.view.dispatch({ changes: { from, to, insert: char }, selection: { anchor: from + 1 }, userEvent: "input.type" });
  }
}

/** What the browser does as an input method rewrites its text: each time, only what differs changes. */
export function composeThrough(editor: HtmlEditor, texts: readonly string[]): void {
  const { view } = editor;
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
  let { from, to } = view.state.selection.main;
  let was = "";
  texts.forEach((text, step) => {
    const most = Math.min(was.length, text.length);
    let same = 0;
    while (same < most && was[same] === text[same]) same++;
    let tail = 0;
    while (tail < most - same && was.at(-1 - tail) === text.at(-1 - tail)) tail++;
    view.dispatch({
      changes: { from: from + same, to: to - tail, insert: text.slice(same, text.length - tail) },
      // Chrome leaves the caret before the first text it puts in
      selection: { anchor: step ? from + text.length : from },
      userEvent: `input.type.compose${step ? "" : ".start"}`,
    });
    // the editor may have put it on the other side of a link's end
    const { head } = view.state.selection.main;
    from = view.state.sliceDoc(head - text.length, head) === text ? head - text.length : head;
    to = from + text.length;
    was = text;
  });
  view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: was }));
}

export const select = (editor: HtmlEditor, anchor: number, head = anchor): void => editor.view.dispatch({ selection: { anchor, head } });

export function press(editor: HtmlEditor, key: string, mods: Partial<KeyboardEventInit> = {}): void {
  editor.view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods }));
}

export function paste(editor: HtmlEditor, data: { html?: string; text?: string }): void {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const values: Record<string, string> = { "text/html": data.html ?? "", "text/plain": data.text ?? "" };
  Object.defineProperty(event, "clipboardData", { value: { getData: (type: string) => values[type] ?? "", types: Object.keys(values) } });
  editor.view.contentDOM.dispatchEvent(event);
}

/** Copy or cut, returning what reached the clipboard. */
export function copy(editor: HtmlEditor, type: "copy" | "cut" = "copy"): Record<string, string> {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const values: Record<string, string> = {};
  Object.defineProperty(event, "clipboardData", { value: { setData: (k: string, v: string) => (values[k] = v), clearData: () => {} } });
  editor.view.contentDOM.dispatchEvent(event);
  return values;
}
