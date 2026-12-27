// What is typed or pasted beside links, over random places and words, against a plain list
// of the characters a reader sees and the link each belongs to. The list is read from the
// source here, without the editor's own model, so the two can disagree.

import { afterEach, describe, expect, it } from './kit.ts';
import { setDraft } from '../../../src/note-editor/draft.ts';
import { modelField } from '../../../src/note-editor/state.ts';
import { snap } from '../../../src/note-editor/units.ts';
import { composeThrough, mount, paste, select, type } from './mount.ts';

afterEach(() => {
  document.body.textContent = "";
});

type Editor = ReturnType<typeof mount>;

const START =
  '<p>by [[Keeper]][[Quay|the wall]] or <a href="k.html">road</a> and <a href="s.html"><em>to</em> sea</a>, ' +
  '<strong>x[[Tar]]</strong> <a href="q.html">q</a></p>';

/** One character on screen: what it is, which link it is in (0 for none), and where it stands in the source. */
interface Seen {
  char: string;
  link: number;
  from: number;
  to: number;
}

/** What the reader sees of a note whose brackets and tags are all whole. */
function seen(source: string): Seen[] {
  const out: Seen[] = [];
  let link = 0;
  let last = 0;
  for (const m of source.matchAll(/<a [^>]*>|\[\[(?:[^\]|]*\|)?|<\/a>|\]\]|<[^>]*>|&amp;|[^]/gu)) {
    const [text] = m;
    if (/^(?:<a |\[\[)/.test(text)) link = ++last;
    else if (text === "</a>" || text === "]]") link = 0;
    else if (!text.startsWith("<")) out.push({ char: text === "&amp;" ? "&" : text, link, from: m.index, to: m.index + text.length });
  }
  return out;
}

/** Characters and links as text, each link in braces, so that two lists can be compared. */
function written(list: { char: string; link: number }[]): string {
  let out = "";
  let open = 0;
  for (const { char, link } of [...list, { char: "", link: 0 }]) {
    if (link !== open) out += (open ? "}" : "") + (link ? "{" : "");
    out += char;
    open = link;
  }
  return out;
}

function random(seed: number) {
  let at = seed * 7919 + 1;
  const int = (n: number) => (at = (at * 48271) % 2147483647) % n;
  return { int, pick: <T>(list: readonly T[]): T => list[int(list.length)]! };
}

const RUNS = ["XY", ", and", "Z", "l's w", "-2 + 3", "\u00e9."];
const LETTERS = /^[\p{L}\p{N}'-]*/u;

/** Everything a text put over `gone` may give: one answer, but where the rule leaves two open. */
function allowed(before: Seen[], i: number, j: number, text: string, typed: boolean): string[] {
  const put = (link: number, count = text.length) =>
    written([...before.slice(0, i), ...[...text].map((char, n) => ({ char, link: n < count ? link : 0 })), ...before.slice(j)]);
  // Typed over a link's last characters, the letters are a correction and the rest is not.
  const letters = LETTERS.exec(text)![0].length;
  const { link } = before[i]!;
  const words = before.filter((s) => s.link === link);
  if (!link) return [put(0)];
  if (words[0] === before[i] && words.at(-1) === before[j - 1]) return [put(link)];
  const within = before[j]?.link === link || !typed ? put(link) : put(link, letters);
  // From a link's first character on, not all of it alone: the rule does not say.
  return before[i - 1]?.link === link ? [within] : [within, put(0)];
}

/** Texts on the way to `text`, none of them all letters. */
const towards = (text: string): string[] => ["'", "' ", `" ${text}`, `"${text}`, text];

const WAYS: [string, boolean, (editor: Editor, text: string) => void | Promise<void>][] = [
  ["typed", true, type],
  ["pasted", false, (editor, text) => paste(editor, { text })],
  ["composed", false, (editor, text) => composeThrough(editor, towards(text))],
];

describe("text put over a selection lands whole on one side of each link it only touches", () => {
  for (const [way, typed, put] of WAYS) {
    it(way, async () => {
      const rng = random(way.length);
      const before = seen(START);
      const met = { after: 0, before: 0, words: 0, within: 0 };
      for (let round = 0; round < 700; round++) {
        document.body.textContent = "";
        const editor = mount(START);
        // anywhere in the source, so an end may stand on either side of a link's tags
        const i = rng.int(before.length);
        const j = Math.min(before.length, i + 1 + rng.int(6));
        const a = rng.pick([before[i]!.from, before[i - 1]?.to ?? before[i]!.from]);
        const b = rng.pick([before[j - 1]!.to, before[j]?.from ?? before[j - 1]!.to]);
        const text = rng.pick(RUNS);
        select(editor, ...(rng.int(2) ? [a, b] : [b, a]) as [number, number]);
        await put(editor, text);
        const at = `${START.slice(0, a)}<<${START.slice(a, b)}>>${START.slice(b)} + ${text}`;
        const found = written(seen(editor.getDoc()));
        expect(allowed(before, i, j, text, typed), `${at}\ngave ${editor.getDoc()}`).toContain(found);
        const { link } = before[i]!;
        met.after += Number(!link && !!before[i - 1]?.link);
        met.before += Number(!before[j - 1]!.link && !!before[j]?.link);
        met.words += Number(!!link && allowed(before, i, j, text, typed).length === 1 && before[i - 1]?.link !== link);
        met.within += Number(!!link && before[i - 1]?.link === link);
        editor.destroy();
      }
      for (const [name, count] of Object.entries(met)) expect(count, name).toBeGreaterThan(15);
    });
  }
});

describe("what is typed stays in the order and the place it was typed, whatever link it makes or splits", () => {
  const SIGNS = ["[[", "[", "]", "]]", "|", "||", "]]s", "|the ", "[[Old ", "Kee", " ", "!", "#", "x", "m."];

  it("over random runs of a link's own signs", () => {
    const rng = random(3);
    const met = { made: 0, split: 0, beside: 0 };
    for (let round = 0; round < 200; round++) {
      document.body.textContent = "";
      let source = "<p>by Harbour Master]] and [[Keeper]] or [[Quay|the wall]] at [x[Tar]] end</p>";
      const editor = mount(source);
      for (let step = 0; step < 12; step++) {
        const count = () => editor.view.contentDOM.querySelectorAll(".hne-link").length;
        select(editor, "<p>".length + rng.int(source.length - "<p></p>".length + 1));
        const at = editor.view.state.selection.main.head;
        // no key or press puts the caret within a link's brackets or its hidden name
        const model = editor.view.state.field(modelField);
        if (snap(model, at, -1) !== at) continue;
        const run = rng.pick(SIGNS) + rng.pick(SIGNS) + rng.pick(SIGNS);
        const links = count();
        // a "[" starts a link being typed, which link-keys-random.test.ts is about; here it is left at once
        for (const char of run) {
          type(editor, char);
          editor.view.dispatch({ effects: setDraft.of(null) });
        }
        const wanted = source.slice(0, at) + run + source.slice(at);
        expect(editor.getDoc(), `${source.slice(0, at)}^${source.slice(at)} + ${run}`).toBe(wanted);
        expect(editor.view.state.selection.main.head, `the caret after ${run} in ${wanted}`).toBe(at + run.length);
        met.made += Number(count() > links);
        met.split += Number(count() < links);
        met.beside += Number(/\]\]$/.test(source.slice(0, at)) || source.startsWith("[[", at));
        source = wanted;
      }
      editor.destroy();
    }
    for (const [name, times] of Object.entries(met)) expect(times, name).toBeGreaterThan(20);
  });
});
