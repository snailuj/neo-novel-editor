import { afterEach, describe, expect, it } from './kit.ts';
import { history, undo } from '@codemirror/commands';
import { backspace, deleteForward, deleteRange, insertText, softBreak, splitBlock, type Edit } from '../../../src/note-editor/edits.ts';
import { parseModel, type Model } from '../../../src/note-editor/model.ts';
import { applyChanges } from '../../../src/note-editor/patch.ts';
import { reveal } from '../../../src/note-editor/state.ts';
import { marked, withCursor } from './marked.ts';
import { inCell, mount, press, select, type as typed } from './mount.ts';

const run = (input: string, op: (model: Model, from: number, to: number) => Edit): string => {
  const { source, from, to } = marked(input);
  const edit = op(parseModel(source), from, to);
  return withCursor(applyChanges(source, edit.changes), edit.cursor);
};
const del = (input: string) => run(input, (m, from, to) => deleteRange(m, from, to));
const type = (input: string, text: string) => run(input, (m, from, to) => insertText(m, from, to, text));
const enter = (input: string) => run(input, (m, from) => splitBlock(m, from));
const back = (input: string) => run(input, (m, from) => backspace(m, from));
const forward = (input: string) => run(input, (m, from) => deleteForward(m, from));

describe("deleting a selection", () => {
  it("keeps the tags of an inline element it only partly covers", () => {
    expect(del("<p>ab<strong>c|d</strong>ef|g</p>")).toBe("<p>ab<strong>c|</strong>g</p>");
    expect(del("<p>a|b<em>cd|e</em></p>")).toBe("<p>a|<em>e</em></p>");
  });

  it("removes an inline element it covers or empties", () => {
    expect(del("<p>a|<strong>bc</strong>|d</p>")).toBe("<p>a|d</p>");
    expect(del("<p>a<strong>|bc|</strong>d</p>")).toBe("<p>a|d</p>");
  });

  it("joins the end of the last run to the first and drops the blocks between", () => {
    expect(del("<p>ab|c</p>\n<p>gone</p>\n<hr>\n<p>de|f</p>")).toBe("<p>ab|f</p>");
  });

  it("carries the formatting of both ends across a join", () => {
    expect(del("<p><em>ab|c</em></p>\n<p><strong>d|ef</strong> g</p>")).toBe("<p><em>ab|</em><strong>ef</strong> g</p>");
    expect(del("<p><em>ab|c</em></p>\n<p><em>d|ef</em></p>")).toBe("<p><em>ab|ef</em></p>");
  });

  it("keeps the element two joined halves now share", () => {
    expect(del("<ul>\n<li>o<code>|ne</code></li>\n<li><code>tw|o</code> x</li>\n</ul>")).toBe("<ul>\n<li>o<code>|o</code> x</li>\n</ul>");
  });

  it("removes a list it leaves with no items, and keeps one with items left", () => {
    expect(del("<p>ab|c</p>\n<ul>\n<li>d|ef</li>\n</ul>")).toBe("<p>ab|ef</p>");
    expect(del("<p>ab|c</p>\n<ul>\n<li>d|ef</li>\n<li>g</li>\n</ul>")).toBe("<p>ab|ef</p>\n<ul>\n<li>g</li>\n</ul>");
  });

  it("does not merge a list it is deleting into the one that stays", () => {
    expect(del("<p>a|b</p>\n<ol>\n<li>c</li>\n</ol><h1>d</h1>\n<ol>\n<li>e|f</li>\n<li>g</li>\n</ol>")).toBe(
      "<p>a|f</p>\n<ol>\n<li>g</li>\n</ol>",
    );
  });

  it("keeps the next list whole when the one before the heading goes", () => {
    expect(del("<p>|x</p>\n<ol>\n<li>c</li>\n</ol><h1>|d</h1>\n<ol>\n<li>e</li>\n</ol>")).toBe("<p>|d</p><ol>\n<li>e</li>\n</ol>");
  });

  it("joins two lists again when what parted them goes", () => {
    expect(back("<ul>\n<li>a</li>\n</ul>\n<p>|</p>\n<ul>\n<li>b</li>\n</ul>")).toBe("<ul>\n<li>a|</li>\n<li>b</li>\n</ul>");
  });

  it("never cuts into a comment or half a surrogate pair", () => {
    expect(del("<p>ab<!-- c|c -->d|e</p>")).toBe("<p>ab|e</p>");
    // Between blocks there is no run to say where the comment lies.
    expect(del("<p>a</p>\n<!-- x|y -->\n<p>c|d</p>")).toBe("<p>a</p>\n<p>|d</p>");
    expect(del("<p>a\ud83d|\udea2b|c</p>")).toBe("<p>a|c</p>");
  });

  it("types over a selection that starts between list items", () => {
    expect(type("<body><ul>|<li></li></ul></body>|\n", '"')).toBe('<body><p>"|</p></body>\n');
  });

  it("does not send the cursor back past a rule", () => {
    expect(del("<p>a</p>\n<hr>\n|<p>bc</p>|\n<p>d</p>")).toBe("<p>a</p>\n<hr>\n\n<p>|d</p>");
  });

  it("keeps a container whose other tag is outside the range", () => {
    expect(del("<ul>\n<li>a</li>\n<li>b|b</li>\n</ul>\n<p>c|c</p>")).toBe("<ul>\n<li>a</li>\n<li>b|c</li>\n</ul>");
  });

  it("never touches the head, and leaves a paragraph behind when the body empties", () => {
    const note = "<head><title>T</title></head>\n<body>\n<h1>a</h1>\n<p>b</p>\n</body>";
    const { source } = marked(`|${note}`);
    const edit = deleteRange(parseModel(source), 0, source.length);
    const out = withCursor(applyChanges(source, edit.changes), edit.cursor);
    expect(out).toBe("<head><title>T</title></head>\n<body><p>|</p></body>");
  });
});

