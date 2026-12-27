import { afterEach, describe, expect, it } from './kit.ts';
import { marked, withCursor } from './marked.ts';
import { copy, mount, paste, select } from './mount.ts';

afterEach(() => {
  document.body.textContent = "";
});

function open(input: string) {
  const { source, from, to } = marked(input);
  const editor = mount(source);
  editor.view.dispatch({ selection: { anchor: from, head: to } });
  return editor;
}

const pasted = (input: string, data: { html?: string; text?: string }): string => {
  const editor = open(input);
  paste(editor, data);
  return withCursor(editor.getDoc(), editor.view.state.selection.main.head);
};

describe("pasting plain text", () => {
  it("escapes it", () => {
    expect(pasted("<p>a|</p>", { text: "<i>&" })).toBe("<p>a&lt;i>&amp;|</p>");
    expect(pasted("<p>a|</p>", { text: "<i>\n\n&" })).toBe("<p>a&lt;i></p>\n<p>&amp;|</p>");
  });

  it("makes blank lines into paragraphs and single ones into breaks", () => {
    expect(pasted("<p>a|z</p>", { text: "one\ntwo\n\nthree" })).toBe("<p>aone<br>two</p>\n<p>three|z</p>");
  });

  it("makes list items inside a list", () => {
    expect(pasted("<ul>\n<li>a|</li>\n</ul>", { text: "x\n\ny" })).toBe("<ul>\n<li>ax</li>\n<li>y|</li>\n</ul>");
  });

  it("stays text inside code", () => {
    expect(pasted("<pre>a|</pre>", { text: "<\n\n>" })).toBe("<pre>a&lt;\n\n>|</pre>");
  });

  it("never links half a character reference", () => {
    const editor = open("<p>a &amp; b</p>");
    editor.view.dispatch({ selection: { anchor: 3, head: 7 } });
    paste(editor, { text: "https://example.org/" });
    expect(editor.getDoc()).toBe('<p><a href="https://example.org/">a &amp;</a> b</p>');
  });

  it("turns a web address pasted over words into a link", () => {
    expect(pasted("<p>see |this| now</p>", { text: "https://example.org/a?b=1&c=2" })).toBe(
      '<p>see <a href="https://example.org/a?b=1&amp;c=2">this</a>| now</p>',
    );
  });
});

describe("pasting rich text", () => {
  it("keeps the structure it understands and drops the rest to text", () => {
    const html =
      '<meta charset="utf-8"><style>p{}</style><h2 style="color:red" onclick="x()">Head</h2>' +
      '<div><span class="a">Some <b>bold</b>, <i>slant</i> &amp; <a href="https://example.org" target="_blank">link</a></span></div>' +
      '<ul>\n  <li>one</li>\n  <li><p>two <del>old</del></p></li>\n</ul><script>bad()</script><img src="https://tracker/x.png">' +
      '<blockquote><p>said</p></blockquote><p><a href="javascript:bad()">no</a></p>';
    expect(pasted("<p>|</p>", { html })).toBe(
      "<h2>Head</h2>\n" +
        '<p>Some <strong>bold</strong>, <em>slant</em> &amp; <a href="https://example.org">link</a></p>\n' +
        "<ul>\n<li>one</li>\n<li>two <s>old</s></li>\n</ul>\n" +
        "<blockquote><p>said</p></blockquote>\n" +
        "<p>no|</p>",
    );
  });

  it("joins a single paragraph into the text around the cursor", () => {
    expect(pasted("<p>a |z</p>", { html: "<p><strong>b</strong> </p>" })).toBe("<p>a <strong>b</strong>|z</p>");
  });

  it("puts no link inside a link", () => {
    const html = '<a href="keeper.html">the <b>keeper</b></a>';
    expect(pasted('<p><a href="k.html">see |now</a></p>', { html })).toBe('<p><a href="k.html">see the <strong>keeper</strong>|now</a></p>');
    expect(pasted('<p><a href="k.html">see</a> |now</p>', { html })).toBe('<p><a href="k.html">see</a> <a href="keeper.html">the <strong>keeper</strong></a>|now</p>');
  });

  it("keeps a link pasted at the edge of another, outside it", () => {
    const html = '<a href="keeper.html">keeper</a>';
    for (const [open, close] of [['<a href="k.html">', "</a>"], ["[[Sea|", "]]"]] as const) {
      const link = `${open}Quay${close}`;
      const [start, end] = [`<p>${open}`.length, `<p>${open}Quay`.length];
      for (const [from, to, gives] of [
        [end, end, `${link}${html}^ now`],
        [start, start, `${html}^${link} now`],
        // from the end of its words over what follows it
        [end, end + `${close} no`.length, `${link}${html}^w`],
      ] as const) {
        const editor = mount(`<p>${link} now</p>`);
        select(editor, from, to);
        paste(editor, { html });
        const { head } = editor.view.state.selection.main;
        expect(`${editor.getDoc().slice(0, head)}^${editor.getDoc().slice(head)}`).toBe(`<p>${gives}</p>`);
      }
    }
  });

  it("never puts a block between list items", () => {
    const editor = open("<ul>\n<li>a</li>\n<li>b</li>\n</ul>");
    editor.view.dispatch({ selection: { anchor: "<ul>\n<li>a</li>".length } });
    paste(editor, { html: "<h2>x</h2><p>y</p>" });
    expect(editor.getDoc()).toBe("<ul>\n<li>ax</li>\n<li>y</li>\n<li>b</li>\n</ul>");
  });

  it("closes the formatting at the cursor around pasted blocks", () => {
    expect(pasted("<ul>\n<li><strong>a|z</strong></li>\n</ul>", { html: "<ul><li>x<ul><li>y</li></ul></li><li>w</li></ul>" })).toBe(
      "<ul>\n<li><strong>a</strong>x<ul>\n<li>y</li>\n</ul></li>\n<li>w|<strong>z</strong></li>\n</ul>",
    );
  });

  it("closes formatting round blocks pasted into loose text", () => {
    expect(pasted("<body><em>a|z</em></body>", { html: "<h2>x</h2>" })).toBe("<body><em>a</em><h2>x|</h2><em>z</em></body>");
  });

  it("goes into a caption as lines", () => {
    expect(pasted("<figure><figcaption>a|</figcaption></figure>", { html: "<h2>x</h2><ul><li>y<ul><li>z</li></ul></li></ul>" })).toBe(
      "<figure><figcaption>ax<br>y<br>z|</figcaption></figure>",
    );
  });

  it("goes into code as text", () => {
    expect(pasted("<pre>a|</pre>", { html: "<p><b>x</b> &lt;y</p><p>z</p>" })).toBe("<pre>ax &lt;y\nz|</pre>");
  });

  it("splits the block around pasted blocks", () => {
    expect(pasted("<p><em>a|z</em></p>", { html: "<h3>mid</h3>" })).toBe("<p><em>a</em></p>\n<h3>mid</h3>\n<p><em>|z</em></p>");
    expect(pasted("<p>ab|</p>", { html: "<ol><li>n</li></ol>" })).toBe("<p>ab</p>\n<ol>\n<li>n|</li>\n</ol>");
  });
});

