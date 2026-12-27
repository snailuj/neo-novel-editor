// Plain typing updates the model and picture in place; both must be exactly
// what reading the whole note again would give.

import { afterEach, describe, expect, it } from './kit.ts';
import { pictureOf } from '../../../src/note-editor/decorate.ts';
import { parseModel } from '../../../src/note-editor/model.ts';
import { typedInCell, typedInPlace } from '../../../src/note-editor/incremental.ts';
import { modelField } from '../../../src/note-editor/state.ts';
import { SAMPLE } from './fixtures.ts';
import { plain } from './held.ts';
import { cellWithCaret, inCell, mount, paste, press, pressOn, select, type } from './mount.ts';
import { NOTES } from './notes.ts';

afterEach(() => {
  document.body.textContent = "";
});

function drawn(editor: ReturnType<typeof mount>) {
  const out: unknown[] = [];
  for (const set of pictureOf(editor.view.state)) {
    for (const it = set.iter(); it.value; it.next()) {
      const spec = it.value.spec as { class?: string; attributes?: unknown; widget?: object };
      out.push([it.from, it.to, spec.class, JSON.stringify(spec.attributes), spec.widget && JSON.stringify(spec.widget, (k, v) => (typeof v === "function" ? k : v))]);
    }
  }
  return out;
}

const KEYS = ["a", "b", " ", " ", "x", ".", ",", "é", "🚢", '"', "-", "(", "1"];

describe("typing in place", () => {
  it.each(NOTES)("matches a full read at every position of: %s", (_name, note) => {
    const editor = mount(note);
    const length = note.length;
    let quick = 0;
    let checked = 0;
    for (let seed = 1, step = 0; step < 250; step++) {
      seed = (seed * 48271) % 2147483647;
      const pos = seed % (editor.getDoc().length + 1);
      select(editor, pos);
      const before = editor.view.state.field(modelField);
      const at = editor.view.state.selection.main.head;
      if (step % 17 === 16) press(editor, "Backspace");
      else type(editor, KEYS[seed % KEYS.length]!);
      const state = editor.view.state;
      const change = state.doc.length - before.source.length;
      if (change !== 0 && typedInPlace(before, state.sliceDoc(), at, at, state.sliceDoc(at, at + Math.max(0, change)))) quick++;
      expect(plain(state.field(modelField))).toEqual(plain(parseModel(state.sliceDoc())));
      if (step % 10 === 0) {
        const fresh = mount(editor.getDoc());
        expect(drawn(editor)).toEqual(drawn(fresh));
        fresh.destroy();
        checked++;
      }
    }
    // Vacuous if every keystroke fell back to the full read.
    expect(quick).toBeGreaterThan(length > 200 ? 40 : 15);
    expect(checked).toBe(25);
  });

  // "^" marks the cursor; with no key, Backspace is pressed.
  const unsettling: [string, string, string][] = [
    ["a ! before a link, which makes it an embed", "a ^[[Keeper]] b", "!"],
    ["a backtick that puts a link in code", "a ^[[Keeper]]` b", "`"],
    ["a bracket among a link's words", "a [[Keeper|h^im]] b", "]"],
    ["a letter in a name", "a [[Kee^per]] b", "x"],
    ["a letter in a link's words", "a [[Keeper|h^im]] b", "x"],
    ["a letter beside a link", "a^ [[Keeper]] b", "x"],
    ["the letter between two brackets taken out", "a [x^[Keeper]] b", ""],
    ["the second bracket of an opening typed", "a [^Keeper]] b", "["],
    ["the space after a < taken out", "a < ^b c", ""],
    ["the letter between a ! and a link taken out", "oh!x^[[Keeper]]", ""],
    ["the letter between a bracket and a link taken out", "a [x^[[Keeper]] b", ""],
  ];
  it.each(unsettling)("draws what a full read draws after %s", (_name, body, key) => {
    const editor = mount(`<p>${body.replace("^", "")}</p>`);
    select(editor, "<p>".length + body.indexOf("^"));
    if (key) type(editor, key);
    else press(editor, "Backspace");
    const state = editor.view.state;
    expect(plain(state.field(modelField))).toEqual(plain(parseModel(state.sliceDoc())));
    expect(drawn(editor)).toEqual(drawn(mount(editor.getDoc())));
  });

  // The characters a typed link is made of, one put in or taken out at a time. A stale link
  // shows here as a drawing that differs from a full one.
  it("draws what a full read draws after every edit to the signs of typed links", () => {
    const SIGNS = ["[", "]", "[", "]", "|", "!", "`", "#", "x", " ", "&", ";", "\\"];
    let quick = 0;
    let linked = 0;
    for (let seed = 1; seed <= 12; seed++) {
      let at = seed * 7919;
      const next = (n: number) => (at = (at * 48271) % 2147483647) % n;
      let source = "<p>oh!x[[Keeper]] [x[[Nobody|him]] by `y[[Quay]]` &amp;[[Salt &amp; Road|<em>the</em> road]]</p>";
      let model = parseModel(source);
      for (let step = 0; step < 150; step++) {
        const from = "<p>".length + next(source.length - "<p></p>".length + 1);
        const text = next(2) ? SIGNS[next(SIGNS.length)]! : "";
        const to = text ? from : from + 1;
        if (source.slice(from, to).match(/[<>]/) || to > source.length - "</p>".length) continue;
        const after = source.slice(0, from) + text + source.slice(to);
        const full = parseModel(after);
        const moved = typedInPlace(model, after, from, to, text);
        if (moved) {
          quick++;
          expect({ at: `${seed}/${step} ${after}`, ...plain(moved) }).toEqual({ at: `${seed}/${step} ${after}`, ...plain(full) });
        }
        linked += full.elements.filter((e) => e.tag === "[[").length;
        source = after;
        model = moved ?? full;
      }
    }
    // Vacuous if every edit was read in full, or the links were soon gone.
    expect(quick).toBeGreaterThan(300);
    expect(linked).toBeGreaterThan(300);
  });

  it("is still used beside a typed link, and in its words", () => {
    const source = "<p>a [[Keeper|him]] b</p>";
    const model = parseModel(source);
    for (const at of ["<p>a".length, "<p>a [[Keeper|h".length, "<p>a [[Keeper|him]] b".length]) {
      expect(typedInPlace(model, source.slice(0, at) + "z" + source.slice(at), at, at, "z")).not.toBeNull();
    }
  });

  it("reads again when a deletion leaves a line break at a run's edge", () => {
    const model = parseModel("<p>a\nb</p>");
    expect(typedInPlace(model, "<p>\nb</p>", 3, 4, "")).toBeNull();
    expect(typedInPlace(model, "<p>a\n</p>", 5, 6, "")).toBeNull();
  });

  it("reads again where words pushed out of a table took the table apart", () => {
    const apart = "<body>\n<table><tr><td>x</td></tr>w<b></b></table>\n</body>";
    const model = parseModel(apart);
    expect(model.blocks).toEqual([]);
    const at = apart.indexOf("w<b>");
    expect(typedInPlace(model, apart.replace("w<b>", "wo<b>"), at + 1, at + 1, "o")).toBeNull();
  });

  it("is used for a letter typed into a paragraph, and not for one that changes structure", () => {
    const model = parseModel(SAMPLE);
    const at = SAMPLE.indexOf("quay") + 2;
    const with_ = (text: string) => typedInPlace(model, SAMPLE.slice(0, at) + text + SAMPLE.slice(at), at, at, text);
    expect(with_("z")).not.toBeNull();
    expect(with_("<b>")).toBeNull();
    expect(with_("\n")).toBeNull();
  });
});

