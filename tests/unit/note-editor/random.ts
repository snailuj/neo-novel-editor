// Random editing, the same every time for the same seed.

import type { EditorView } from '@codemirror/view';

export function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(list: readonly T[]): T => list[int(list.length)]! };
}

export type Random = ReturnType<typeof random>;

export const CHARS = ["a", "b", "c", "e", "o", " ", " ", " ", "<", ">", "&", "*", "*", "`", "[", "]", "-", "-", "#", "1", ".", '"', "é", "🚢"];
export const PASTES: { html?: string; text?: string }[] = [
  { text: "plain" },
  { text: "two\n\nparas <&>" },
  { text: "line\nbreak" },
  { html: "<p><strong>rich</strong> bit</p>" },
  { html: "<h2>head</h2><ul><li>x</li><li><em>y</em><ul><li>z</li></ul></li></ul><p>tail</p>" },
  { html: "<ol><li>n</li></ol>" },
  { html: "<blockquote><p>q</p></blockquote>" },
  { html: '<div><a href="k.html">k</a><br>after<table><tr><td>cell</td></tr></table></div>' },
  { text: "https://example.org/x" },
];
export const MARKERS = ["# ", "## ", "- ", "1. ", "> ", "[] ", "---", "**w**", "*w*", "`w`", "[["];

export function typeChar(editor: { view: EditorView }, char: string): void {
  const { from, to } = editor.view.state.selection.main;
  editor.view.dispatch({ changes: { from, to, insert: char }, selection: { anchor: from + char.length }, userEvent: "input.type" });
}
