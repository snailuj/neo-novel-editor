// Rewriting [[links]] in a page's or chapter's HTML, for a rename. A link is found as the
// window finds it (wiki/links.ts): in each paragraph's text, inline code masked, by the
// grammar in librarian/links.ts. Only the link's target is replaced, and the words after
// its pipe where the caller asks; its anchor, spacing and any markup stay byte for byte. Paragraphs of class wiki-code are
// fenced code (wiki/convert.ts), so they are left alone. A target that markup splits
// (`[[<b>Old</b>]]`) cannot be replaced without unbalancing the tags, so it is counted and
// left. Pure: the caller says which targets resolve to the renamed page.
import { escapeAttr, escapeHtml, hrefTo, isHtmlNote, noteBlocks, propertyTags, textOf, unitsOf, type Units } from '../../librarian/html-note.ts';
import { key, maskCodeSpans, WIKILINK } from '../../librarian/links.ts';
import { readdress, rewordLinks, type Reword } from '../../librarian/note-address.ts';
import { stuckBy } from '../../librarian/relink-html.ts';
import { parseCell } from '../../note-editor/model.ts';
import { plainName } from '../../note-editor/names.ts';
import { WIKI } from '../../note-editor/wiki.ts';
import { locate, type Anchor } from '../marks/anchor.ts';
import { nameIn } from '../names/facts.ts';
import { askedName } from './file-name.ts';
import { titleOf } from './identity.ts';

const PARAGRAPH = /<p(\s[^>]*)?>([\s\S]*?)<\/p>/gi;
const CODE_CLASS = /\bclass\s*=\s*(?:"[^"]*\bwiki-code\b[^"]*"|'[^']*\bwiki-code\b[^']*')/i;

/** Given a link's target, the title it should now carry, or null to leave the link. */
export type Retarget = (target: string) => string | null;

interface Found {
  pIdx: number;
  /** Where the paragraph's inner HTML begins in the file. */
  innerAt: number;
  inner: string;
  units: Units;
  /** The link in the paragraph's text. */
  off: number;
  len: number;
  /** The target's range in the paragraph's text, and its title now. */
  from: number;
  to: number;
  title: string;
  /** The words after the pipe that change too: their range in the paragraph's text, and what they become. */
  words: { from: number; to: number; now: string } | null;
}

/** Every <p> of a page or chapter, and every block of an ordinary HTML note. */
function paragraphsOf(html: string): { innerAt: number; inner: string; code: boolean }[] {
  if (isHtmlNote(html)) return noteBlocks(html).map((b) => ({ innerAt: b.start, inner: b.inner, code: b.kind === 'code' }));
  return [...html.matchAll(PARAGRAPH)].map((p) => ({ innerAt: p.index + p[0].indexOf('>') + 1, inner: p[2]!, code: CODE_CLASS.test(p[1] ?? '') }));
}

const inCode = (before: string) => (before.match(/<code\b/gi)?.length ?? 0) > (before.match(/<\/code\s*>/gi)?.length ?? 0);

/** The words of a typed link that `reword` changes; null for an embed, a link with no words of its own, one in <code>, or markup among its words. */
function wordsOf(m: RegExpExecArray, inner: string, units: Found['units'], reword: Reword): Found['words'] {
  const display = m.indices!.groups!['display'];
  if (!display || m.groups!['embed'] || inCode(inner.slice(0, units.start[m.index]))) return null;
  const from = units.text.indexOf('|', display[0]) + 1;
  const to = display[1];
  if (inner.slice(units.end[from - 1], units.start[to]).includes('<')) return null;
  const now = reword(units.text.slice(from, to));
  return now === null ? null : { from, to, now };
}

function* found(html: string, retarget: Retarget, reword: Reword | null): Generator<Found> {
  const pattern = new RegExp(WIKILINK.source, 'gud');
  let pIdx = -1;
  for (const { innerAt, inner, code } of paragraphsOf(html)) {
    pIdx++;
    if (code) continue;
    if (!inner.includes('[[')) continue;
    const units = unitsOf(inner);
    for (const m of maskCodeSpans(units.text).matchAll(pattern)) {
      const range = m.indices?.groups?.['target'];
      if (!range) continue;
      const title = retarget(m.groups!['target']!.trim());
      if (title === null) continue;
      const words = reword && wordsOf(m, inner, units, reword);
      if (!words && title === units.text.slice(range[0], range[1])) continue;
      yield { pIdx, innerAt, inner, units, off: m.index, len: m[0].length, from: range[0], to: range[1], title, words };
    }
  }
}