/**
 * Whatever is pasted goes where a line of its own would, as a typed letter does there: a
 * selection's place in the note is not lost to the text above it, and the lists beside it stay two.
 */
describe("pasting over whole blocks", () => {
  const BLOCKS: [string, string, string, string][] = [
    ["a heading", "<h2>New</h2>", "<h2>New|</h2>", "<li>New|</li>"],
    ["a heading and a paragraph", "<h2>New</h2><p>more</p>", "<h2>New</h2>\n<p>more|</p>", "<li>New</li>\n<li>more|</li>"],
    ["a paragraph", "<p>New</p>", "<p>New|</p>", "<li>New|</li>"],
    ["a list", "<ol><li>New</li></ol>", "<ol>\n<li>New|</li>\n</ol>", "<li>New|</li>"],
  ];
  const LISTS = ["<ul>\n<li>a</li>\n</ul>\n", "\n<ul>\n<li>c</li>\n</ul>"] as const;
  // what is before the selection, what is selected, and what is after it
  const PLACES: [string, string, string][] = [
    [LISTS[0], "|<p>b</p>|", LISTS[1]],
    [LISTS[0], "|<h1>b</h1>\n<hr>|", LISTS[1]],
    [LISTS[0], "<ul>\n|<li>b</li>|\n</ul>", LISTS[1]],
    ["<p>a</p>\n", "|<hr>|", "\n<p>c</p>"],
    ["<p>a</p>\n", "|<ul>\n<li>b</li>\n</ul>|", "\n<p>c</p>"],
    ["<hr>\n", "|<h2>b</h2>|", "\n<hr>"],
  ];
  for (const [name, html, gives, item] of BLOCKS) {
    it(`puts ${name} where they stood`, () => {
      for (const [before, over, after] of PLACES) expect(pasted(before + over + after, { html }), over).toBe(before + gives + after);
      expect(pasted("<ul>\n<li>a</li>\n|<li>b</li>|\n<li>c</li>\n</ul>", { html })).toBe(`<ul>\n<li>a</li>\n${item}\n<li>c</li>\n</ul>`);
    });
  }

  it("puts lines of text there too", () => {
    for (const [before, over, after] of PLACES) expect(pasted(before + over + after, { text: "x\n\ny" }), over).toBe(`${before}<p>x</p>\n<p>y|</p>${after}`);
  });

  it("keeps lists apart where the selection runs from one's text into the next", () => {
    const between = ["<ul>\n<li>a|</li>\n</ul>\n<ul>\n<li>b|</li>\n</ul>", LISTS[1]] as const;
    expect(pasted(between.join(""), { html: "<h2>New</h2>" })).toBe("<ul>\n<li>aNew|</li>\n</ul>" + LISTS[1]);
  });
});

