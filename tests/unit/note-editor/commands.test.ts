import { afterEach, describe, expect, it } from './kit.ts';
import { undo } from '@codemirror/commands';
import type { CommandName, HtmlEditor } from '../../../src/note-editor/index.ts';
import { marked, withCursor } from './marked.ts';
import { mount, press, select, type } from './mount.ts';

afterEach(() => {
  document.body.textContent = "";
});

function open(input: string): HtmlEditor {
  const { source, from, to } = marked(input);
  const editor = mount(source);
  editor.view.dispatch({ selection: { anchor: from, head: to } });
  return editor;
}

function shown(editor: HtmlEditor): string {
  const { from, to } = editor.view.state.selection.main;
  const doc = editor.getDoc();
  return from === to ? withCursor(doc, from) : withCursor(withCursor(doc, to), from);
}

const ran = (input: string, command: CommandName): string => {
  const editor = open(input);
  editor.run(command);
  return shown(editor);
};

const typed = (input: string, text: string): string => {
  const editor = open(input);
  type(editor, text);
  return shown(editor);
};

describe("inline formatting", () => {
  it("wraps a selection, and takes it off again", () => {
    expect(ran("<p>a |bold| word</p>", "bold")).toBe("<p>a <strong>|bold|</strong> word</p>");
    expect(ran("<p>a <strong>|bold|</strong> word</p>", "bold")).toBe("<p>a |bold| word</p>");
    expect(ran("<p>a <b>one |two| three</b></p>", "bold")).toBe("<p>a <b>one </b>|two|<b> three</b></p>");
  });

  it("stays nested when the selection crosses another element", () => {
    expect(ran("<p><em>a |b</em> c|d</p>", "bold")).toBe("<p><em>a <strong>|b</strong></em><strong> c|</strong>d</p>");
  });

  it("acts on the word under the cursor", () => {
    expect(ran("<p>one tw|o three</p>", "italic")).toBe("<p>one <em>tw|o</em> three</p>");
    expect(ran("<p>one tw|o</p>", "strike")).toBe("<p>one <s>tw|o</s></p>");
    expect(ran("<p>one tw|o</p>", "code")).toBe("<p>one <code>tw|o</code></p>");
  });

  it("applies to what is typed next, and stops when pressed again", () => {
    const editor = open("<p>a |</p>");
    editor.run("bold");
    expect(editor.active().has("bold")).toBe(true);
    type(editor, "hi");
    editor.run("bold");
    type(editor, " yo");
    expect(shown(editor)).toBe("<p>a <strong>hi</strong> yo|</p>");
  });
});

