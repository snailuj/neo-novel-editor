// Links typed, over a selection or reopened, finished, cancelled and undone, while another hand
// changes the note. The rule: whatever comes from outside, and wherever, no edit, undo or redo
// throws, and none loses a word of the writer's or of the other hand's. The writer's words are
// Greek, each letter from outside is a Cyrillic one of its own, and what is typed is Latin.
//
// Where the other hand changes several whole words and formats at once, nothing can say whose
// word is to win. The rule there: undo and redo leave no word more often than the writer or the
// other hand had it, and every tag closed.

import { afterEach, describe, expect, it } from './kit.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { readDraft, type Draft } from '../../../src/note-editor/draft.ts';
import { modelField } from '../../../src/note-editor/state.ts';
import { IN_LINK, keys, NAME, stateOf, write } from './link-draft.ts';
import { cellWithCaret, inCell, select, type } from './mount.ts';
import { random, type Random } from './random.ts';
import { strictParse } from './strict.ts';

afterEach(() => { document.body.replaceChildren(); });

const LINE = '\u03b1\u03bb\u03c6\u03b1 <a href="Keeper.html" class="old">\u03b2\u03b7\u03c4\u03b1</a> \u03b4\u03b5\u03bb\u03c4\u03b1 <strong>\u03b5\u03c8\u03b9 \u03b6\u03b7\u03c4\u03b1</strong> \u03b7\u03c4\u03b1';
const START = `<p>\u03ba</p>\n<p>${LINE}</p>\n<table>\n<tr><td>\u03bb</td><td>${LINE}</td></tr>\n</table>\n<p>${LINE}</p>`;

const greek = (source: string): string => source.replace(/[^\u0370-\u03ff]/g, "");
/** The writer's words in what the file gets, but for the hidden name of a link to no note. */
const theirs = (source: string): string => greek(source.replace(/\[\[(?:[^\][|<]|\[(?!\[))*\|(?=[^\]]*\]\])/g, ""));
const withoutOutside = (source: string): string => source.replace(/[\u0400-\u052f]/g, "");

/** Every place in the note's text that is not within a tag, or the brackets and the hidden name of a typed link. */
function places(editor: HtmlEditor): number[] {
  return editor.view.state.field(modelField).runs.flatMap(({ from, to, inlines }) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i)
      .filter((at) => !inlines.some((e) => (e.from < at && at < e.openTo) || (e.closeFrom < at && at < e.to))));
}

type Where = "before" | "touching" | "in the name" | "in the words" | "after" | "anywhere";

/** Where another hand can write. Only characters typed are in the file with their name, so only there can it be changed. */
function spot(editor: HtmlEditor, draft: Draft | null, rng: Random): [Where, number] {
  const free = places(editor);
  if (!draft) return ["anywhere", rng.pick(free)];
  const { from, to, bar, marker, origin } = draft;
  const kinds: [Where, number[]][] = [
    ["before", free.filter((at) => at < from)],
    ["touching", [from, to]],
    ["in the name", origin.kind === "typed" ? free.filter((at) => at >= from + marker && at <= (bar ?? to - 1)) : []],
    ["in the words", bar === null ? [] : free.filter((at) => at > bar && at < to)],
    ["after", free.filter((at) => at > to)],
  ];
  const [where, list] = rng.pick(kinds.filter(([, some]) => some.length));
  return [where, rng.pick(list)];
}

const TYPED = ["k", "e", "t", "ke", "nobody", "ke|her", "nobody|her", "|", "|", "<Enter>", "<Enter>", "<Escape>", "<Escape>", "[", "]", " ", "<Left>", "<Right>"];
const PLAIN = ["[", "[", "[", "k", ".", "<Mod-k>", "<Left>", "<Right>"];
/** A second "[[" typed in the words of a typed link ends that link, and its hidden name shows. */
const IN_A_LINK = [...PLAIN.filter((key) => key !== "["), "<Mod-k>", "<Mod-k>"];

