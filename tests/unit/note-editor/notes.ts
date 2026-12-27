// Starting notes for the random test, each shaped to reach something different.

import { SAMPLE } from './fixtures.ts';

const wrap = (body: string, title = "N"): string =>
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${title}</title>\n</head>\n<body>\n${body}\n</body>\n</html>\n`;

export const NOTES: [string, string][] = [
  ["sample", SAMPLE],
  [
    "lists",
    wrap(
      `<h2 id="a">Gear</h2>\n<ul>\n<li>one<ul>\n<li>inner <em>deep</em></li>\n<li>second</li>\n</ul></li>\n<li>two</li>\n</ul>\n<ol start="3">\n<li><input type="checkbox"> todo</li>\n<li><input type="checkbox" checked> done</li>\n</ol>\n<p>after the lists</p>`,
    ),
  ],
  [
    "inline",
    wrap(
      `<p><strong>bold <em>both</em></strong> and <code>x &lt; y</code> then <s>gone</s> <a href="keeper.html">a <strong>link</strong></a><br>next &amp;nbsp;line</p>\n<p>hard\nwrapped\nparagraph with <span class="s">a span</span> <img src="harbour.png" alt="quay"> image 🚢 end</p>`,
    ),
  ],
  [
    "blocks",
    wrap(
      `<blockquote>\n<p>quoted one</p>\n<p>quoted two</p>\n</blockquote>\n<hr>\n<table>\n<tr><td>cell</td></tr>\n</table>\n<pre>\nif a &lt; b:\n    go()</pre>\n<!-- kept -->\n<figure><img src="x.png" alt="x"><figcaption>caption</figcaption></figure>\n<div class="note"><p>inside div</p></div>\n<blockquote>bare quote</blockquote>`,
    ),
  ],
  [
    "typed",
    wrap(
      `<p>see [[Keeper]] and [[Nobody|the <em>old</em> man]], [x[Mid]] ![[Embed]] then more</p>\n<ul>\n<li>[[Salt &amp; Road]][[Keeper]]</li>\n<li><strong>by [[Keeper|him]]</strong></li>\n</ul>\n<p>[[Keeper]]</p>\n<p>[[Nobody]]</p>`,
    ),
  ],
  ["terse", `<body><h1>T</h1><p></p><p>a</p><ul><li></li><li>b</li></ul><p><em>c</em></p></body>`],
  ["windows", wrap(`<h3>Lines</h3>\n<p>first\nsecond</p>\n<p>third</p>`).replaceAll("\n", "\r\n")],
  ["bare", `<body>\nloose words <strong>here</strong>\n<p>then a paragraph</p>\nand more\n</body>\n`],
];

/** A long note of ordinary blocks, at least `kb` kilobytes. */
export function bigNote(kb: number): string {
  let body = "";
  for (let i = 0; body.length < kb * 1024; i++) {
    body += `<h2>Section ${i}</h2>\n<p>The <strong>old</strong> quay &amp; <a href="keeper.html">the keeper</a> kept rope, lamp oil and a ledger of every boat that came in after dark.</p>\n<ul>\n<li>rope</li>\n<li><input type="checkbox"> <em>lamp</em> oil</li>\n</ul>\n`;
  }
  return wrap(body.trimEnd(), "Big");
}
