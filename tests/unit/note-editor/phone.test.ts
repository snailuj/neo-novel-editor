// On Android the keyboard rewrites a copy of the note's source that CodeMirror keeps in step.
// So what it types or composes is made just where it says, a link's edge or not, and the caret
// is its own while it does. That its text comes through whole is tested in note-edit.spec.mjs.

import { describe, expect, it, until } from './kit.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';

const userAgent = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
// CodeMirror and the editor look at the browser once, as they load
Object.defineProperty(globalThis, "navigator", { value: { userAgent, vendor: "Google Inc.", platform: "Linux armv8l", maxTouchPoints: 5 }, configurable: true });
const { runScopeHandlers } = await import('@codemirror/view');
const { acceptCompletion, currentCompletions, startCompletion } = await import('@codemirror/autocomplete');
const { composeThrough, host, inCell, mount, pressOn, select, tableCell, type } = await import('./mount.ts');

const A = '<a href="k.html">';
const NOTE = `<p>by ${A}Quay</a>s and [[Tar]], <strong>[[Sea|old Pier]]</strong>${A}<em>Oak</em></a> on</p>`;

/** Every place in the note's words, a link's inner and outer edges included. */
const PLACES = [...NOTE.matchAll(/(?<=^|>|\[\[|\]\]|\|)[^<>[\]|]+(?=<|\[\[|\]\]|$)/g)].flatMap(({ 0: words, index }) =>
  Array.from({ length: words.length + 1 }, (_, i) => ({ at: index + i, left: words.length - i })));

/** What CodeMirror says from the first text of a composition to its last. */
const composing = (editor: Pick<HtmlEditor, "view">, value: boolean) => Object.defineProperty(editor.view, "compositionStarted", { value });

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

  // the keyboard is told of the cell's own words, so that is where its text is addressed
  it("in a table's cell, and the rest of the note keeps every byte", () => {
    const words = `by ${A}Quay</a>s and [[Sea|old Pier]] on`;
    const [before, after] = ["<p>Above.</p>\n<table>\n<tr><td>", "</td><td>x</td></tr>\n</table>\n<p>Below.</p>"];
    for (const userEvent of ["input.type.compose", "input.type"]) {
      for (const edge of ["Quay", "</a>", "s and", "old", "]]", " on"]) {
        const editor = mount(before + words + after);
        pressOn(tableCell(editor, 0, 0));
        const cell = inCell(editor);
        const at = words.indexOf(edge);
        composing(cell, true);
        select(cell, at);
        expect(cell.view.state.selection.main.head).toBe(at);
        for (const [i, letter] of [..."zed"].entries()) {
          cell.view.dispatch({ changes: { from: at + i, insert: letter }, selection: { anchor: at + i + 1 }, userEvent });
          expect(cell.view.state.selection.main.head).toBe(at + i + 1);
          expect(editor.view.state.selection.main.head).toBe(before.length + at + i + 1);
        }
        expect(editor.getDoc()).toBe(`${before}${words.slice(0, at)}zed${words.slice(at)}${after}`);
        expect(inCell(editor).view).toBe(cell.view);
      }
    }
  });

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

  it("at any place in a [[name]]'s brackets, as in any other text", () => {
    const [before, name, after] = ["<p>by ", "[[Sea|Quay]]", " now</p>"];
    for (let at = 1; at < name.length; at++) {
      const editor = mount(before + name + after);
      editor.view.dispatch({ changes: { from: before.length + at, insert: "zed" }, userEvent: "input.type.compose" });
      expect(editor.getDoc()).toBe(before + name.slice(0, at) + "zed" + name.slice(at) + after);
    }
  });

  // The keyboard's own choice, or what CodeMirror leaves out of a selection as unchanged. Its word then
  // begins where it says only when every letter it took out is gone.
  it("over anything but the selection, with any of a [[name]]'s brackets, as in any other text", () => {
    const line = "<p>by [[Sea|Quay]] now</p>";
    for (let from = 3; from < line.length - 4; from++) {
      for (let to = from + 1; to <= line.length - 4; to++) {
        for (const insert of ["zed", ""]) {
          if (!insert && to - from > 15) continue; // nothing is left to stand in
          const editor = mount(line);
          select(editor, 3);
          editor.view.dispatch({ changes: { from, to, insert }, userEvent: "input.type.compose" });
          expect(editor.getDoc(), `${line.slice(from, to)} by ${insert}`).toBe(line.slice(0, from) + insert + line.slice(to));
        }
      }
    }
  });

  it("over a selection from outside a [[name]] on into it, which stays a name", () => {
    for (const [from, to, put] of [["by ", "by [[Sea|Qu", "zed[[Sea|ay]]"], ["by [[Sea|Qu", "by [[Sea|Quay]]", "[[Sea|Quzed]]"]] as const) {
      const editor = mount("<p>by [[Sea|Quay]] now</p>");
      const at = "<p>".length;
      select(editor, at + from.length, at + to.length);
      editor.view.dispatch({ changes: { from: at + from.length, to: at + to.length, insert: "zed" }, userEvent: "input.type.compose" });
      expect(editor.getDoc()).toBe(`<p>by ${put} now</p>`);
    }
  });

  it("a [[name]]'s last letter taken out by a Backspace leaves the brackets for the next", () => {
    for (const [before, after] of [["by [[", "]] now"], ["by [[Sea|", "]] now"], ["by <strong>[[", "]]</strong> now"]] as const) {
      const editor = mount(`<p>${before}Q${after}</p>`);
      composing(editor, true);
      select(editor, `<p>${before}Q`.length);
      runScopeHandlers(editor.view, new KeyboardEvent("keydown", { key: "Backspace", keyCode: 8 }), "editor");
      expect(editor.getDoc()).toBe(`<p>${before}${after}</p>`);
      const { head } = editor.view.state.selection.main;
      editor.view.dispatch({ changes: { from: head, insert: "Tar" }, userEvent: "input.type.compose" });
      expect(editor.getDoc()).toBe(`<p>${before}Tar${after}</p>`);
    }
  });

  it("a Backspace just after a [[name]] takes its last letter, and just before its first the letter before the brackets", () => {
    for (const [at, left] of [["by [[Sea|Quay]]", "by [[Sea|Qua]] now"], ["by [[Sea|", "by[[Sea|Quay]] now"]] as const) {
      const editor = mount("<p>by [[Sea|Quay]] now</p>");
      composing(editor, true);
      select(editor, "<p>".length + at.length);
      runScopeHandlers(editor.view, new KeyboardEvent("keydown", { key: "Backspace", keyCode: 8 }), "editor");
      expect(editor.getDoc()).toBe(`<p>${left}</p>`);
    }
  });

  it("Enter in a [[name]] cuts it at the caret, as a key and as text", () => {
    for (const enter of [
      (editor: HtmlEditor) => editor.view.dispatch({ changes: { from: 10, to: 11, insert: "\n" }, userEvent: "input.type" }),
      (editor: HtmlEditor) => { select(editor, 10, 11); runScopeHandlers(editor.view, new KeyboardEvent("keydown", { key: "Enter", keyCode: 13 }), "editor"); },
    ]) {
      const editor = mount("<p>by [[Quay]] now</p>");
      enter(editor);
      expect(editor.getDoc()).toBe("<p>by [[Qu</p>\n<p>y]] now</p>");
    }
  });
});

