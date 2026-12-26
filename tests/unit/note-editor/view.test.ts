import { afterEach, describe, expect, it, mock, until } from './kit.ts';
import { currentCompletions, startCompletion, acceptCompletion } from '@codemirror/autocomplete';
import { BlockType, type BlockInfo } from '@codemirror/view';
import { host, mount, press, select, type } from './mount.ts';

afterEach(() => {
  document.body.textContent = "";
});

const at = (doc: string, needle: string): number => doc.indexOf(needle) + needle.length;
const cursor = (editor: ReturnType<typeof mount>) => {
  const { head } = editor.view.state.selection.main;
  const doc = editor.getDoc();
  return `${doc.slice(0, head)}|${doc.slice(head)}`;
};

describe("arrow keys", () => {
  const NOTE = "<p>a<strong>bc</strong>d</p>\n<p>&amp;e</p>";

  it("move one visible thing a press and rest just after it", () => {
    const editor = mount(NOTE);
    const seen: string[] = [];
    for (let i = 0; i < 7; i++) {
      press(editor, "ArrowRight");
      seen.push(cursor(editor).replace(/\n<p>(?=[^|]*$)/, "\n<p>"));
    }
    expect(seen).toEqual([
      "<p>a|<strong>bc</strong>d</p>\n<p>&amp;e</p>",
      "<p>a<strong>b|c</strong>d</p>\n<p>&amp;e</p>",
      "<p>a<strong>bc|</strong>d</p>\n<p>&amp;e</p>",
      "<p>a<strong>bc</strong>d|</p>\n<p>&amp;e</p>",
      "<p>a<strong>bc</strong>d</p>\n<p>|&amp;e</p>",
      "<p>a<strong>bc</strong>d</p>\n<p>&amp;|e</p>",
      "<p>a<strong>bc</strong>d</p>\n<p>&amp;e|</p>",
    ]);
    for (let i = 0; i < 3; i++) press(editor, "ArrowLeft");
    expect(cursor(editor)).toBe("<p>a<strong>bc</strong>d|</p>\n<p>&amp;e</p>");
    press(editor, "ArrowLeft");
    expect(cursor(editor)).toBe("<p>a<strong>bc|</strong>d</p>\n<p>&amp;e</p>");
  });

  it("delete a whole word with the modifier", () => {
    const editor = mount("<p>one <em>two</em> three</p>");
    select(editor, "<p>one <em>two</em> three".length);
    press(editor, "Backspace", { ctrlKey: true });
    expect(editor.getDoc()).toBe("<p>one <em>two</em> </p>");
    press(editor, "Backspace", { ctrlKey: true });
    expect(editor.getDoc()).toBe("<p>one </p>");
  });
});

describe("a format or a link is drawn over all of its words", () => {
  const wraps = [
    ['<a href="keeper.html">', "</a>", ".hne-link"],
    ["[[", "]]", ".hne-link"],
    ["[[Keeper|", "]]", ".hne-link"],
    ["<strong>", "</strong>", ".hne-strong"],
    ["<em>", "</em>", ".hne-em"],
  ] as const;
  for (const [open, close, drawn] of wraps) {
    it(`by ${open}${close}, with a character reference first, last or alone`, () => {
      for (const [source, text] of [["&eacute;t&eacute;", "\u00e9t\u00e9"], ["Caf&eacute;", "Caf\u00e9"], ["&#x1F6A2;", "\u{1F6A2}"], ["Salt", "Salt"]]) {
        const editor = mount(`<p>&amp;${open}${source}${close}&amp;</p>`);
        const marks = [...editor.view.contentDOM.querySelectorAll(drawn)];
        expect(marks.map((m) => m.textContent)).toEqual([text]);
        expect(editor.view.contentDOM.querySelector(".cm-line")!.textContent).toBe(`&${text}&`);
      }
    });
  }
});

describe("task lists", () => {
  const NOTE = '<ul>\n<li><input type="checkbox" checked> a</li>\n<li><input type="checkbox" /> b</li>\n</ul>';

  it("edit only the checked attribute when clicked", () => {
    const editor = mount(NOTE);
    const boxes = () => [...editor.view.dom.querySelectorAll<HTMLInputElement>("input.hne-task")];
    expect(boxes().map((b) => b.checked)).toEqual([true, false]);
    boxes()[0]!.click();
    expect(editor.getDoc()).toBe(NOTE.replace(" checked", ""));
    boxes()[1]!.click();
    expect(editor.getDoc()).toBe(NOTE.replace(" checked", "").replace('" />', '"  checked/>'));
  });

  it("stay as they are in a read-only note", () => {
    const editor = mount(NOTE, { readOnly: true });
    editor.view.dom.querySelector<HTMLInputElement>("input.hne-task")!.click();
    expect(editor.getDoc()).toBe(NOTE);
  });
});