describe("typing", () => {
  it("escapes what would be markup", () => {
    expect(type("<p>a|</p>", "<b&>")).toBe("<p>a&lt;b&amp;>|</p>");
  });

  it("keeps the formatting of a word typed over", () => {
    expect(type("<p>a <strong>|old|</strong> b</p>", "new")).toBe("<p>a <strong>new|</strong> b</p>");
  });

  it("wraps text typed where no run is", () => {
    expect(type("<body>|</body>", "x")).toBe("<body><p>x|</p></body>");
  });

  it("goes to the text beside it rather than between list items", () => {
    expect(type("<ul>\n<li>a</li>|\n<li>b</li>\n</ul>", "x")).toBe("<ul>\n<li>ax|</li>\n<li>b</li>\n</ul>");
    expect(type("<p>\n|\na</p>", "x")).toBe("<p>\n\nx|a</p>");
  });

  it("makes a new item when the list has no text beside it", () => {
    expect(type("<hr><ul>|</ul><hr>", "x")).toBe("<hr><ul><li>x|</li></ul><hr>");
  });

  it("never parts the two halves of a Windows line end", () => {
    expect(del("<ul>\r\n<li>a</li>\r|\n</ul>|")).toBe("<ul>\r\n<li>a|</li></ul>");
  });

  it("never splits a character reference", () => {
    expect(type("<p>a&a|mp;b</p>", "x")).toBe("<p>ax|&amp;b</p>");
  });
});

