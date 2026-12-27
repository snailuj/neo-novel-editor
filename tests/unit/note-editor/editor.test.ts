import { afterEach, describe, expect, it, mock } from './kit.ts';
import { SAMPLE } from './fixtures.ts';
import { mount, press, select, type } from './mount.ts';

afterEach(() => {
  document.body.textContent = "";
});

const after = (doc: string, needle: string): number => doc.indexOf(needle) + needle.length;
const shown = (dom: HTMLElement): string[] => [...dom.querySelectorAll(".cm-content .cm-line")].map((l) => l.textContent ?? "");

describe("live mode", () => {
  it("shows the text of each block without its tags", () => {
    const editor = mount(SAMPLE);
    expect(shown(editor.view.dom)).toEqual(["Harbour", "The old quay & the keeper.", "rope", "lamp oil"]);
    expect(editor.view.dom.querySelector(".hne-head")?.textContent).toContain("place, harbour");
    expect(editor.getDoc()).toBe(SAMPLE);
  });

  it("escapes typed text through the one filter", () => {
    const editor = mount(SAMPLE);
    select(editor, after(SAMPLE, "<li>rope"));
    type(editor, " <&");
    expect(editor.getDoc()).toBe(SAMPLE.replace("<li>rope", "<li>rope &lt;&amp;"));
  });

  it("splits a block on Enter and takes it back on Backspace", () => {
    const editor = mount(SAMPLE);
    select(editor, after(SAMPLE, "<li>ro"));
    press(editor, "Enter");
    expect(editor.getDoc()).toBe(SAMPLE.replace("<li>rope</li>", "<li>ro</li>\n<li>pe</li>"));
    press(editor, "Backspace");
    expect(editor.getDoc()).toContain("<li>ro</li>\n</ul>\n<p>pe</p>\n<ul>");
    press(editor, "Backspace");
    expect(editor.getDoc()).toBe(SAMPLE);
  });

  it("never lets a transaction cut a tag", () => {
    const warn = mock.method(console, "warn");
    const editor = mount(SAMPLE);
    const from = SAMPLE.indexOf("<strong>") + 3;
    editor.view.dispatch({ changes: { from, to: SAMPLE.indexOf("old") + 2 }, userEvent: "delete.selection" });
    expect(editor.getDoc()).toBe(SAMPLE.replace("<strong>old</strong>", "<strong>d</strong>"));
    expect(warn.mock.callCount()).toBe(0);
    warn.mock.restore();
  });

  // Native editing and drag and drop arrive as bare transactions, with no key.
  it("reads a deletion of markup alone as Backspace or Delete", () => {
    const note = "<p>ab<strong>cd</strong></p>";
    const open = note.indexOf("<strong>");
    const native = (userEvent: string): string => {
      const editor = mount(note);
      editor.view.dispatch({ changes: { from: open, to: open + "<strong>".length }, userEvent });
      return editor.getDoc();
    };
    expect(native("delete.backward")).toBe("<p>a<strong>cd</strong></p>");
    expect(native("delete.forward")).toBe("<p>ab<strong>d</strong></p>");
  });

  it("reads a newline from the browser's own editing as Enter", () => {
    const editor = mount("<p>ab</p>");
    editor.view.dispatch({ changes: { from: 4, insert: "\n" }, userEvent: "input" });
    expect(editor.getDoc()).toBe("<p>a</p>\n<p>b</p>");
  });

  it("keeps CRLF line ends and a BOM through open and close", () => {
    const source = "\uFEFF<body>\r\n<p>a\r\nb</p>\r\n</body>\r\n";
    const editor = mount(source);
    expect(editor.getDoc()).toBe(source);
  });

  it("shows source with its tags in source mode, and the same bytes", () => {
    const editor = mount(SAMPLE, { mode: "source" });
    expect(shown(editor.view.dom).join("\n")).toContain('<h1 id="harbour">Harbour</h1>');
    editor.setMode("live");
    expect(shown(editor.view.dom)[0]).toBe("Harbour");
    expect(editor.getDoc()).toBe(SAMPLE);
  });
});

describe("a change made outside the editor", () => {
  const note = "<h1>Harbour</h1>\n<p>The wall is timber.</p>\n<p>Boats come in.</p>\n";
  const outside = note.replace("timber", "stone from the quarry");

  it("arrives as given, keeps the cursor in its words, and stays out of undo", () => {
    const editor = mount(note);
    select(editor, note.indexOf("come in"));
    type(editor, "all ");
    const mine = editor.getDoc();
    editor.update(mine.replace("timber", "stone from the quarry"));
    expect(editor.getDoc()).toBe(outside.replace("come in", "all come in"));
    expect(editor.view.state.sliceDoc(editor.view.state.selection.main.head).startsWith("come in")).toBe(true);
    editor.run("undo");
    expect(editor.getDoc()).toBe(outside);
  });

  it("may change what typing may not: tags and properties", () => {
    const editor = mount(note);
    const next = note.replaceAll("p>", "blockquote>");
    editor.update(next);
    expect(editor.getDoc()).toBe(next);
  });

  it("is no change at all when the text is the same", () => {
    const onChange = mock.fn();
    const editor = mount(note, { onChange });
    editor.update(note);
    expect(onChange.mock.callCount()).toBe(0);
  });
});

describe("going to a place", () => {
  it("puts the cursor where the words are, even when asked for a tag", () => {
    const doc = "<h1>Harbour</h1>\n<p>One.</p>\n<p>Two.</p>\n";
    const editor = mount(doc);
    editor.goTo(doc.indexOf("<p>Two"));
    expect(doc.slice(editor.view.state.selection.main.head)).toMatch(/^Two/);
    editor.goTo(doc.indexOf("wo."));
    expect(doc.slice(editor.view.state.selection.main.head)).toMatch(/^wo\./);
    editor.goTo(doc.length);
    expect(doc.slice(0, editor.view.state.selection.main.head)).toMatch(/Two\.$/);
  });
});

it("reads a file that starts with a byte order mark as one without, and keeps the mark", () => {
  const plain = "<!doctype html>\n<html>\n<head>\n<meta name=\"tags\" content=\"tide\">\n<title>Quay</title>\n</head>\n<body>\n<p>Tide.</p>\n</body>\n</html>\n";
  const lines = (editor: ReturnType<typeof mount>) => [...editor.view.contentDOM.querySelectorAll(".cm-line")].map((line) => line.textContent);
  const editor = mount(`\uFEFF${plain}`);
  expect(lines(editor)).toEqual(lines(mount(plain)));
  expect(lines(editor)).toEqual(["Tide."]);
  select(editor, `\uFEFF${plain}`.indexOf("Tide.") + 5);
  type(editor, " In");
  press(editor, "Enter");
  type(editor, "Out");
  expect(editor.getDoc()).toBe(`\uFEFF${plain.replace("Tide.</p>", "Tide. In</p>\n<p>Out</p>")}`);
});