describe("inert blocks", () => {
  const HOSTILE =
    "<p>x<img src='https://tracker.example/a.png'><img src='harbour.png' onerror='window.pwned=1'><svg onload='window.pwned=2'><image href='https://tracker.example/b.png'/></svg></p>\n" +
    "<script>window.pwned = 3</script>\n" +
    "<style>@import 'https://tracker.example/c.css';</style>\n" +
    "<iframe src='https://tracker.example/d'></iframe>\n" +
    "<div style='background:url(https://tracker.example/e.png)' onclick='window.pwned=4'><a href='javascript:window.pwned=5'>go</a><video src='https://tracker.example/f.mp4'></video>" +
    "<img srcset='https://tracker.example/g.png' src='harbour.png'><table background='https://tracker.example/h.png'><tbody><tr><td>cell</td></tr></tbody></table>" +
    "<svg><rect fill='url(https://tracker.example/i.svg#a)' width='4'/><use href='https://tracker.example/j.svg#x'/><foreignObject><img src='https://tracker.example/k.png'></foreignObject></svg>" +
    "<object data='https://tracker.example/l'></object><link rel='stylesheet' href='https://tracker.example/m.css'><meta http-equiv='refresh' content='0;url=https://tracker.example/n'></div>";

  it("draw what is safe and nothing that runs or fetches", () => {
    const editor = mount(HOSTILE);
    const dom = editor.view.dom;
    expect(dom.textContent).toContain("cell");
    // The address of a missing image shows as words; no element may point at it.
    const fetched = [...dom.querySelectorAll("*")].flatMap((e) => [...e.attributes].filter((a) => a.value.includes("tracker.example")));
    expect(fetched).toEqual([]);
    expect(dom.querySelectorAll("script, style, iframe, object, link, meta, video, foreignObject, use, image")).toHaveLength(0);
    const handlers = [...dom.querySelectorAll("*")].flatMap((e) => [...e.attributes].filter((a) => a.name.startsWith("on") || /javascript:/i.test(a.value)));
    expect(handlers).toEqual([]);
    expect([...dom.querySelectorAll("img.hne-img")].map((i) => i.getAttribute("src"))).toEqual(["blob:harbour", "blob:harbour"]);
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
    expect(editor.getDoc()).toBe(HOSTILE);
  });

  it("show their source on request, editable until the cursor leaves", () => {
    const note = "<p>a</p>\n<div><p>in</p></div>\n<p>b</p>";
    const editor = mount(note);
    editor.view.dom.querySelector<HTMLButtonElement>(".hne-block-edit")!.click();
    expect(editor.view.dom.querySelector(".hne-source-block")?.textContent).toBe("<div><p>in</p></div>");
    select(editor, at(note, "<p>in"));
    type(editor, "<b>");
    expect(editor.getDoc()).toBe(note.replace("in", "in<b>"));
    select(editor, 3);
    expect(editor.view.dom.querySelector(".hne-source-block")).toBeNull();
    expect(editor.view.dom.querySelector(".hne-block")).not.toBeNull();
  });
});