export interface Rewritten {
  html: string;
  rewritten: number;
  /** Links that resolve to the page but could not be rewritten safely. */
  skipped: number;
}

interface Splice { at: number; to: number; with: string }

/** A text with each piece put in its place; the pieces come in order. */
const spliced = (html: string, splices: Splice[]): string => splices.reduceRight((out, s) => out.slice(0, s.at) + s.with + out.slice(s.to), html);

export function rewriteHtml(html: string, retarget: Retarget, reword: Reword | null = null): Rewritten {
  const splices: Splice[] = [];
  let rewritten = 0;
  let skipped = 0;
  for (const f of found(html, retarget, reword)) {
    const a = f.units.start[f.from]!;
    const b = f.units.end[f.to - 1]!;
    if (f.to <= f.from || f.inner.slice(a, b).includes('<')) { skipped++; continue; }
    rewritten++;
    if (f.title !== f.units.text.slice(f.from, f.to)) splices.push({ at: f.innerAt + a, to: f.innerAt + b, with: escapeHtml(f.title) });
    if (f.words) splices.push({ at: f.innerAt + f.units.start[f.words.from]!, to: f.innerAt + f.units.end[f.words.to - 1]!, with: escapeHtml(f.words.now) });
  }
  return { html: spliced(html, splices), rewritten, skipped };
}

/** Links to the title `was` go to `is`. */
export function retargeting(was: string, is: string): Retarget {
  const wanted = key(was);
  return (target) => (key(target) === wanted ? is : null);
}

/**
 * The words of links under a rename from the title `was` to `is`: the title becomes the new
 * one, its short name the new short name. A title that is its own short name is read as the
 * short name, which is what the [ list shows.
 */
export function rewording(was: string, is: string): Reword {
  const nfc = (s: string) => s.normalize('NFC');
  return (words) => {
    const shown = nfc(words);
    const now = shown === nfc(plainName(was)) ? plainName(is) : shown === nfc(was) ? is : null;
    return now === null || nfc(now) === shown ? null : now;
  };
}

/** `reword`, but for words among those `quotes` have: a comment is found by its quote, which no rename rewrites. */
export const sparing = (reword: Reword, quotes: readonly string[]): Reword => (words) => (
  quotes.some((quote) => quote.includes(words) || words.includes(quote)) ? null : reword(words));

/** One file's links to a renamed page changed: a note's words and addresses for it, then the [[links]] `retarget` answers for. */
export function relink(rel: string, html: string, r: { id: string; newId: string; retarget: Retarget | null; reword: Reword | null }): Rewritten {
  const note = isHtmlNote(html);
  // the move did the renamed note's links to itself, words and addresses in one write, so none here has the old address
  const worded = note && r.reword ? rewordLinks(rel, html, r.id, r.reword) : { html, changed: 0 };
  const byAddress = note ? readdress(rel, worded.html, r.id, r.newId) : worded;
  const out = r.retarget && html.includes('[[') ? rewriteHtml(byAddress.html, r.retarget, r.reword) : { html: byAddress.html, rewritten: 0, skipped: 0 };
  // a reworded link is one of those readdressed
  return { ...out, rewritten: out.rewritten + byAddress.changed };
}

type Leads = (target: string) => boolean;

/** A block's text as the index looks for typed links in it: a break in a line is a space, and what is code or in a link is a break, which no name crosses. */
function open(inner: string, units: Units): string {
  const hidden = [...inner.matchAll(/<(a|code)\b[\s\S]*?(?:<\/\1\s*>|$)/gi)];
  const text = units.text.replace(/[\s\S]/g, (letter, i: number) => {
    if (hidden.some((h) => units.start[i]! > h.index && units.start[i]! < h.index + h[0].length)) return '\n';
    return /[\t\r\n\f]/.test(letter) ? ' ' : letter;
  });
  return maskCodeSpans(text);
}

/** The typed links of a block that a name can be read from. */
const typedIn = (inner: string, units: Units): RegExpExecArray[] => [...open(inner, units).matchAll(new RegExp(WIKILINK.source, 'gud'))].filter((m) => !m[0].includes('\n'));