/** The caret or a selection somewhere in one paragraph, which is a press and so leaves a draft first. */
function somewhere(editor: HtmlEditor, rng: Random): void {
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  const { runs, elements } = editor.view.state.field(modelField);
  const link = rng.pick([null, null, ...elements.filter((e) => e.tag === "a")]);
  if (link) return select(editor, link.openTo + 1);
  const [run, free] = [rng.pick(runs), places(editor)];
  const own = free.filter((at) => at >= run.from && at <= run.to);
  const from = rng.pick(own);
  const to = rng.int(4) ? rng.pick(own.filter((at) => at >= from)) : from;
  select(editor, from, to);
}

/** Types something that suits where the caret is, and says what, if anything. */
function press(editor: HtmlEditor, rng: Random): string | null {
  const drafting = readDraft(editor.view.state) !== null;
  const { empty } = editor.view.state.selection.main;
  const pressed = drafting ? rng.pick(TYPED) : !empty ? "[" : rng.pick(stateOf(editor) === IN_LINK ? IN_A_LINK : PLAIN);
  // typed over what is selected, a letter would take what another hand put in it
  if (drafting && stateOf(editor) !== NAME && !empty) return null;
  keys(editor, pressed);
  return pressed;
}

/** That the rounds have been in every state a draft and another hand can meet in. */
function metAll(met: Record<string, number>): void {
  for (const kind of ["typed", "words", "link"]) {
    for (const where of ["before", "touching", "in the words", "after", "undo of a draft", "undo in a draft", "redo in a draft"]) {
      expect(met[`${where}, ${kind}`] ?? 0, `${where}, ${kind}`).toBeGreaterThan(12);
    }
  }
  expect(met["in the name, typed"]).toBeGreaterThan(20);
}

describe("changes from outside round links being typed", () => {
  it("lose nobody's words and stop no edit, undo or redo", () => {
    const met: Record<string, number> = {};
    const count = (name: string) => { met[name] = (met[name] ?? 0) + 1; };
    for (let round = 0; round < 300; round++) {
      const rng = random(round);
      const { editor } = write(START);
      const ran: string[] = [];
      let arrived = "";
      const draftNow = () => readDraft(editor.view.state)?.draft ?? null;
      const check = () => {
        const at = `seed ${round}: ${ran.join(" ")}\n${editor.getDoc()}`;
        const settled = editor.getSettled();
        for (const text of [settled, editor.getDoc()]) {
          strictParse(text);
          for (const char of arrived) expect(text, `${char} is lost, ${at}`).toContain(char);
        }
        expect(theirs(settled), at).toBe(greek(START));
      };
      const outside = () => {
        const [doc, draft] = [editor.getDoc(), draftNow()];
        const char = String.fromCharCode(0x0430 + arrived.length);
        const [where, at] = spot(editor, draft, rng);
        arrived += char;
        ran.push(`(${char} ${where})`);
        editor.update(doc.slice(0, at) + char + doc.slice(at));
        count(draft ? `${where}, ${draft.origin.kind}` : where);
      };
      const back = (command: "undo" | "redo") => {
        const had = draftNow();
        ran.push(`(${command})`);
        editor.run(command);
        const draft = draftNow();
        if (draft && arrived) count(`${command} ${had ? "in" : "of"} a draft, ${draft.origin.kind}`);
      };
      const all = (command: "undo" | "redo") => {
        for (let i = 0; i < 200; i++) {
          const { state } = editor.view;
          back(command);
          check();
          if (state === editor.view.state) return;
        }
        throw new Error(`${command} goes on for ever, seed ${round}`);
      };
      somewhere(editor, rng);
      for (let i = 0; i < 24; i++) {
        const roll = rng.int(20);
        if (roll < (draftNow()?.bar ? 6 : 4)) outside();
        else if (roll < 8) back("undo");
        else if (roll < 9) back("redo");
        else if (roll < 10) { somewhere(editor, rng); ran.push("(elsewhere)"); }
        else {
          const pressed = press(editor, rng);
          if (pressed === null) continue;
          ran.push(pressed);
        }
        check();
      }
      all("undo");
      expect(withoutOutside(editor.getDoc()), `seed ${round}: ${ran.join(" ")}`).toBe(START);
      all("redo");
      all("undo");
      expect(withoutOutside(editor.getDoc()), `seed ${round}: ${ran.join(" ")}`).toBe(START);
      editor.destroy();
      document.body.replaceChildren();
    }
    metAll(met);
  });
});