describe("links", () => {
  it("are marked when the note they name is missing", () => {
    const editor = mount('<p><a href="keeper.html">k</a> <a href="gone.html">g</a> <a href="https://example.org">e</a></p>');
    const links = [...editor.view.dom.querySelectorAll(".hne-link")];
    expect(links.map((l) => l.classList.contains("hne-link-missing"))).toEqual([false, true, false]);
  });

  describe("pressing one", () => {
    const setUp = () => {
      const openLink = mock.fn((_href: string, _newTab: boolean) => {});
      const editor = mount('<p><a href="keeper.html">k</a> and more</p>', { host: { ...host, linkExists: () => true, openLink, suggestNotes: () => [] } });
      return { openLink, editor, link: editor.view.dom.querySelector("[data-href]")! };
    };
    const click = (target: Element, init: MouseEventInit = {}) => target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));

    it("plainly opens it, as it does in reading", () => {
      const { openLink, link } = setUp();
      click(link);
      expect(openLink.mock.calls.map((c) => c.arguments)).toEqual([["keeper.html", false]]);
    });

    it("with Ctrl, Cmd or the middle button opens it in a new tab", () => {
      const { openLink, link } = setUp();
      click(link, { ctrlKey: true });
      click(link, { metaKey: true });
      link.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
      expect(openLink.mock.calls.map((c) => c.arguments)).toEqual([["keeper.html", true], ["keeper.html", true], ["keeper.html", true]]);
    });

    it("at the end of a drag selects its words and opens nothing", () => {
      const { openLink, link, editor } = setUp();
      select(editor, at(editor.getDoc(), "html\">"), at(editor.getDoc(), ">k"));
      click(link);
      expect(openLink.mock.callCount()).toBe(0);
    });

    it("by Ctrl+Enter works from inside it, and only there", () => {
      const { openLink, editor } = setUp();
      const before = editor.getDoc();
      select(editor, at(before, ">k"));
      press(editor, "Enter", { ctrlKey: true });
      expect(openLink.mock.calls.map((c) => c.arguments)).toEqual([["keeper.html", false]]);
      expect(editor.getDoc()).toBe(before);
      select(editor, at(before, "and mo"));
      press(editor, "Enter", { ctrlKey: true });
      expect(openLink.mock.callCount()).toBe(1);
    });
  });

  it("are suggested for the words the writer sees, not the file's escapes", async () => {
    const suggestNotes = mock.fn((_query: string) => []);
    const editor = mount("<p></p>", { host: { ...host, suggestNotes } });
    type(editor, "[[Sand & Gravel");
    startCompletion(editor.view);
    await until(() => expect(suggestNotes.mock.calls.at(-1)?.arguments).toEqual(["Sand & Gravel"]));
  });

  const picked = async (editor: ReturnType<typeof mount>) => {
    await until(() => expect(currentCompletions(editor.view.state)).toHaveLength(1));
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    expect(acceptCompletion(editor.view)).toBe(true);
    return editor.getDoc();
  };

  it('are written by choosing a note after "[["', async () => {
    const editor = mount("<p>see </p>");
    select(editor, 7);
    type(editor, "[[Kee");
    startCompletion(editor.view);
    expect(await picked(editor)).toBe('<p>see <a href="keeper.html">Keeper</a></p>');
  });

  it("wrap the selection through the link command", async () => {
    const editor = mount("<p>the keeper</p>");
    select(editor, 7, 13);
    editor.view.focus();
    editor.run("link");
    await until(() => expect(currentCompletions(editor.view.state)).toHaveLength(1));
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    acceptCompletion(editor.view);
    expect(editor.getDoc()).toBe('<p>the <a href="keeper.html">keeper</a></p>');
  });
});

describe("the page's handle on the editor", () => {
  it("reports changes and starts a fresh history for another note", () => {
    const changes: string[] = [];
    let moves = 0;
    const editor = mount("<p>a</p>", { onChange: (d) => changes.push(d), onSelectionChange: () => moves++ });
    select(editor, 4);
    type(editor, "b");
    expect(changes).toEqual(["<p>ab</p>"]);
    expect(moves).toBeGreaterThanOrEqual(2);
    editor.setDoc("<p>other</p>");
    expect(editor.run("undo")).toBe(false);
    expect(editor.getDoc()).toBe("<p>other</p>");
  });
});