describe("copying", () => {
  it("gives whole tags as HTML and the words as text", () => {
    const editor = open("<p>a <strong>b|old</strong> w|ord</p>");
    expect(copy(editor)).toEqual({ "text/html": "<strong>old</strong> w", "text/plain": "old w" });
  });

  it("keeps block types across blocks", () => {
    const editor = open("<h1>|T &amp; C</h1>\n<ul>\n<li>one</li>\n<li>tw|o</li>\n</ul>");
    expect(copy(editor)).toEqual({ "text/html": "<h1>T &amp; C</h1><ul><li>one</li><li>tw</li></ul>", "text/plain": "T & C\none\ntw" });
  });

  it("cuts through the same safe delete", () => {
    const editor = open("<p>a<strong>b|c</strong>d|e</p>");
    copy(editor, "cut");
    expect(editor.getDoc()).toBe("<p>a<strong>b</strong>e</p>");
  });
});

// Rule: a table selected with the text around it is copied with it, and put back in a note it is a table.
describe("copying a table", () => {
  const TABLE = '<table>\n<thead>\n<tr><th>Stone</th><th>From</th></tr>\n</thead>\n<tr><td><strong>flint</strong> &amp; chalk</td><td rowspan="2">inland</td></tr>\n<tr><td><a href="keeper.html">keeper\'s</a></td></tr>\n</table>';
  const TEXT = "Stone\tFrom\nflint & chalk\tinland\nkeeper's";

  it("takes it where it stands among the text, as HTML and as rows of text", () => {
    const editor = open(`<h2>On|e</h2>\n${TABLE}\n<ul>\n<li>two</li>\n</ul>\n<p>thr|ee</p>`);
    expect(copy(editor)).toEqual({
      "text/html": `<h2>e</h2>\n${TABLE}\n<ul><li>two</li></ul><p>thr</p>`,
      "text/plain": `e\n${TEXT}\ntwo\nthr`,
    });
  });

  for (const [where, body, want] of [
    ["first", `${TABLE}\n<p>after</p>`, `${TABLE}\n<p>after|</p>`],
    ["last", `<p>before</p>\n${TABLE}`, `<p>before</p>\n${TABLE}\n<p>|</p>`],
    ["alone", TABLE, `${TABLE}\n<p>|</p>`],
    ["in the midst", `<p>before</p>\n${TABLE}\n<p>after</p>`, `<p>before</p>\n${TABLE}\n<p>after|</p>`],
  ] as const) {
    it(`gives it back when all of a note is cut and pasted, with it ${where}`, () => {
      const editor = open(`|${body}|`);
      const got = copy(editor, "cut");
      expect(editor.getDoc()).toBe("<p></p>");
      paste(editor, { html: got["text/html"]!, text: got["text/plain"]! });
      expect(withCursor(editor.getDoc(), editor.view.state.selection.main.head)).toBe(want);
    });
  }

  it("puts it between the halves of a paragraph, and in a list item whole", () => {
    const small = "<table>\n<tr><td>a</td></tr>\n</table>";
    expect(pasted("<p>on|e</p>", { html: small })).toBe(`<p>on</p>\n${small}\n<p>|e</p>`);
    expect(pasted("<ul>\n<li>one|</li>\n</ul>", { html: small })).toContain(`<li>one${small}`);
  });

  it("brings no script, address or style with it, and each cell's own lines", () => {
    expect(pasted("<p>y</p>\n<p>|</p>\n<p>z</p>", { html: '<table onclick="x()"><colgroup><col></colgroup><tbody><tr><td style="color:red" onclick="x()"><p>a</p><p><a href="javascript:x()">b</a></p><script>x()</script></td></tr></tbody></table>' }))
      .toBe("<p>y</p>\n<table>\n<tr><td>a<br>b</td></tr>\n</table>\n<p>|z</p>");
  });
});

// Rule: whatever a note shows whole goes with the text it is selected among, so a cut loses none of it.
describe("copying what is shown whole", () => {
  for (const [what, html, words] of [
    ["a rule", "<hr>", ""],
    ["a div", '<div class="note">set <em>apart</em></div>', "set apart"],
    ["details", "<details><summary>More</summary><p>held back</p></details>", "More held back"],
  ] as const) {
    it(`takes ${what} where it stands, as HTML and as its words`, () => {
      const editor = open(`<p>a|b</p>\n${html}\n<p>c|d</p>`);
      const got = copy(editor, "cut");
      expect(got["text/html"]).toBe(`<p>b</p>\n${html}\n<p>c</p>`);
      expect(got["text/plain"]!.split(/\s+/)).toEqual(["b", ...words.split(" ").filter(Boolean), "c"]);
    });
  }
});