describe("block type", () => {
  it("renames a block, and back", () => {
    expect(ran('<p id="a">ti|tle</p>', "heading2")).toBe('<h2 id="a">ti|tle</h2>');
    expect(ran("<h2>ti|tle</h2>", "paragraph")).toBe("<p>ti|tle</p>");
    expect(ran("<p>ti|tle\n</p>", "heading1")).toBe("<h1>ti|tle\n</h1>");
  });

  it("acts on the loose text under the cursor, not the first in the body", () => {
    expect(ran("<body>one\n<p>two</p>\nthr|ee</body>", "heading2")).toBe("<body>one\n<p>two</p>\n<h2>thr|ee</h2></body>");
  });

  it("gives loose text in a figure its own heading and leaves the figure", () => {
    expect(ran("<figure>ab|<figcaption>c</figcaption></figure>", "heading1")).toBe("<figure><h1>ab|</h1><figcaption>c</figcaption></figure>");
  });

  it("gathers paragraphs into one list and lets them out again", () => {
    expect(ran("<p>a|a</p>\n<p>b|b</p>", "bulletList")).toBe("<ul>\n<li>a|a</li>\n<li>b|b</li>\n</ul>");
    expect(ran("<ul>\n<li>a|a</li>\n<li>b|b</li>\n</ul>", "bulletList")).toBe("<p>a|a</p>\n<p>b|b</p>");
  });

  it("joins the list next door", () => {
    expect(ran("<ul>\n<li>a</li>\n</ul>\n<p>b|</p>", "bulletList")).toBe("<ul>\n<li>a</li>\n<li>b|</li>\n</ul>");
  });

  it("changes a list's kind", () => {
    expect(ran("<ul>\n<li>a|</li>\n</ul>", "numberedList")).toBe("<ol>\n<li>a|</li>\n</ol>");
    expect(ran("<ul>\n<li>a|</li>\n</ul>", "taskList")).toBe('<ul>\n<li><input type="checkbox"> a|</li>\n</ul>');
    expect(ran("<p>a|</p>", "taskList")).toBe('<ul>\n<li><input type="checkbox"> a|</li>\n</ul>');
  });

  it("quotes and unquotes", () => {
    expect(ran("<p>a|</p>", "quote")).toBe("<blockquote><p>a|</p></blockquote>");
    expect(ran("<blockquote><p>a|</p></blockquote>", "quote")).toBe("<p>a|</p>");
  });

  it("adds a rule with somewhere to type after it", () => {
    expect(ran("<p>a|</p>", "rule")).toBe("<p>a</p>\n<hr>\n<p>|</p>");
    expect(ran("<p>a|</p>\n<p>b</p>", "rule")).toBe("<p>a</p>\n<hr>\n<p>|b</p>");
  });

  it("puts a rule after a whole list, not inside it", () => {
    expect(ran("<blockquote><ul><li>a|</li></ul></blockquote>", "rule")).toBe("<blockquote><ul><li>a</li></ul>\n<hr>\n<p>|</p></blockquote>");
  });

  it("reports what applies at the cursor", () => {
    expect([...open("<ol><li><em><a href='x'>y|</a></em></li></ol>").active()].sort()).toEqual(["italic", "link", "numberedList"]);
    expect([...open("<blockquote><p>y|</p></blockquote>").active()].sort()).toEqual(["paragraph", "quote"]);
    expect([...open("<h3>y|</h3>").active()]).toEqual(["heading3"]);
  });

  it("opens a link again, its name selected", () => {
    const editor = mount('<p>see <a href="keeper.html">the keeper</a></p>');
    select(editor, '<p>see <a href="keeper.html">the '.length);
    editor.run("link");
    expect(editor.getDoc()).toBe("<p>see [Keeper|the keeper</p>");
    const { from, to } = editor.view.state.selection.main;
    expect(editor.view.state.sliceDoc(from, to)).toBe("Keeper");
  });

  it("does nothing to a read-only note", () => {
    const editor = open("<p>a|</p>");
    editor.setReadOnly(true);
    expect(editor.run("heading1")).toBe(false);
    press(editor, "Enter");
    expect(editor.getDoc()).toBe("<p>a</p>");
  });
});

describe("shortcuts", () => {
  it.each([
    ["# ", "<h1>|</h1>"],
    ["## ", "<h2>|</h2>"],
    ["### ", "<h3>|</h3>"],
    ["- ", "<ul>\n<li>|</li>\n</ul>"],
    ["1. ", "<ol>\n<li>|</li>\n</ol>"],
    ["> ", "<blockquote><p>|</p></blockquote>"],
    ["[] ", '<ul>\n<li><input type="checkbox"> |</li>\n</ul>'],
    ["---", "<hr>\n<p>|</p>"],
    ["**a b**", "<p><strong>a b</strong>|</p>"],
    ["*a b*", "<p><em>a b</em>|</p>"],
    ["`a*b`", "<p><code>a*b</code>|</p>"],
    ["a - ", "<p>a - |</p>"],
    ["2 * 3 * ", "<p>2 * 3 * |</p>"],
  ])("turns %j into markup", (keys, out) => {
    expect(typed("<p>|</p>", keys)).toBe(out);
  });

  it.each([
    ["- ", "<ul>\r\n<li>|</li>\r\n</ul>\r\n<p>b</p>", "<p>|</p>\r\n<p>b</p>"],
    ["---", "<hr>\r\n<p>|</p>\r\n<p>b</p>", "<p>|</p>\r\n<p>b</p>"],
    ["*", "<p><em>a\r\nb</em>|</p>", "<p>*a\r\nb|</p>"],
  ])("keeps the line ends of a note from Windows (%j)", (keys, out, from) => {
    expect(typed(from!, keys)).toBe(out);
  });

  it("is taken back by one undo", () => {
    const editor = open("<p>|</p>");
    type(editor, "- ");
    undo(editor.view);
    expect(editor.getDoc()).toBe("<p>- </p>");
  });

  it("is a step of its own, apart from what is typed after it", () => {
    const editor = open("<p>|</p>");
    type(editor, "**a**");
    type(editor, "bc");
    undo(editor.view);
    expect(editor.getDoc()).toBe("<p><strong>a</strong></p>");
  });

  it("leaves asterisks alone inside a code span still being typed", () => {
    expect(typed("<p>|</p>", "`x *y*")).toBe("<p>`x *y*|</p>");
  });
});