const FORMATS = ["strong", "em", "u"];
/** No word here is a part of another, so each can be counted wherever it ends up. */
const PROSE = `<p>calm ebb</p>\n<p>Mira greets <em>the olden</em> guild and <strong>went along</strong> with the ferry, <a href="Keeper.html" class="old">her aunt</a> stayed in the fog.</p>\n<table>\n<tr><td>bell</td><td>Low <strong>tide until</strong> dusk <a href="Keeper.html">or dawn</a> again</td></tr>\n</table>\n<p>late mist</p>`;
const WORDS = [...new Set(PROSE.replace(/<[^>]*>/g, " ").match(/\w{3,}/g))];
/** What is typed for a name, or becomes of it. A link typed without words of its own shows it. */
const NAMES = ["Keeper", "Harbour Master", "nobody"];

/** A note's tags, words and the characters between them. */
const pieces = (source: string): string[] => source.match(/<[^>]*>|\w+|[^<\w]/g) ?? [];
const isWord = (piece: string): boolean => /^\w/.test(piece);

/** How often each word can be read, glued to another or not. */
function counted(source: string): Map<string, number> {
  const text = source.replace(/<[^>]*>/g, "");
  return new Map([...WORDS, ...NAMES, ...(text.match(/([A-Z])1\1/g) ?? [])].map((word) => [word, text.split(word).length - 1]));
}

/** Whether every tag in some source is closed there. */
function whole(source: string): boolean {
  try {
    strictParse(source);
    return true;
  } catch {
    return false;
  }
}

/** What another hand does to one place of a note, which stands between `from` and `to` in its pieces. */
const DEEDS: Record<string, (list: string[], from: number, to: number, fresh: () => string, rng: Random) => boolean> = {
  "a word for another": (list, from, _to, fresh) => isWord(list[from]!) && !!list.splice(from, 1, fresh()),
  "a word more": (list, from, _to, fresh) => isWord(list[from]!) && !!list.splice(from + 1, 0, " ", fresh()),
  "a word gone": (list, from) => isWord(list[from]!) && !!list.splice(from, 1),
  "a format on": (list, from, to, _fresh, rng) => {
    const tag = rng.pick(FORMATS);
    if (list.slice(from, to).some((p) => /<\/?(?:p|td|tr|table)>/.test(p)) || !list.slice(from, to).some(isWord) || !whole(list.slice(from, to).join(""))) return false;
    list.splice(from, to - from, `<${tag}>`, ...list.slice(from, to), `</${tag}>`);
    return true;
  },
  "a format off": (list, from) => {
    const tag = /^<(strong|em|u)>$/.exec(list[from]!)?.[1];
    if (!tag) return false;
    const end = list.findIndex((p, i) => i > from && p === `</${tag}>` && whole(list.slice(from, i + 1).join("")));
    list.splice(end, 1);
    return !!list.splice(from, 1);
  },
};

/** One to four changes from another hand at once, near a link or anywhere, but not in the brackets and name of one being typed. */
function rewritten(editor: HtmlEditor, rng: Random, near: number, fresh: () => string, count: (name: string) => void): string {
  const [doc, draft] = [editor.getDoc(), readDraft(editor.view.state)?.draft ?? null];
  const nameTo = draft && (draft.bar === null ? draft.to : draft.bar + 1);
  const hidden = draft ? doc.slice(draft.from, nameTo!) : "";
  const list = draft ? [...pieces(doc.slice(0, draft.from)), hidden, ...pieces(doc.slice(nameTo!))] : pieces(doc);
  const wanted = 1 + rng.int(4);
  const centre = pieces(doc.slice(0, near)).length;
  for (let done = 0, tries = 0; done < wanted && tries < 200; tries++) {
    const from = rng.int(4) ? Math.min(list.length - 1, Math.max(0, centre - 12 + rng.int(24))) : rng.int(list.length);
    const name = rng.pick(Object.keys(DEEDS));
    if (list[from] === hidden && name !== "a format on") continue;
    if (!DEEDS[name]!(list, from, Math.min(list.length, from + 1 + rng.int(9)), fresh, rng)) continue;
    done++;
    count(name);
    if (done === wanted && wanted > 1) count("several at once");
  }
  return list.join("");
}