describe("Enter", () => {
  it("splits a paragraph, closing and reopening what is open, without copying the id", () => {
    expect(enter('<p id="x" class="c"><em>ab|cd</em></p>')).toBe('<p id="x" class="c"><em>ab</em></p>\n<p class="c"><em>|cd</em></p>');
  });

  it("does not leave an empty element behind at the edge of a bold word", () => {
    expect(enter("<p><strong>ab|</strong> cd</p>")).toBe("<p><strong>ab</strong></p>\n<p>| cd</p>");
  });

  it("starts a paragraph after a heading", () => {
    expect(enter('<h2 id="h">Title|</h2>')).toBe('<h2 id="h">Title</h2>\n<p>|</p>');
  });

  it("opens an empty line above when at the start", () => {
    expect(enter('<h2 id="h">|Title</h2>')).toBe('<p></p>\n<h2 id="h">|Title</h2>');
  });

  it("makes a new item, unchecked in a task list", () => {
    expect(enter('<ul>\n<li><input type="checkbox" checked> ab|</li>\n</ul>')).toBe(
      '<ul>\n<li><input type="checkbox" checked> ab</li>\n<li><input type="checkbox"> |</li>\n</ul>',
    );
  });

  it("leaves the list from an empty item", () => {
    expect(enter("<ul>\n<li>a</li>\n<li>|</li>\n</ul>")).toBe("<ul>\n<li>a</li>\n</ul>\n<p>|</p>");
    expect(enter("<ol>\n<li>a</li>\n<li>|</li>\n<li>c</li>\n</ol>")).toBe("<ol>\n<li>a</li>\n</ol>\n<p>|</p>\n<ol>\n<li>c</li>\n</ol>");
  });

  it("outdents an empty nested item", () => {
    expect(enter("<ul><li>a<ul><li>b</li><li>|</li></ul></li></ul>")).toBe("<ul><li>a<ul><li>b</li></ul></li>\n<li>|</li></ul>");
  });

  it("is a newline in pre, and Shift-Enter is a break elsewhere", () => {
    expect(enter("<pre>a|b</pre>")).toBe("<pre>a\n|b</pre>");
    expect(run("<p>a|b</p>", (m, from) => softBreak(m, from))).toBe("<p>a<br>|b</p>");
  });

  it("closes and reopens formatting when splitting text written straight into the body", () => {
    expect(enter("<body><code>w|x</code></body>")).toBe("<body><p><code>w</code></p>\n<p><code>|x</code></p></body>");
  });

  it("adds the close tag a block was missing", () => {
    expect(enter("<body>\n<p>ab|cd\n</body>")).toBe("<body>\n<p>ab</p>\n<p>|cd</p>\n</body>");
  });
});

