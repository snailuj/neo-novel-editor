// Rewriting [[links]] in a page's or chapter's HTML, for a rename. A link is found as the
// window finds it (wiki/links.ts): in each paragraph's text, inline code masked, by the
// grammar in librarian/links.ts. Only the link's target is replaced, and the words after
// its pipe where the caller asks; its anchor, spacing and any markup stay byte for byte. Paragraphs of class wiki-code are
// fenced code (wiki/convert.ts), so they are left alone. A target that markup splits
// (`[[<b>Old</b>]]`) cannot be replaced without unbalancing the tags, so it is counted and
// left. Pure: the caller says which targets resolve to the renamed page.
import { ENTITIES, escapeHtml, isHtmlNote, noteBlocks } from '../../librarian/html-note.ts';
import { maskCodeSpans, WIKILINK } from '../../librarian/links.ts';
import type { Reword } from '../../librarian/note-address.ts';

const ENTITY = /^&(#x[0-9a-f]+|#\d+|[a-z]+);/i;
const PARAGRAPH = /<p(\s[^>]*)?>([\s\S]*?)<\/p>/gi;
const CODE_CLASS = /\bclass\s*=\s*(?:"[^"]*\bwiki-code\b[^"]*"|'[^']*\bwiki-code\b[^']*')/i;

/** Given a link's target, the title it should now carry, or null to leave the link. */
export type Retarget = (target: string) => string | null;

/** The text of a paragraph's inner HTML, and for each UTF-16 unit of it where it sits in the HTML. */
export function textUnits(inner: string): { text: string; start: number[]; end: number[] } {
  let text = '';
  const start: number[] = [];
  const end: number[] = [];
  for (let i = 0; i < inner.length;) {
    if (inner[i] === '<') {
      const close = inner.indexOf('>', i);
      if (close >= 0) { i = close + 1; continue; }
    }
    let decoded = inner[i]!;
    let width = 1;
    if (inner[i] === '&') {
      const m = ENTITY.exec(inner.slice(i, i + 12));
      const name = m?.[1];
      if (m && name) {
        let value: string | undefined;
        if (name[0] === '#') {
          const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
          if (Number.isFinite(code) && code <= 0x10ffff) value = String.fromCodePoint(code);
        } else {
          value = ENTITIES[name.toLowerCase()];
        }
        if (value !== undefined) { decoded = value; width = m[0].length; }
      }
    }
    for (let u = 0; u < decoded.length; u++) { start.push(i); end.push(i + width); }
    text += decoded;
    i += width;
  }
  return { text, start, end };
}

interface Found {
  pIdx: number;
  /** Where the paragraph's inner HTML begins in the file. */
  innerAt: number;
  inner: string;
  units: ReturnType<typeof textUnits>;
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
function wordsOf(m: RegExpExecArray, inner: string, units: ReturnType<typeof textUnits>, reword: Reword): Found['words'] {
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
    const units = textUnits(inner);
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

export function rewriteHtml(html: string, retarget: Retarget, reword: Reword | null = null): Rewritten {
  const splices: { at: number; to: number; with: string }[] = [];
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
  let out = html;
  for (const s of splices.reverse()) out = out.slice(0, s.at) + s.with + out.slice(s.to);
  return { html: out, rewritten, skipped };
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