/** Whether the reader is shown a link where one is typed, by where it starts and ends: in an ordinary note as its editor reads it, an embed by what is in its brackets, and on a page of NEO's own where it is on one line. */
function showing(inner: string, note: boolean): (at: number, end: number) => boolean {
  if (!note) return (at, end) => !inner.slice(at, end).includes('\n');
  const shown = new Map(parseCell(inner.replaceAll('![[', ' [[')).elements.filter((e) => e.tag === WIKI).map((e) => [e.from, e.to]));
  return (at, end) => shown.get(at) === end;
}

/**
 * What leads one typed link to the page `to`, or null where markup stands in the way. In an ordinary
 * note it becomes an <a> round the words it showed, their bytes as they were and any space at their
 * ends outside it. An embed stays one, and so does a link on one of NEO's own pages stay typed, for a
 * rename follows no address there: its words go behind a pipe where it had none.
 */
function led(rel: string, inner: string, units: Units, m: RegExpExecArray, to: string, note: boolean): Splice[] | null {
  const { target, anchor, display } = m.indices!.groups!;
  const [at, shut, end] = [units.start[m.index]!, units.start[m.index + m[0].length - 2]!, units.end[m.index + m[0].length - 1]!];
  const [from, past] = [units.start[target![0]]!, units.end[target![1] - 1]!];
  const title = escapeHtml(titleOf(to));
  if (m.groups!['embed']) return inner.slice(from, past).includes('<') ? null : [{ at: from, to: past, with: title }];
  const piped = !!m.groups!['display']?.replace(/^\\?\|/, '').trim();
  const bare = display ? units.start[display[0]]! : shut;
  const start = units.end[piped ? units.text.indexOf('|', display![0]) : m.index + 1]!;
  const [, before, words, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner.slice(start, piped ? shut : bare))!;
  const [first, last] = [start + before!.length, start + before!.length + words!.length];
  // one whose words are a space alone shows no words to keep
  if (note && display && !piped) return null;
  // the editor takes a name with formatting in it, or one more "[[", for text
  if (words!.includes(piped ? '[[' : '<') || stuckBy(inner, at, end, first, words!)) return null;
  const heading = anchor ? units.text.slice(...anchor).trim() : '';
  if (note) return [{ at, to: first, with: `${before}<a href="${escapeAttr(hrefTo(rel, to, heading))}">` }, { at: last, to: end, with: `</a>${after}` }];
  return piped ? [{ at: from, to: past, with: title }] : [{ at: from, to: from, with: `${title}${escapeHtml(heading)}|` }, { at: bare, to: shut, with: '' }];
}

/** Leads typed links to the page `to`; what each shows stays. One in code or in another link is words. */
function pointTyped(rel: string, html: string, leads: Leads, to: string): Rewritten {
  const note = isHtmlNote(html);
  const splices: Splice[] = [];
  let rewritten = 0;
  let skipped = 0;
  for (const { innerAt, inner, code } of paragraphsOf(html)) {
    if (code) continue;
    const units = unitsOf(inner);
    const waiting = typedIn(inner, units).filter((m) => leads(units.text.slice(...m.indices!.groups!['target']!)));
    if (!waiting.length) continue;
    const shows = showing(inner, note);
    for (const m of waiting) {
      const [first, last] = [m.index + m.groups!['embed']!.length, m.index + m[0].length - 1];
      const change = shows(units.start[first]!, units.end[last]!) ? led(rel, inner, units, m, to, note) : null;
      if (!change) { skipped++; continue; }
      rewritten++;
      splices.push(...change.map((s) => ({ at: innerAt + s.at, to: innerAt + s.to, with: s.with })));
    }
  }
  return { html: spliced(html, splices), rewritten, skipped };
}

/** For each place in a block's text, how many of the letters that a reader sees come before it: of a typed link those are its words, and of an embed none. Space is not counted, for it can go from inside a link to beside it. */
function seenBefore(inner: string, units: Units, note: boolean): number[] {
  const shows = showing(inner, note);
  const seen = units.text.split('').map((letter) => /\S/.test(letter));
  for (const m of typedIn(inner, units)) {
    const { target, display } = m.indices!.groups!;
    const end = m.index + m[0].length;
    if (!shows(units.start[m.index + m.groups!['embed']!.length]!, units.end[end - 1]!)) continue;
    const bar = display ? units.text.indexOf('|', display[0]) : end - 2;
    const piped = !!units.text.slice(bar + 1, end - 2).trim();
    const [from, to] = m.groups!['embed'] ? [end, end] : piped ? [bar + 1, end - 2] : [target![0], display ? display[0] : end - 2];
    seen.fill(false, m.index, from).fill(false, to, end);
  }
  let before = 0;
  return [0, ...seen.map((is) => (before += is ? 1 : 0))];
}

