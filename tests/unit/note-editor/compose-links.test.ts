// Text composed on, across or beside the edge of a link, as phone keyboards and input methods
// do it. Whatever the steps, the reader sees what plain text would show after them; the link
// each letter ends in follows one rule; and undo gives back the exact bytes.

import { undo } from '@codemirror/commands';
import { afterEach, describe, expect, it } from './kit.ts';
import { composeThrough, mount, press, select, type } from './mount.ts';

afterEach(() => {
  document.body.textContent = "";
});

type Editor = ReturnType<typeof mount>;

const A = '<a href="k.html">';

/** One character on screen, which link it is in (0 for none), and where it stands in the source. */
interface Seen {
  char: string;
  link: number;
  /** Whether that link is written [[ ]]. */
  typed: boolean;
  /** The bold and italic it is in. */
  formats: string;
  from: number;
  to: number;
}

const CHARS: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&eacute;": "\u00e9" };

/** What the reader sees of a source, read without the editor's own model. */
function seen(source: string): Seen[] {
  const out: Seen[] = [];
  let link = 0;
  let last = 0;
  let typed = false;
  let formats = "";
  for (const m of source.matchAll(/<a [^>]*>|\[\[(?=[^\]|[]+(?:\|[^\][]+)?\]\])(?:[^\]|]*\|)?|<\/a>|\]\]|<[^>]*>|&\w+;|[^]/gu)) {
    const [text] = m;
    if (/^(?:<a |\[\[)/.test(text)) {
      link = ++last;
      typed = text !== A;
    }
    else if (text === "</a>" || (text === "]]" && link)) link = 0;
    else if (/^<(?:strong|em)>/.test(text)) formats += text;
    else if (/^<\/(?:strong|em)>/.test(text)) formats = formats.replace(text.replace("/", ""), "");
    else if (!/^<./.test(text)) for (const char of CHARS[text] ?? text) out.push({ char, link, typed: link > 0 && typed, formats, from: m.index, to: m.index + text.length });
  }
  return out;
}

/** Characters and links as text, each link in braces. */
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

/** The words on screen, as the editor draws them. */
const shown = (editor: Editor): string => editor.view.contentDOM.textContent!.replaceAll("\u200b", "");

describe("a word a phone keyboard composes over", () => {
  // the line with the words picked in ‹ ›, what is composed over them, and the line that gives
  const CASES: [string, string, string[], string][] = [
    ["all of a link's words, made longer", `by ${A}‹Quay›</a> now`, ["Quays", "Quaysi", "Quayside"], `by ${A}Quay</a>side now`],
    ["a bare typed link's words, made longer", "by [[‹Quay›]] now", ["Quay", "Quays"], "by [[Quay]]s now"],
    ["a typed link's own words, made longer", "by [[Harbour|‹Quay›]] now", ["Quay", "Quays"], "by [[Harbour|Quay]]s now"],
    ["the last of a link's words, made longer", `by ${A}old ‹Quay›</a> now`, ["Quays"], `by ${A}old Quay</a>s now`],
    ["a link's words, put right", `by ${A}‹Quay›</a> now`, ["Quay", "Quai"], `by ${A}Quai</a> now`],
    ["a word that runs on past a link, put right", "by [[‹Quay]]s› now", ["Quays", "Quais"], "by [[Quais]] now"],
    ["a word that runs on past a link, left as it was", "by [[‹Quay]]s› now", ["Quays"], "by [[Quay]]s now"],
    ["a word that runs into a link, put right", `by ‹old${A}Quay› wall</a> now`, ["oldQuay", "oldQuai"], `by oldQuai${A} wall</a> now`],
    ["the word after a link", `by ${A}Quay</a>‹old› now`, ["o", "zed", "zed "], `by ${A}Quay</a>zed  now`],
    ["the word after a link in bold", `by <strong>${A}Quay</a></strong>‹old› now`, ["o", "zed", "zed "], `by <strong>${A}Quay</a></strong>zed  now`],
    ["a link's words, left as they were, reference and all", `by ${A}‹caf&eacute;›</a> now`, ["caf\u00e9"], `by ${A}caf&eacute;</a> now`],
    ["a bold word in a link, left as it was", `by ${A}old <strong>‹Quay›</strong></a> now`, ["Quay"], `by ${A}old <strong>Quay</strong></a> now`],
    ["a bold word in a link, put right", `by ${A}old <strong>‹Quay›</strong></a> now`, ["Quai"], `by ${A}old <strong>Quai</strong></a> now`],
    ["a bold word in a link, made another", `by ${A}old <strong>‹Quay›</strong></a> now`, ["T", "Tar"], `by ${A}old <strong>Tar</strong></a> now`],
    ["a bold word in a link, made longer", `by ${A}old <strong>‹Quay›</strong></a> now`, ["Quay", "Quays"], `by ${A}old <strong>Quay</strong></a>s now`],
    ["all of a link in bold and italic, made another", `by ${A}<strong><em>‹Quay›</em></strong></a> now`, ["Tar"], `by ${A}<strong><em>Tar</em></strong></a> now`],
    ["a bold word that starts a link, put right", `by ${A}<strong>‹Quay›</strong> wall</a> now`, ["Quai"], `by ${A}<strong>Quai</strong> wall</a> now`],
    ["a link's word that is bold in part, left as it was", `by ${A}‹Qu<em id="x">ay›</em></a> now`, ["Q", "Quay"], `by ${A}Qu<em id="x">ay</em></a> now`],
    ["a link's word that is bold in part, put right", `by ${A}‹Qu<em>ay›</em></a> now`, ["Quais"], `by ${A}Qu<em>ais</em></a> now`],
    ["a bold word just before a link, put right", `by <strong>‹Quay›</strong>[[Tar]] now`, ["Quai"], "by <strong>Quai</strong>[[Tar]] now"],
    ["a bold word just after a link, made another", `by [[Tar]]<strong>‹Quay›</strong> now`, ["z", "zed"], "by [[Tar]]<strong>zed</strong> now"],
    ["a word half in a link, left as it was", `by ‹old${A}Quay› wall</a> now`, ["oldQuay"], `by old${A}Quay wall</a> now`],
    ["a word through two links, left as it was", `by ‹[[Quay]]${A}Tar›</a> now`, ["z", "QuayTar"], `by [[Quay]]${A}Tar</a> now`],
    ["a link's bold word, taken out", `by ${A}old <strong>‹Quay›</strong></a> now`, ["Q", ""], `by ${A}old </a> now`],
    ["a link's words after a reference, made longer", "by [[Salt &amp; ‹Road›]] now", ["Road", "Roads"], "by [[Salt &amp; Road]]s now"],
  ];
  for (const [name, line, texts, gives] of CASES) {
    it(name, async () => {
      const from = `<p>${line}`.indexOf("‹");
      const editor = mount(`<p>${line.replace(/[‹›]/g, "")}</p>`);
      await composeThrough(editor, texts, [from, `<p>${line}`.indexOf("›") - 1]);
      expect(editor.getDoc()).toBe(`<p>${gives}</p>`);
    });
  }

  it("and what is typed after it goes outside the link", async () => {
    const editor = mount(`<p>by ${A}Quay</a> now</p>`);
    const from = editor.getDoc().indexOf("Quay");
    await composeThrough(editor, ["Quai"], [from, from + "Quay".length]);
    type(editor, "s x");
    expect(editor.getDoc()).toBe(`<p>by ${A}Quai</a>s x now</p>`);
  });
});

describe("text composed at a link's end after a Backspace", () => {
  for (const [texts, gives] of [[["]", "]x"], "by [[Qua]]]x now"], [["|", "|a"], "by [[Qua]]|a now"], [["n", "n]", "n"], "by [[Quan]] now"], [["&", "&b"], "by [[Qua&amp;b]] now"]] as const) {
    it(`${JSON.stringify(texts.at(-1))} leaves the link whole, and is drawn as plain text all along`, async () => {
      const editor = mount("<p>by [[Quay]] now</p>");
      select(editor, "<p>by [[Quay".length);
      press(editor, "Backspace");
      const drawn: string[] = [];
      const watch = new MutationObserver(() => drawn.push(shown(editor)));
      watch.observe(editor.view.contentDOM, { subtree: true, childList: true, characterData: true });
      await composeThrough(editor, texts);
      watch.disconnect();
      expect(editor.getDoc()).toBe(`<p>${gives}</p>`);
      expect(shown(editor)).toBe(`by Qua${texts.at(-1)} now`);
      expect(drawn.filter((words) => /\[\[|&amp;/.test(words))).toEqual([]);
    });
  }
});

function random(seed: number) {
  let at = seed * 7919 + 1;
  const int = (n: number) => (at = (at * 48271) % 2147483647) % n;
  return { int, pick: <T>(list: readonly T[]): T => list[int(list.length)]! };
}

const START =
  `<p>by [[Keeper]][[Quay|the wall]]s or old${A}road</a>way and ${A}<em>to</em> sea</a>, <strong>x[[Tar]]</strong>, ${A}ol<strong>d pi</strong>er</a><em>ha</em> ` +
  `${A}q</a> caf\u00e9 [[Salt &amp; Road]]. ${A}caf&eacute;</a></p>`;
const STEPS = ["n", "ni h", "\u4f60\u597d", "\u00b4", "\u00e9", "zed ", "'", "R&", "R&B", "q-2", "]x", "|", "x"];

/** One composition: over the characters [i, j) of `now`, or at i. */
interface Try {
  i: number;
  j: number;
  steps: string[];
  /** Selected by the writer, and not only picked by the keyboard. */
  chosen: boolean;
  /** Straight after a Backspace took the last character of a link. */
  erased: boolean;
  now: Seen[];
}

const text = (list: Seen[]): string => list.map((s) => s.char).join("");
const linkAt = (list: Seen[], n: number): number => list[n]?.link ?? 0;

function attempt(rng: ReturnType<typeof random>, before: Seen[]): Try {
  const i = rng.int(before.length + 1);
  const j = rng.int(3) ? Math.min(before.length, i + 1 + rng.int(7)) : i;
  const old = text(before.slice(i, j));
  const steps = Array.from({ length: 1 + rng.int(3) }, () => rng.pick([...STEPS, old, `${old}s`, `${old}s`]));
  if (rng.int(12) === 0) steps.push("");
  const link = linkAt(before, i - 1);
  const erased = i === j && link > 0 && linkAt(before, i) !== link && linkAt(before, i - 2) === link;
  if (erased) return { i: i - 1, j: i - 1, steps, chosen: false, erased, now: before.toSpliced(i - 1, 1) };
  return { i, j, steps, chosen: i < j && rng.int(3) === 0, erased, now: before };
}

/** What this test has no answer for. */
function leftOut({ i, j, steps, now }: Try): boolean {
  // away from any link an "&" being composed is still doubled, as it was before there were links
  const beside = now.slice(Math.max(0, i - 1), j + 1).some((s) => s.link);
  if (!beside && steps.some((step) => step.includes("&"))) return true;
  if (!steps.some((step) => /[\]|]/.test(step))) return false;
  // a sign of a link's brackets may cut a link in two from within, or make one, as when it is typed
  const link = linkAt(now, i);
  return i < j ? !link || linkAt(now, j) === link : link > 0 && linkAt(now, i - 1) === link;
}

/** Where the text belongs, one character at a time, by the rule and nothing of the editor's: null when either side will do. */
function belongs({ i, j, steps, chosen, erased, now }: Try): string | null {
  const last = steps.at(-1)!;
  const put = (link: number, count = last.length) =>
    written([...now.slice(0, i), ...[...last].map((char, n) => ({ char, link: n < count ? link : 0 })), ...now.slice(j)]);
  const link = linkAt(now, erased ? i - 1 : i);
  if (i < j && text(now.slice(i, j)) === last) return written(now);
  // brackets and bars cannot stand in every typed link
  if (/[\]|]/.test(last) && now[erased ? i - 1 : i]?.typed) return null;
  if (i === j) return put(erased || linkAt(now, i - 1) === link ? link : 0);
  if (!link || chosen || linkAt(now, j) === link) return put(link);
  const words = text(now.slice(i, j).filter((s) => s.link === link));
  return put(link, last.startsWith(words) ? words.length : last.length);
}

/** Whether what stands round the text is in the formats it was in, and the text starts in those the words did. */
function keepsFormats(after: Seen[], { i, j, steps, now }: Try): boolean {
  const { length } = [...steps.at(-1)!];
  const beside = (list: Seen[], end: number) => [...list.slice(0, i), ...list.slice(end)].map((s) => s.formats).join();
  const first = after[i];
  // a sign that was among the words keeps its own
  const had = now.slice(i, j).filter((s, n) => !n || s.char === first?.char).map((s) => s.formats);
  return beside(after, i + length) === beside(now, j) && (i === j || !length || had.includes(first!.formats));
}

async function perform(editor: Editor, before: Seen[], { i, j, steps, chosen, erased, now }: Try): Promise<void> {
  if (i === j) {
    const at = erased ? i + 1 : i;
    select(editor, at ? before[at - 1]!.to : before[0]!.from);
    if (erased) press(editor, "Backspace");
    return composeThrough(editor, steps);
  }
  const over = [now[i]!.from, now[j - 1]!.to] as const;
  if (chosen) select(editor, ...over);
  return composeThrough(editor, steps, chosen ? undefined : over);
}

/** Which kinds of try this was. */
function kindsOf(one: Try, beyond: boolean): Record<string, boolean> {
  const { i, j, steps, chosen, erased, now } = one;
  const last = steps.at(-1)!;
  const [old, link] = [text(now.slice(i, j)), linkAt(now, i)];
  const over = i < j;
  return {
    fresh: !over && !erased, erased, over, across: over && link !== linkAt(now, j - 1),
    longer: over && link > 0 && linkAt(now, j) !== link && last === `${old}s`,
    gone: last === "", chosen, same: over && last === old,
    format: !beyond && over && now[i]!.formats !== "" && last !== "",
  };
}

it("over random places, words and steps, the line reads as plain text would, and undo gives back its bytes", async () => {
  const rng = random(11);
  const before = seen(START);
  const met: Record<string, number> = {};
  for (let round = 0; round < 900; round++) {
    const one = attempt(rng, before);
    if (leftOut(one)) continue;
    const { i, j, steps, now } = one;
    const last = steps.at(-1)!;
    const old = text(now.slice(i, j));
    document.body.textContent = "";
    const editor = mount(START);
    expect(shown(editor)).toBe(text(before));
    await perform(editor, before, one);
    const told = `${text(now.slice(0, i))}<<${old}>>${text(now.slice(j))} + ${JSON.stringify({ steps, chosen: one.chosen, erased: one.erased })}\ngave ${editor.getDoc()}`;
    expect(shown(editor), told).toBe(text(now.slice(0, i)) + last + text(now.slice(j)));
    expect([null, written(seen(editor.getDoc()))], told).toContain(belongs(one));
    const after = seen(editor.getDoc());
    // text its brackets do not let in the link is not in the formats there either
    const beyond = belongs(one) === null || (linkAt(now, i) > 0 && !linkAt(after, i));
    if (!beyond) expect(keepsFormats(after, one), told).toBe(true);
    if (i < j && last === old) expect(editor.getDoc(), told).toBe(START);
    for (let n = 0; n < 6 && editor.getDoc() !== START; n++) undo(editor.view);
    expect(editor.getDoc(), told).toBe(START);
    expect(shown(editor), told).toBe(text(before));
    for (const [kind, is] of Object.entries(kindsOf(one, beyond))) met[kind] = (met[kind] ?? 0) + Number(is);
    editor.destroy();
  }
  for (const [name, count] of Object.entries(met)) expect(count, name).toBeGreaterThan(20);
});
