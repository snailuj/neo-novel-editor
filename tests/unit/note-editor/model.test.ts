import { describe, expect, it } from './kit.ts';
import { parseModel } from '../../../src/note-editor/model.ts';
import { SAMPLE } from './fixtures.ts';

const texts = (source: string) => parseModel(source).runs.map((r) => [r.block.tag, source.slice(r.from, r.to)]);

describe("parseModel", () => {
  it("finds one run per text block, with the checkbox outside its item's run", () => {
    expect(texts(SAMPLE)).toEqual([
      ["h1", "Harbour"],
      ["p", 'The <strong>old</strong> quay &amp; <a href="keeper.html#early">the keeper</a>.'],
      ["li", "rope"],
      ["li", "lamp oil"],
    ]);
  });

  it("reads the title and the named properties", () => {
    const model = parseModel(SAMPLE);
    expect(model.title).toBe("Harbour");
    expect(model.meta).toEqual([["tags", "place, harbour"]]);
  });

  it("splits a list item around its nested list, and wrapped text keeps its newline", () => {
    const source = "<body>\n<ul>\n<li>one\nwrapped<ul>\n<li>two</li>\n</ul>after</li>\n</ul>\n</body>";
    expect(texts(source)).toEqual([["li", "one\nwrapped"], ["li", "two"], ["li", "after"]]);
  });

  it("gives an empty block an empty run, and takes direct body text as a run", () => {
    const source = "<body>loose <em>text</em>\n<p></p>\n<pre>\nkept\n</pre></body>";
    expect(texts(source)).toEqual([["body", "loose <em>text</em>"], ["p", ""], ["pre", "kept\n"]]);
  });

  it("copes with implied end tags, without running a block past its parent", () => {
    const source = "<body>\n<p>first\n<p>second\n</body>\n</html>\n";
    expect(texts(source)).toEqual([["p", "first"], ["p", "second"]]);
    // The missing close tag belongs right after the words, so the element ends there.
    expect(parseModel(source).elements.map((e) => source.slice(e.from, e.to))).toEqual(["<p>first", "<p>second"]);
  });

  it("copes with a note that has no body tag, and keeps CRLF offsets", () => {
    const source = "<title>T</title>\r\n<p>a\r\nb</p>\r\n";
    expect(texts(source)).toEqual([["p", "a\r\nb"]]);
  });

  it("treats tables and divs as opaque blocks with no runs inside", () => {
    const source = "<body>\n<p>a</p>\n<table><tr><td>cell</td></tr></table>\n<div><p>in</p></div>\n<hr>\n</body>";
    const model = parseModel(source);
    expect(model.runs.map((r) => source.slice(r.from, r.to))).toEqual(["a"]);
    expect(model.blocks.map((b) => source.slice(b.from, b.to))).toEqual(["<table><tr><td>cell</td></tr></table>", "<div><p>in</p></div>", "<hr>"]);
  });
});