describe("where the cursor can rest", () => {
  const NOTE = "<!doctype html>\n<head><title>t</title></head>\n<body>\n<p>ab</p>\n<p>cd</p>\n</body>\n";

  const resting = (note: string, anchor: number, head = anchor) => {
    const editor = mount(note);
    select(editor, anchor, head);
    const range = editor.view.state.selection.main;
    return [range.anchor, range.head];
  };

  it("keeps an empty cursor between the note's first and last text", () => {
    const first = at(NOTE, "<p>");
    const last = at(NOTE, "cd");
    expect(resting(NOTE, 0)).toEqual([first, first]);
    expect(resting(NOTE, NOTE.length)).toEqual([last, last]);
    expect(resting(NOTE, first + 1)).toEqual([first + 1, first + 1]);
  });

  it("counts a rule or a table as somewhere to rest beside", () => {
    const note = "<body>\n<hr>\n<p>a</p>\n<table></table>\n</body>";
    expect(resting(note, 0)).toEqual([note.indexOf("<hr>"), note.indexOf("<hr>")]);
    expect(resting(note, note.length)).toEqual([at(note, "</table>"), at(note, "</table>")]);
  });

  it("leaves a selection alone, and rests inside an empty body", () => {
    expect(resting(NOTE, 0, NOTE.length)).toEqual([0, NOTE.length]);
    expect(resting("<body></body>", 2)).toEqual([6, 6]);
  });

  it("keeps a format switched on while Shift is held for a capital", () => {
    const editor = mount("<p>ab</p>");
    // Run from a toolbar, so no key has given the cursor a side before Shift.
    select(editor, 5);
    editor.run("bold");
    press(editor, "Shift", { shiftKey: true });
    type(editor, "X");
    expect(editor.getDoc()).toBe("<p>ab<strong>X</strong></p>");
  });

  const sideAfterKey = (anchor: number, mode: "live" | "source" = "live") => {
    const editor = mount(NOTE, { mode });
    select(editor, anchor);
    expect(editor.view.state.selection.main.assoc).toBe(0);
    press(editor, "n", { ctrlKey: true });
    return editor.view.state.selection.main.assoc;
  };

  // With no side, CodeMirror measures a paragraph's end from the gap below it,
  // and Home, End and the up and down arrows act on the next line.
  it("ties a cursor at a paragraph's end to that paragraph before a key acts", () => {
    expect(sideAfterKey(at(NOTE, "ab"))).toBe(-1);
    expect(sideAfterKey(at(NOTE, "a"))).toBe(0);
    expect(sideAfterKey(at(NOTE, "<p>"))).toBe(0);
    expect(sideAfterKey(at(NOTE, "ab"), "source")).toBe(0);
  });
});

describe("revealed source", () => {
  const NOTE = "<p>a</p>\n<div><p>in</p></div>";
  const from = NOTE.indexOf("<div>");
  const reveal = () => {
    const editor = mount(NOTE);
    editor.view.dom.querySelector<HTMLButtonElement>(".hne-block-edit")!.click();
    return editor;
  };

  it("keeps the plain source keys right up to both ends", () => {
    const editor = reveal();
    select(editor, NOTE.length);
    press(editor, "ArrowLeft");
    expect(editor.view.state.selection.main.head).toBe(NOTE.length - 1);
    select(editor, from);
    press(editor, "ArrowRight");
    expect(editor.view.state.selection.main.head).toBe(from + 1);
    expect(editor.view.dom.querySelector(".hne-source-block")).not.toBeNull();
  });

  it("is left alone by formatting commands at its ends", () => {
    const editor = reveal();
    for (const pos of [from, NOTE.length]) {
      select(editor, pos);
      expect(editor.run("heading1")).toBe(false);
    }
    expect(editor.getDoc()).toBe(NOTE);
  });
});

describe("empty paragraphs", () => {
  const linesOf = (editor: ReturnType<typeof mount>) => (editor.view.lineBlockAt(0).type as readonly BlockInfo[]).filter((l) => l.type === BlockType.Text);

  // CodeMirror throws when it measures a line of no length between two block widgets.
  it("have a line with something on it, and keep the cursor where typing belongs", () => {
    const note = "<p>a</p>\n<p></p>\n<p>b</p>";
    const editor = mount(note);
    expect(linesOf(editor).map((l) => l.length)).toEqual([1, 1, 1]);
    const inside = at(note, "<p></p>") - 4;
    select(editor, inside);
    expect(editor.view.state.selection.main.head).toBe(inside);
    type(editor, "x");
    expect(editor.getDoc()).toBe(note.replace("<p></p>", "<p>x</p>"));
    press(editor, "Backspace");
    expect(editor.getDoc()).toBe(note);
    expect(linesOf(editor).map((l) => l.length)).toEqual([1, 1, 1]);
  });
});

describe("names for assistive technology", () => {
  it("the text box takes the caller's name, or says it is a note", () => {
    const named = (label?: string) => mount("<p>x</p>", label === undefined ? {} : { label }).view.contentDOM.getAttribute("aria-label");
    expect(named()).toBe("Note");
    expect(named("Text of Harbour")).toBe("Text of Harbour");
  });

  it("a checkbox is named by the words beside it", async () => {
    const editor = mount('<ul>\n<li><input type="checkbox"> lamp oil</li>\n</ul>');
    await Promise.resolve();
    expect(editor.view.dom.querySelector(".hne-task")!.getAttribute("aria-label")).toBe("lamp oil");
  });
});
