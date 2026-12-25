// On Android the keyboard rewrites a copy of the note's source that CodeMirror keeps in step.
// So what it types or composes is made just where it says, a link's edge or not, and the caret
// is its own while it does. That its text comes through whole is tested in note-edit.spec.mjs.

import { describe, expect, it } from './kit.ts';

const userAgent = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
// CodeMirror and the editor look at the browser once, as they load
Object.defineProperty(globalThis, "navigator", { value: { userAgent, vendor: "Google Inc.", platform: "Linux armv8l", maxTouchPoints: 5 }, configurable: true });
const { composeThrough, mount, select } = await import('./mount.ts');

const A = '<a href="k.html">';
const NOTE = `<p>by ${A}Quay</a>s and [[Tar]], <strong>[[Sea|old Pier]]</strong>${A}<em>Oak</em></a> on</p>`;

/** Every place in the note's words, a link's inner and outer edges included. */
const PLACES = [...NOTE.matchAll(/(?<=^|>|\[\[|\]\]|\|)[^<>[\]|]+(?=<|\[\[|\]\]|$)/g)].flatMap(({ 0: words, index }) =>
  Array.from({ length: words.length + 1 }, (_, i) => ({ at: index + i, left: words.length - i })));

describe("on a phone, text goes just where the keyboard puts it", () => {
  for (const [how, userEvent] of [["composed", "input.type.compose"], ["typed", "input.type"]] as const) {
    it(`${how} at any place, and over what is there`, () => {
      expect(PLACES.length).toBeGreaterThan(30);
      for (const { at, left } of PLACES) {
        for (const over of [0, 1, 3].filter((n) => n <= left)) {
          for (const caret of [at, at + over]) {
            const editor = mount(NOTE);
            select(editor, caret);
            editor.view.dispatch({ changes: { from: at, to: at + over, insert: "zed" }, selection: { anchor: at + 3 }, userEvent });
            const told = `${NOTE.slice(0, at)}^${NOTE.slice(at)} over ${over}`;
            expect(editor.getDoc(), told).toBe(`${NOTE.slice(0, at)}zed${NOTE.slice(at + over)}`);
            expect(editor.view.state.selection.main.head, told).toBe(at + 3);
          }
        }
      }
    });
  }

  it("over a link's last letter and what follows, from inside the link or from its inner edge", () => {
    for (const letters of [0, 1]) {
      const editor = mount(`<p>by ${A}Quay</a>s now</p>`);
      const end = editor.getDoc().indexOf("</a>");
      editor.view.dispatch({ changes: { from: end - letters, to: end + "</a>s".length, insert: "zed" }, userEvent: "input.type.compose" });
      expect(editor.getDoc()).toBe(`<p>by ${A}${"Quay".slice(0, 4 - letters)}zed</a> now</p>`);
    }
  });

  // Android browsers other than Chrome do tell of it
  it("where the page is told of a composition too", async () => {
    const editor = mount(`<p>by ${A}Quay</a> now</p>`);
    const from = editor.getDoc().indexOf("Quay");
    await composeThrough(editor, ["Quays", "Quayside"], [from, from + "Quay".length]);
    expect(editor.getDoc()).toBe(`<p>by ${A}Quayside</a> now</p>`);
  });

  it("Enter in a [[name]] cuts it at the caret", () => {
    const editor = mount("<p>by [[Quay]] now</p>");
    select(editor, "<p>by [[Qu".length);
    editor.view.dispatch({ changes: { from: 10, to: 10, insert: "\n" }, userEvent: "input.type" });
    expect(editor.getDoc()).toBe("<p>by [[Qu</p>\n<p>ay]] now</p>");
  });
});

describe("on a phone, a caret at a link's inner edge", () => {
  const inside = NOTE.indexOf("</a>");
  const headAfter = (composes: boolean) => {
    const editor = mount(NOTE);
    // what CodeMirror says from the keyboard's first word of a composition to its last
    Object.defineProperty(editor.view, "compositionStarted", { value: composes });
    editor.view.dispatch({ selection: { anchor: inside }, userEvent: "select" });
    return editor.view.state.selection.main.head;
  };
  it("goes just outside it, so that a new word does", () => expect(headAfter(false)).toBe(inside + "</a>".length));
  it("stays while a word is composed", () => expect(headAfter(true)).toBe(inside));
});