/** Whether a mark that has a place on both sides of a change of links, which changes no letter that a reader sees, is on other letters after it than before. */
export function strays(html: string, now: string): (anchor: Anchor) => boolean {
  const sides = [html, now].map((text) => {
    const all = paragraphsOf(text).map(({ inner }) => ({ inner, units: unitsOf(inner) }));
    return { texts: all.map(({ inner }) => textOf(inner)), before: all.map(({ inner, units }) => seenBefore(inner, units, isHtmlNote(text))) };
  });
  return (anchor) => {
    const [was, is] = sides.map(({ texts, before }) => {
      const span = locate(texts, anchor);
      return span && [span.pIdx, before[span.pIdx]![span.off], before[span.pIdx]![span.off + span.len]].join();
    });
    return !!was && !!is && was !== is;
  };
}

const CONTENT = /^((?:[^"'>]|"[^"]*"|'[^']*')*?\scontent\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s"'>]+)/i;

/** The same for the topics that the head names; they show no words. */
function pointTopics(html: string, leads: Leads, title: string): Rewritten {
  const splices: Splice[] = [];
  for (const p of propertyTags(html)) {
    if (p.name !== 'topics' || p.sub || p.to !== undefined) continue;
    const now = p.value.replace(new RegExp(WIKILINK.source, 'gu'), (link, _embed, target: string) => (leads(target) ? link.replace(target, () => title) : link));
    if (now !== p.value) splices.push({ at: p.at, to: p.end, with: html.slice(p.at, p.end).replace(CONTENT, (_, upTo: string) => `${upTo}"${escapeAttr(now)}"`) });
  }
  return { html: spliced(html, splices), rewritten: splices.length, skipped: 0 };
}

interface Pointing {
  name: string;
  /** The addresses the note has for that name. */
  paths: readonly string[];
  /** The page they are to lead to. */
  to: string;
}

/**
 * Links of the note at `rel` that wait for a name, typed or by address, led to a page. What each
 * shows stays. Where that would put one of the marks `anchors` on other words than it is on
 * (`strays`), the note is left: a mark is found by its quote and the text beside it.
 */
export function point(rel: string, html: string, { name, paths, to }: Pointing, anchors: readonly Anchor[] = []): Rewritten & { strays: boolean } {
  const wanted = key(name);
  const leads: Leads = (target) => key(askedName(nameIn(target))) === wanted;
  const typed = pointTyped(rel, html, leads, to);
  if (typed.rewritten && anchors.some(strays(html, typed.html))) return { html, rewritten: 0, skipped: typed.rewritten + typed.skipped, strays: true };
  const topics = pointTopics(typed.html, leads, titleOf(to));
  let [out, rewritten] = [topics.html, typed.rewritten + topics.rewritten];
  for (const path of paths) {
    const now = readdress(rel, out, path, to);
    out = now.html;
    rewritten += now.changed;
  }
  return { html: out, rewritten, skipped: typed.skipped, strays: false };
}

/** One link to change through the window's `replace`: the paragraph, the link's range in its text, what it reads and what it should. */
export interface WindowEdit {
  pIdx: number;
  off: number;
  len: number;
  expected: string;
  replacement: string;
}

/** The same rewrite as window edits, in file order. A target that markup splits is included: `replace` works on text. */
export function editsFor(html: string, retarget: Retarget, reword: Reword | null = null): WindowEdit[] {
  const edits: WindowEdit[] = [];
  for (const f of found(html, retarget, reword)) {
    const expected = f.units.text.slice(f.off, f.off + f.len);
    const rest = (from: number) => f.units.text.slice(from, f.off + f.len);
    const tail = f.words ? f.units.text.slice(f.to, f.words.from) + f.words.now + rest(f.words.to) : rest(f.to);
    const replacement = f.units.text.slice(f.off, f.from) + f.title + tail;
    edits.push({ pIdx: f.pIdx, off: f.off, len: f.len, expected, replacement });
  }
  return edits;
}

/** Paragraph texts with edits applied, as the window would: later offsets first, so earlier ones hold. */
export function applyToText(texts: readonly string[], edits: readonly WindowEdit[]): string[] {
  const out = [...texts];
  for (const e of [...edits].reverse()) out[e.pIdx] = out[e.pIdx]!.slice(0, e.off) + e.replacement + out[e.pIdx]!.slice(e.off + e.len);
  return out;
}