describe("an edit in a table cell", () => {
  const NOTE = '<body>\n<!-- one -->\n<ul>\n<li>a <b>b</b></li>\n</ul>\n<section>\n<table class="x">\n<tr><th>Day</th><th>High</th></tr>\n<tr><td>May<!-- two --></td><td></td></tr>\n</table>\n<p>c <i id="d">d</i></section>\n<table><tr><td>e</td></tr></table>\n<!-- three -->\n<p>f<br>g</p>\n</body>\n';

  it("gives the same model and picture as a full read, typed, pasted, cleared or undone, with typing in the text between", () => {
    const editor = mount(NOTE);
    let quick = 0;
    const cells = () => [...editor.view.dom.querySelectorAll('.hne-table td, .hne-table th')];
    for (let seed = 1, step = 0; step < 200; step++) {
      seed = (seed * 48271) % 2147483647;
      if (!cellWithCaret(editor) || step % 5 === 0) pressOn(cells()[seed % cells().length]!, { button: 2 });
      const { length } = inCell(editor).view.state.doc;
      select(inCell(editor), seed % (length + 1), step % 4 ? undefined : (seed >> 3) % (length + 1));
      const ways = [
        () => type(inCell(editor), KEYS[seed % KEYS.length]!), () => type(inCell(editor), '<'), () => press(inCell(editor), 'Backspace'),
        () => paste(inCell(editor), { html: '<b>x</b><p>y <a href="keeper.html">z</a></p>' }), () => editor.run('bold'),
        () => press(inCell(editor), 'Enter', { shiftKey: true }), () => editor.run('undo'), () => editor.run('redo'),
      ];
      if (step % 7 === 0) {
        select(editor, editor.getDoc().indexOf('g</p>'));
        type(editor, 'v');
        expect(editor.view.state.field(modelField).edited).toBeDefined();
        pressOn(cells()[seed % cells().length]!, { button: 2 });
      }
      const before = editor.getDoc();
      ways[(seed >> 5) % ways.length]!();
      const model = editor.view.state.field(modelField);
      if (editor.getDoc() !== before && model.editedTable) quick++;
      expect(plain(model)).toEqual(plain(parseModel(editor.getDoc())));
      const fresh = mount(editor.getDoc());
      expect(drawn(editor)).toEqual(drawn(fresh));
      fresh.destroy();
    }
    expect(quick).toBeGreaterThan(80);
  });

  it("is read whole when it does not keep to the cell, or the table's end is left out", () => {
    const at = NOTE.indexOf("<td></td>") + "<td>".length;
    const with_ = (note: string, text: string) => typedInCell(parseModel(note), note.slice(0, at) + text + note.slice(at), [{ from: at, to: at }], at);
    expect(with_(NOTE, "x")).not.toBeNull();
    expect(with_(NOTE, "</td><td>")).toBeNull();
    expect(with_(NOTE.slice(0, NOTE.indexOf("</tr>\n</table>")), "x")).toBeNull();
    expect(typedInCell(parseModel(NOTE), `x${NOTE}`, [{ from: 0, to: 0 }], at)).toBeNull();
  });

  it("leaves a table that shows as its source shown so, when an undo changes it", () => {
    const editor = mount(NOTE);
    pressOn(editor.view.dom.querySelectorAll('.hne-table td')[1]!, { button: 2 });
    type(inCell(editor), 'x');
    editor.view.dom.querySelector<HTMLElement>('.hne-block-edit')!.click();
    const source = () => editor.view.dom.querySelectorAll('.hne-source-block').length;
    expect(source()).toBe(4);
    editor.run('undo');
    expect(editor.getDoc()).toBe(NOTE);
    expect(source()).toBe(4);
    expect(editor.view.dom.querySelectorAll('.hne-table')).toHaveLength(1);
  });
});