describe("Backspace and Delete", () => {
  it("delete one visible thing, whole", () => {
    expect(back("<p>a&amp;|b</p>")).toBe("<p>a|b</p>");
    expect(back("<p>a<strong>b</strong>|c</p>")).toBe("<p>a|c</p>");
    expect(back("<p>a<br>|c</p>")).toBe("<p>a|c</p>");
    expect(forward("<p>a|<em>bc</em></p>")).toBe("<p>a<em>|c</em></p>");
  });

  it("turn a heading or quote into a paragraph before joining", () => {
    expect(back('<p>a</p>\n<h2 id="h">|b</h2>')).toBe('<p>a</p>\n<p id="h">|b</p>');
    expect(back("<p>a</p>\n<p>|b</p>")).toBe("<p>a|b</p>");
    expect(back("<p>a</p>\n<blockquote><p>|b</p></blockquote>")).toBe("<p>a</p>\n<p>|b</p>");
  });

  it("turn a list item into a paragraph, splitting the list", () => {
    expect(back("<ul>\n<li>a</li>\n<li>|b</li>\n<li>c</li>\n</ul>")).toBe("<ul>\n<li>a</li>\n</ul>\n<p>|b</p>\n<ul>\n<li>c</li>\n</ul>");
    expect(back('<ul>\n<li><input type="checkbox"> |b</li>\n</ul>')).toBe("<p>|b</p>");
  });

  it("move the last nested item out with what follows its list, losing nothing", () => {
    const nested = (item: string, tail: string) => `<ul>\n<li>a\n<ul>\n${item}\n</ul>\n${tail}</li>\n<li>z</li>\n</ul>`;
    const moved = "<ul>\n<li>a\n<ul>\n<li>b</li>\n</ul></li>\n<li>|";
    const rest = "</li>\n<li>z</li>\n</ul>";
    expect(back(nested("<li>b</li>\n<li>|c</li>", "<p>d</p>\n"))).toBe(`${moved}c\n<p>d</p>\n${rest}`);
    expect(enter(nested("<li>b</li>\n<li>|</li>", "<p>d</p>\n"))).toBe(`${moved}\n<p>d</p>\n${rest}`);
    // text of the item's own and text after the list keep a line each
    expect(back(nested("<li>b</li>\n<li>|c</li>", "d"))).toBe(`${moved}c<br>\nd${rest}`);
    expect(back(nested("<li>b</li>\n<li>|c<hr></li>", "d"))).toBe(`${moved}c<hr>\nd${rest}`);
    expect(back(nested("<li>|c</li>", "d"))).toBe(`<ul>\n<li>a\n</li>\n\n<li>|c<br>\nd${rest}`);
    expect(back(nested("<li>b</li>\n<li>|c<ul><li>x</li></ul></li>", "d"))).toBe(`${moved}c<ul><li>x</li></ul>\nd${rest}`);
    // tags left implied
    expect(back("<ol><li>a<ul><li>b</li><li>|c</li></ol>")).toBe("<ol><li>a<ul><li>b</li></ul></li>\n<li>|c</li></ol>");
    expect(back("<ul><li>a<ul><li>b<li>|c</ul>d</ul>")).toBe("<ul><li>a<ul><li>b</ul></li>\n<li>|c<br>d</li></ul>");
    expect(back("<ul><li>a<ul><li>b<li>|c</ul></ul>")).toBe("<ul><li>a<ul><li>b</ul></li>\n<li>|c</li></ul>");
  });

  it("remove a rule or table before joining across it", () => {
    expect(back("<p>a</p>\n<hr>\n<p>|b</p>")).toBe("<p>a</p>\n<p>|b</p>");
    expect(forward("<p>a|</p>\n<table></table>\n<p>b</p>")).toBe("<p>a|</p>\n<p>b</p>");
  });

  it("remove an empty paragraph rather than the block before it", () => {
    expect(back("<p>a</p>\n<hr>\n<p>|</p>")).toBe("<p>a|</p>\n<hr>");
    expect(forward("<p>|</p>\n<h1>b</h1>")).toBe("<h1>|b</h1>");
  });
});