/** A link made, or begun: typed, round selected words, or one that is there opened again. `after` is told of each key. */
function linked(editor: HtmlEditor, rng: Random, after: () => void): { kind: string; near: number } {
  const kind = rng.pick(["words", "words", "typed", "link"]);
  const { runs, elements } = editor.view.state.field(modelField);
  const run = rng.pick(runs);
  const own = places(editor).filter((at) => at >= run.from && at <= run.to);
  if (kind === "link") select(editor, rng.pick(elements.filter((e) => e.tag === "a")).openTo + 1);
  else {
    const from = rng.pick(own);
    select(editor, from, kind === "words" ? rng.pick(own.filter((at) => at >= from)) : from);
  }
  keys(editor, kind === "link" ? "<Mod-k>" : "[");
  const near = editor.view.state.selection.main.head;
  const typed = [rng.pick([["k", "e"], ["h", "a", "r"], ["nobody"]]), rng.pick([[], [], ["|"], ["|", "x"]]), rng.int(3) ? ["<Enter>"] : [], rng.int(3) ? [] : ["q"]].flat();
  after();
  for (const key of readDraft(editor.view.state) ? typed : []) {
    keys(editor, key);
    after();
  }
  return { kind, near };
}

/** Undoes or does again all there is, with a look after each. */
function throughAll(editor: HtmlEditor, command: "undo" | "redo", look: () => void): void {
  for (let i = 0; i < 50; i++) {
    const { state } = editor.view;
    editor.run(command);
    if (state === editor.view.state) return;
    look();
  }
  throw new Error(`${command} goes on for ever`);
}

describe("several words and formats changed at once from outside round a link", () => {
  for (const [what, more] of [["a short paragraph", ""], ["a very long one", " The bell rang over the quay, once for each boat."]] as const) {
    it(`leaves the words between two changed ones alone in ${what}, the link finished or not`, () => {
      const rest = more && Array.from({ length: 300 }, (_, i) => more.replace("each", `each${i}`)).join("");
      const now = `<p>He met the guild${rest} and stayed.</p>`;
      for (const enter of ["", "<Enter>"]) {
        const { editor } = write(`<p>She met the guild${rest} and went.</p>`);
        select(editor, 11, 20);
        keys(editor, `[keeper${enter}`);
        const linked = editor.getDoc();
        editor.update(linked.replace("She", "He").replace("went", "stayed"));
        for (let i = 0; i < 9; i++) {
          editor.run("undo");
          expect(editor.getSettled()).toBe(now);
        }
        for (let i = 0; i < 9; i++) editor.run("redo");
        expect(editor.getDoc()).toBe(linked.replace("She", "He").replace("went", "stayed"));
        editor.destroy();
      }
    });
  }

  it("come through undo and redo with no word doubled and no tag left open", () => {
    const met: Record<string, number> = {};
    const count = (name: string) => { met[name] = (met[name] ?? 0) + 1; };
    const said: string[] = [];
    for (let round = 0; round < 640; round++) {
      const rng = random(round);
      const { editor } = write(PROSE);
      const ran: string[] = [];
      const most = counted(PROSE);
      let made = 0;
      const note = (source: string) => { for (const [word, times] of counted(source)) most.set(word, Math.max(times, most.get(word) ?? 0)); };
      const check = () => {
        const [settled, doc] = [editor.getSettled(), editor.getDoc()];
        const at = `seed ${round}: ${ran.join("\n")}\n=> ${doc}`;
        const doubled = [...counted(settled)].filter(([word, times]) => times > (most.get(word) ?? 0) && !(NAMES.includes(word) && readDraft(editor.view.state))).map(([word]) => word);
        const open = [settled, doc].filter((text) => !whole(text));
        if (doubled.length || open.length) said.push(`${doubled.length ? `too often: ${doubled.join(", ")}` : "a tag left open"}, ${at}`);
      };
      const { kind, near } = linked(editor, rng, () => { note(editor.getSettled()); });
      count(readDraft(editor.view.state) ? `open, ${kind}` : `finished, ${kind}`);
      ran.push(editor.getDoc());
      for (let i = 0; i <= rng.int(2); i++) {
        const next = rewritten(editor, rng, near, () => { const letter = String.fromCharCode(65 + made++); return `${letter}1${letter}`; }, count);
        if (!whole(next)) throw new Error(`the other hand left a tag open, seed ${round}: ${next}`);
        ran.push(`-> ${next}`);
        editor.update(next);
        expect(editor.getDoc()).toBe(next);
        note(editor.getSettled());
        // a link another hand has written in can no longer be one that is typed
        if (!readDraft(editor.view.state)) note(next);
        check();
      }
      for (const command of ["undo", "redo", "undo"] as const) {
        throughAll(editor, command, () => { ran.push(`${command}: ${editor.getDoc()}`); check(); });
      }
      editor.destroy();
      document.body.replaceChildren();
    }
    expect(said.length, `${said.length} faults\n${said.slice(0, 6).join("\n\n")}`).toBe(0);
    for (const name of [...Object.keys(DEEDS), "several at once", ...["words", "typed", "link"].flatMap((kind) => [`open, ${kind}`, `finished, ${kind}`])]) {
      expect(met[name] ?? 0, name).toBeGreaterThan(30);
    }
  });
});