describe("on a phone, a caret at a link's inner edge", () => {
  const inside = NOTE.indexOf("</a>");
  const headAfter = (composes: boolean) => {
    const editor = mount(NOTE);
    composing(editor, composes);
    editor.view.dispatch({ selection: { anchor: inside }, userEvent: "select" });
    return editor.view.state.selection.main.head;
  };
  it("goes just outside it, so that a new word does", () => expect(headAfter(false)).toBe(inside + "</a>".length));
  it("stays while a word is composed", () => expect(headAfter(true)).toBe(inside));
});

// the drafts of draft.ts are for real keys so far
describe("on a phone, a link", () => {
  const picked = async (editor: HtmlEditor) => {
    await until(() => expect(currentCompletions(editor.view.state)).toHaveLength(1));
    // the list takes no choice so soon after it shows
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    expect(acceptCompletion(editor.view)).toBe(true);
    return editor.getDoc();
  };

  it("does not begin with [, which is an ordinary character", () => {
    const editor = mount("<p>see  now</p>");
    select(editor, "<p>see ".length);
    type(editor, "[a ]b|[");
    expect(editor.getDoc()).toBe("<p>see [a ]b|[ now</p>");
    expect(editor.view.dom.querySelector(".hne-draft, .hne-chooser")).toBe(null);
  });

  it('is written by choosing a note after "[["', async () => {
    const editor = mount("<p>see </p>");
    select(editor, 7);
    type(editor, "[[Kee");
    startCompletion(editor.view);
    expect(await picked(editor)).toBe('<p>see <a href="keeper.html">Keeper</a></p>');
  });

  it("is offered with where its note is, and whether that is only started", async () => {
    const notes = [{ title: "Keeper", href: "keeper.html", detail: "wiki" }, { title: "Keel", href: "keel.html", detail: "wiki", started: true }];
    const editor = mount("<p>see </p>", { host: { ...host, suggestNotes: () => notes } });
    select(editor, 7);
    type(editor, "[[Kee");
    startCompletion(editor.view);
    await until(() => expect(currentCompletions(editor.view.state).map((row) => [row.label, row.detail])).toEqual([["Keeper", "wiki"], ["Keel", "wiki, only started"]]));
  });

  it("goes round the selection through the link command", async () => {
    const editor = mount("<p>the keeper</p>");
    select(editor, 7, 13);
    editor.view.focus();
    editor.run("link");
    expect(await picked(editor)).toBe('<p>the <a href="keeper.html">keeper</a></p>');
  });

  it("is taken off by the link command, and its words stay", () => {
    const editor = mount('<p>the <a href="keeper.html">keeper</a></p>');
    select(editor, '<p>the <a href="keeper.html">kee'.length);
    editor.run("link");
    expect(editor.getDoc()).toBe("<p>the keeper</p>");
  });

  it("that is tapped opens, and the caret stays at its edge", () => {
    const editor = mount('<p>the <a href="keeper.html">keeper</a></p>');
    select(editor, "<p>the ".length);
    editor.view.dom.querySelector("[data-href]")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(editor.view.state.selection.main.head).toBe("<p>the ".length);
  });
});