describe("a new line over a selection", () => {
  afterEach(() => {
    document.body.textContent = "";
  });

  type Door = (editor: ReturnType<typeof mount>) => void;
  const enterKey: Door = (editor) => press(editor, "Enter");
  const shiftEnter: Door = (editor) => press(editor, "Enter", { shiftKey: true });
  /** The browser's own editing, which the filter redoes. */
  const inserted = (text: string): Door => (editor) => {
    const { from, to } = editor.view.state.selection.main;
    editor.view.dispatch({ changes: { from, to, insert: text }, userEvent: "input.type" });
  };

  /** Goes through a live editor with the selection drawn both ways; one undo must put back text and selection. */
  function over(input: string, door: Door = enterKey): string {
    const { source, from, to } = marked(input);
    const results = [[from, to], [to, from]].map(([anchor, head]) => {
      const editor = mount(source, { extensions: [history()] });
      select(editor, anchor!, head);
      door(editor);
      const out = withCursor(editor.getDoc(), editor.view.state.selection.main.head);
      undo(editor.view);
      const back = editor.view.state.selection.main;
      expect([editor.getDoc(), back.anchor, back.head]).toEqual([source, anchor, head]);
      editor.destroy();
      return out;
    });
    expect(results[1], "drawn backwards").toBe(results[0]);
    return results[0]!;
  }

  const SMALLEST = "<ul>\n<li>a</li>\n</ul>\n<hr>\n|<h2>b</h2>|\n<hr>";
  const SMALLEST_OUT = "<ul>\n<li>a</li>\n</ul>\n<hr>\n<p>|</p>\n<hr>";

  it("stands where a heading between two rules was, and leaves the list above alone", () => {
    expect(over(SMALLEST)).toBe(SMALLEST_OUT);
  });

  it("is the same through the browser's own Enter and through Shift-Enter", () => {
    expect(over(SMALLEST, inserted("\n"))).toBe(SMALLEST_OUT);
    expect(over(SMALLEST, shiftEnter)).toBe(SMALLEST_OUT);
  });

  it("takes a typed letter too, not the text above", () => {
    expect(over("<ul>\n<li>a</li>\n</ul>\n|<h2>b</h2>|\n<hr>", inserted("x"))).toBe("<ul>\n<li>a</li>\n</ul>\n<p>x|</p>\n<hr>");
  });

  it("replaces several headings and rules at once", () => {
    expect(over("<ul>\n<li>a</li>\n</ul>\n<hr>\n|<h2>b</h2>\n<hr>\n<h3>c</h3>\n<hr>\n<h2>d</h2>|\n<hr>\n<p>e</p>")).toBe(
      "<ul>\n<li>a</li>\n</ul>\n<hr>\n<p>|</p>\n<hr>\n<p>e</p>",
    );
  });

  it("works at the start and at the end of the note", () => {
    expect(over("<body>\n|<h2>b</h2>\n<hr>|\n<p>c</p>\n</body>")).toBe("<body>\n<p>|</p>\n<p>c</p>\n</body>");
    expect(over("<body>\n<ul>\n<li>a</li>\n</ul>\n<hr>\n|<h2>b</h2>\n<hr>|\n</body>")).toBe(
      "<body>\n<ul>\n<li>a</li>\n</ul>\n<hr>\n<p>|</p>\n</body>",
    );
  });

  it("goes between two tables, and between a list and a rule", () => {
    expect(over("<p>a</p>\n<table></table>\n|<h2>b</h2>|\n<table></table>")).toBe("<p>a</p>\n<table></table>\n<p>|</p>\n<table></table>");
    expect(over("<ul>\n<li>a</li>\n</ul>\n|<h2>b</h2>|\n<hr>")).toBe("<ul>\n<li>a</li>\n</ul>\n<p>|</p>\n<hr>");
  });

  it("stays inside the blockquote the selection was in", () => {
    expect(over("<blockquote>\n<p>a</p>\n<hr>\n|<h2>b</h2>|\n<hr>\n</blockquote>")).toBe(
      "<blockquote>\n<p>a</p>\n<hr>\n<p>|</p>\n<hr>\n</blockquote>",
    );
  });

  it("goes on from the text left when one end of the selection is in it", () => {
    expect(over("<hr>\n|<h2>b</h2>\n<p>c|d</p>")).toBe("<hr>\n<p></p>\n<p>|d</p>");
    expect(over("<p>a|b</p>\n<h2>c</h2>|\n<hr>")).toBe("<p>a</p>\n<p>|</p>\n<hr>");
  });

  it("has a source line of its own when the selection takes in the line break before or after it", () => {
    for (const door of [enterKey, inserted("x")]) {
      const line = door === enterKey ? "<p>|</p>" : "<p>x|</p>";
      for (const picked of ["|<h2>b</h2>\n|", "\n|<h2>b</h2>|\n", "|\n<h2>b</h2>|\n", "|\n<h2>b</h2>\n|", "|\n|", "|\n  <h2>b</h2>\n\n|"]) {
        const lead = picked.startsWith("\n") || picked.startsWith("|\n") ? "" : "\n";
        const out = over(`<p>a</p>\n<hr>${lead}${picked}<hr>\n<p>c</p>`, door).split("\n").map((text) => text.trim()).filter(Boolean);
        expect(out, picked).toEqual(["<p>a</p>", "<hr>", line, "<hr>", "<p>c</p>"]);
      }
      expect(over("<p>a</p>\n|<ul>\n<li>b</li>\n</ul>\n|<p>c</p>", door)).toBe(`<p>a</p>\n${line}\n<p>c</p>`);
      expect(over("<p>a</p>\n<ul>\n|<li>b</li>\n|</ul>\n<p>c</p>", door)).toBe(`<p>a</p>\n${line}\n<p>c</p>`);
    }
    // a file laid out without line breaks gets none
    expect(over("<hr>|<h2>b</h2>|<hr>")).toBe("<hr><p>|</p><hr>");
  });

  it("is the block itself where its text, on lines of its own, was all selected", () => {
    expect(over("<p>|\none two\n|</p>\n<p>c</p>")).toBe("<p>\n|\n</p>\n<p>c</p>");
    expect(over("<ul>\n<li>|\none\n|</li>\n</ul>", inserted("x"))).toBe("<ul>\n<li>\nx|\n</li>\n</ul>");
  });

  it("is an item where the list keeps others", () => {
    expect(over("<ul>\n<li>a</li>\n|<li>b</li>|\n<li>c</li>\n</ul>")).toBe("<ul>\n<li>a</li>\n<li>|</li>\n<li>c</li>\n</ul>");
  });

  it("is an item when only the first one goes, or only the last and what follows the list", () => {
    expect(over("<ul>\n|<li>a</li>|\n<li>b</li>\n</ul>")).toBe("<ul>\n<li>|</li>\n<li>b</li>\n</ul>");
    expect(over("<ul>\n<li>a</li>\n|<li>b</li>\n</ul>\n<h2>c</h2>|\n<hr>")).toBe("<ul>\n<li>a</li>\n<li>|</li></ul>\n<hr>");
  });

  it("keeps a format picked for the next letter", () => {
    const wrap = { before: "<strong>", after: "</strong>" };
    expect(run("<p>a</p>\n|<h2>b</h2>|\n<hr>", (m, from, to) => insertText(m, from, to, "x", wrap))).toBe(
      "<p>a</p>\n<p><strong>x|</strong></p>\n<hr>",
    );
  });

  it("is a paragraph where the whole of a list went, and does not join the lists beside it", () => {
    expect(over("<p>a</p>\n<ul>\n|<li>b</li>|\n</ul>\n<p>c</p>")).toBe("<p>a</p>\n<p>|</p>\n<p>c</p>");
    expect(over("<p>a</p>\n<ul>\n|<li>b</li>|\n</ul>\n<p>c</p>", inserted("x"))).toBe("<p>a</p>\n<p>x|</p>\n<p>c</p>");
    expect(over("<ol>\n<li>a</li>\n</ol>\n<ul>\n|<li>b</li>|\n</ul>\n<ol>\n<li>c</li>\n</ol>")).toBe(
      "<ol>\n<li>a</li>\n</ol>\n<p>|</p>\n<ol>\n<li>c</li>\n</ol>",
    );
  });

  it("leaves the list after the selection a list of its own, which Backspace joins to the one before", () => {
    const lists = "<ul>\n<li>a|</li>\n</ul>\n<ul>\n<li>b|</li>\n</ul>\n<ul>\n<li>c</li>\n</ul>";
    expect(over(lists)).toBe("<ul>\n<li>a</li>\n<li>|</li>\n</ul>\n<ul>\n<li>c</li>\n</ul>");
    // a phone's Enter, which comes with no key
    expect(over(lists, inserted("\n"))).toBe(over(lists));
    expect(over(lists, inserted("x"))).toBe("<ul>\n<li>ax|</li>\n</ul>\n<ul>\n<li>c</li>\n</ul>");
    expect(over(lists, (editor) => press(editor, "Backspace"))).toBe("<ul>\n<li>a|</li>\n<li>c</li>\n</ul>");
  });

  it("leaves Backspace taking only what was selected", () => {
    expect(over(SMALLEST, (editor) => press(editor, "Backspace"))).toBe("<ul>\n<li>a</li>\n</ul>\n<hr>\n|\n<hr>");
  });

  /** The browser asks before it puts a letter in; the letter goes in as CodeMirror would put it if nobody takes it. */
  const asks = (editor: ReturnType<typeof mount>, init: InputEventInit = {}): boolean =>
    !editor.view.contentDOM.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "x", bubbles: true, cancelable: true, ...init }));

  const composes = (editor: ReturnType<typeof mount>): boolean =>
    editor.view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));

  it("takes a letter from the browser where an end of the selection is outside the text", () => {
    const takes: Door = (editor) => { expect(asks(editor)).toBe(true); };
    expect(over("<hr>\n|<h2>b</h2>|\n<hr>\n<p>c</p>", takes)).toBe("<hr>\n<p>x|</p>\n<hr>\n<p>c</p>");
    expect(over("<p>a|b</p>|\n<hr>\n<p>c</p>", takes)).toBe("<p>ax|</p>\n<hr>\n<p>c</p>");
    expect(over("<hr>\n|<p>b|c</p>", takes)).toBe("<hr>\n<p>x|c</p>");
  });

  it("takes a whole word typed, a letter at a time", () => {
    /** A letter nobody takes goes in at the caret, as CodeMirror puts it. */
    const word: Door = (editor) => [..."hello"].forEach((data) => { if (!asks(editor, { data })) typed(editor, data); });
    const picks: [string, string][] = [
      ["<ul>\n<li>|one two\n|<ul>\n<li>in</li>\n</ul>\n</li>\n</ul>", "<ul>\n<li>hello|\n<ul>\n<li>in</li>\n</ul>\n</li>\n</ul>"],
      ["<ul>\n<li>one |two\n<ul>\n<li>in</li>\n</ul>|\n</li>\n</ul>", "<ul>\n<li>one hello|\n</li>\n</ul>"],
      ["<p>\n|one two\n|</p>\n<p>end</p>", "<p>\nhello|\n</p>\n<p>end</p>"],
      ["<p>|\none two\n|</p>\n<p>end</p>", "<p>\nhello|\n</p>\n<p>end</p>"],
      ["<blockquote>quoted |words\n|</blockquote>\n<hr>", "<blockquote>quoted hello|\n</blockquote>\n<hr>"],
      ["<hr>|\nloose text\n|<hr>\n<p>end</p>", "<hr>\nhello|\n<hr>\n<p>end</p>"],
      ["|one two\n|", "hello|\n"],
      ["|<title>T</title>\none two\n|", "<title>T</title>\nhello|\n"],
      ["<hr>\n|<h2>b</h2>|\n<hr>", "<hr>\n<p>hello|</p>\n<hr>"],
      ["<hr>\n|<p>hard\n|wrapped</p>", "<hr>\n<p>hello|wrapped</p>"],
    ];
    for (const [input, output] of picks) expect(over(input, word), input).toBe(output);
  });

  it("goes outside a link at whose edge the selection starts or ends, and the link stays whole", () => {
    for (const [open, close] of [["[[Sea|", "]]"], ['<a href="k.html">', "</a>"]] as const) {
      const link = `${open}Quay${close}`;
      for (const [source, from, to, gives] of [
        [`<p>${link}</p>\n<hr>\n<p>c</p>`, `<p>${open}Quay`, `<p>${link}</p>`, `<p>${link}x</p>\n<hr>\n<p>c</p>`],
        [`<hr>\n<p>${link}</p>`, "<hr>\n", `<hr>\n<p>${open}`, `<hr>\n<p>x${link}</p>`],
        [`<hr>\n<p>${link} now</p>`, "<hr>\n", `<hr>\n<p>${open}Quay`, "<hr>\n<p>x now</p>"],
        // while one that ends among its words leaves the rest of them in it
        [`<hr>\n<p>${link} now</p>`, "<hr>\n", `<hr>\n<p>${open}Qu`, `<hr>\n<p>${open}xay${close} now</p>`],
      ] as const) {
        const editor = mount(source);
        select(editor, from.length, to.length);
        expect(asks(editor)).toBe(true);
        expect(editor.getDoc()).toBe(gives);
        editor.destroy();
      }
    }
  });

  it("leaves the browser every other letter, a composed one and a corrected word", () => {
    const leaves = (input: string, init?: InputEventInit, options = {}): void => {
      const { source, from, to } = marked(input);
      const editor = mount(source, options);
      select(editor, from, to);
      expect(asks(editor, init), input).toBe(false);
      expect(editor.getDoc()).toBe(source);
      editor.destroy();
    };
    const RULE = "<hr>\n|<h2>b</h2>|\n<hr>";
    leaves("<p>a|b|c</p>\n<hr>");
    leaves("<p>a|b</p>\n<hr>\n<p>c|d</p>");
    leaves("<p>ab|</p>\n<hr>");
    leaves(RULE, { inputType: "insertCompositionText", isComposing: true, cancelable: false });
    leaves(RULE, { isComposing: true });
    leaves(RULE, { cancelable: false });
    leaves(RULE, { inputType: "insertReplacementText", data: "word" });
    leaves(RULE, {}, { readOnly: true });
    leaves(RULE, {}, { mode: "source" });
  });

  it("leaves a cell and a block shown as its source to the browser", () => {
    const before = "<body>\n<table>\n<tr><td>a<!--b--></td></tr>\n</table>\n</body>";
    const table = mount(before);
    select(table, before.indexOf("a<!--"));
    const cell = inCell(table);
    select(cell, 0, cell.view.state.doc.length);
    expect(asks(cell as typeof table)).toBe(false);
    table.destroy();

    const editor = mount("<hr>\n<table></table>\n<hr>");
    editor.view.dispatch({ effects: reveal.of({ from: 5, to: 20 }), selection: { anchor: 5, head: 12 } });
    expect(asks(editor)).toBe(false);
    composes(editor);
    expect(editor.getDoc()).toBe("<hr>\n<table></table>\n<hr>");
    editor.destroy();
  });

  it("is there before the first letter of a composed word, and goes with it in one undo", () => {
    const word: Door = (editor) => {
      composes(editor);
      const { head } = editor.view.state.selection.main;
      editor.view.dispatch({ changes: { from: head, insert: "é" }, selection: { anchor: head + 1 }, userEvent: "input.type.compose.start" });
    };
    expect(over("<ul>\n<li>a</li>\n</ul>\n|<h2>b</h2>\n<hr>|\n<p>c</p>", word)).toBe("<ul>\n<li>a</li>\n</ul>\n<p>é|</p>\n<p>c</p>");
    expect(over("<p>|\none two\n|</p>\n<p>c</p>", word)).toBe("<p>é|\n\n</p>\n<p>c</p>");
  });

  it("is not there for a composed word that has an end of the selection in text", () => {
    for (const input of ["<p>\n|one two\n|</p>\n<p>c</p>", "<p>a|</p>\n<hr>|\n<p>c</p>", "<ul>\n|<li>|a</li>\n</ul>"]) {
      const { source, from, to } = marked(input);
      const editor = mount(source);
      select(editor, from, to);
      composes(editor);
      const { main } = editor.view.state.selection;
      expect([editor.getDoc(), main.from, main.to]).toEqual([source, from, to]);
      editor.destroy();
    }
  });

  it("changes nothing for Enter with nothing selected", () => {
    expect(over("<ul>\n<li>a|</li>\n</ul>\n<hr>\n<h2>b</h2>\n<hr>")).toBe("<ul>\n<li>a</li>\n<li>|</li>\n</ul>\n<hr>\n<h2>b</h2>\n<hr>");
    expect(over("<ul>\n<li>a</li>|\n<li>b</li>\n</ul>")).toBe("<ul>\n<li>a</li>\n<li>|</li>\n<li>b</li>\n</ul>");
  });
});