/** Undoes all there is, and says what is left. */
function undone(editor: HtmlEditor): string {
  throughAll(editor, "undo", () => {});
  return editor.getDoc();
}

describe("a phrase the writer typed, written anew from outside", () => {
  it("leaves the other hand's sentence whole when undo takes the writer's back", () => {
    const { editor } = write("<p>Dawn came.</p>");
    select(editor, 13);
    type(editor, " The old keeper slept late.");
    editor.update(editor.getDoc().replace("The old keeper slept late", "A young sailor woke early"));
    expect(undone(editor)).toContain("A young sailor woke early");
  });

  it("leaves every word of the other hand's whole, whatever the words are, in a paragraph, a format or a cell", () => {
    const PLACES = { "a paragraph": "<p>^</p>", "after a sentence": "<p>DAWN.^</p>", "between two": "<p>DAWN.^ DUSK</p>", "bold": "<p>DAWN <strong>NOON.^</strong> DUSK</p>", "a cell": "<table>\n<tr><td>DAWN.^</td><td>DUSK</td></tr>\n</table>" };
    let alike = 0;
    for (let round = 0; round < 600; round++) {
      const rng = random(round);
      const used = new Set<string>();
      // few letters, so that words often start and end alike, but no word is in both phrases
      const word = (): string => {
        const made = Array.from({ length: 1 + rng.int(5) }, () => rng.pick(["a", "b", "e"])).join("");
        return used.has(made) ? word() : (used.add(made), made);
      };
      const phrase = () => Array.from({ length: 2 + rng.int(5) }, (_, i) => (i ? rng.pick([" ", " ", " ", ", ", "; ", " &amp; "]) : "") + word()).join("");
      const [typed, anew] = [phrase(), phrase()];
      if (typed[0] === anew[0] || typed.at(-1) === anew.at(-1)) alike++;
      const [place, note] = rng.pick(Object.entries(PLACES));
      const { editor } = write(note.replace("^", ""));
      select(editor, note.indexOf("^"));
      type(cellWithCaret(editor) ? inCell(editor) : editor, `${typed.replaceAll("&amp;", "&")}.`);
      const [doc, at] = [editor.getDoc(), `seed ${round}, ${place}: ${typed} -> ${anew}`];
      expect(doc, at).toContain(`${typed}.`);
      editor.update(doc.replace(typed, anew));
      const left = undone(editor);
      expect(whole(left), at).toBe(true);
      const text = left.replace(/<[^>]*>|&amp;/g, " ");
      expect(text.match(/[abe]+/g), `${at} => ${left}`).toEqual(anew.replaceAll("&amp;", " ").match(/[abe]+/g));
      expect(text.match(/[A-Z]+/g), at).toEqual(note.replace(/<[^>]*>/g, " ").match(/[A-Z]+/g));
      editor.destroy();
      document.body.replaceChildren();
    }
    expect(alike).toBeGreaterThan(200);
  });
});
