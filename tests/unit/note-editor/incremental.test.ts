// Plain typing updates the model and picture in place; both must be exactly
// what reading the whole note again would give.

import { afterEach, describe, expect, it } from './kit.ts';
import { pictureOf } from '../../../src/note-editor/decorate.ts';
import { parseModel, type Elem, type Model } from '../../../src/note-editor/model.ts';
import { typedInPlace } from '../../../src/note-editor/incremental.ts';
import { modelField } from '../../../src/note-editor/state.ts';
import { SAMPLE } from './fixtures.ts';
import { mount, press, select, type } from './mount.ts';
import { NOTES } from './notes.ts';

afterEach(() => {
  document.body.textContent = "";
});

const elem = (e: Elem) => [e.tag, e.role, e.from, e.openTo, e.closeFrom, e.to, e.closed, e.parent?.tag, e.parent?.from, e.attrs["name"]];

/** A model as plain data, without the object links. */
const plain = (model: Model) => ({
  source: model.source,
  body: model.body,
  elements: model.elements.map(elem),
  blocks: model.blocks.map(elem),
  comments: model.comments,
  runs: model.runs.map((r) => [r.from, r.to, r.pre, elem(r.block), r.task && elem(r.task), r.inlines.map(elem), model.elements.includes(r.block) || r.block === model.root]),
  linked: model.elements.every((e) => e.parent!.children.includes(e)),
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

  it("is used for a letter typed into a paragraph, and not for one that changes structure", () => {
    const model = parseModel(SAMPLE);
    const at = SAMPLE.indexOf("quay") + 2;
    const with_ = (text: string) => typedInPlace(model, SAMPLE.slice(0, at) + text + SAMPLE.slice(at), at, at, text);
    expect(with_("z")).not.toBeNull();
    expect(with_("<b>")).toBeNull();
    expect(with_("\n")).toBeNull();
  });
});
