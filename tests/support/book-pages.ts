// Runs in a real browser window, bundled by tests/e2e/book-reference.spec.mjs: pages made by a
// seeded generator, and what of a page's words the book made from it holds.
import { missingWords } from '../../src/hoard/book/check.ts';
import { draftBook } from '../../src/hoard/book/draft.ts';
import { itemNumbers } from '../../src/hoard/book/numbers.ts';
import { readPage, rowsAt, type Page } from '../../src/hoard/book/page.ts';
import { misread, type Misreading } from '../../src/hoard/book/reference.ts';
import type { BookDraft } from '../../src/store/types.ts';

const note = (body: string) => `<!doctype html>\n<title>T</title>\n<body>\n${body}\n</body>\n`;
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html').body;

export const misreadOf = (body: string): Misreading | null => misread(readPage(note(body), 'x'), parse(note(body)));

/** The title a book starts with, from the page whole. */
export const titleOf = (html: string): string => readPage(html, new DOMParser().parseFromString(html, 'text/html').title || 'x').title;

/** The page's lists drawn away from NEO's own styles, for the browser to number; resolves with our numbers. */
export function showLists(body: string): string[] {
  document.getElementById('lists')?.remove();
  const host = document.body.appendChild(document.createElement('div'));
  host.id = 'lists';
  host.attachShadow({ mode: 'open' }).innerHTML = `<style>:host { all: initial }</style>${body}`;
  return [...itemNumbers(body)].sort(([a], [b]) => a - b).map(([, number]) => number);
}

/** Numbered lists in lists, with every attribute that counts and values a browser drops. */
export function randomLists(seed: number): string {
  const r = random(seed);
  const value = () => r.one(['1', '3', '0', '-2', '26', '27', '702', '703', '1994', '3999', '4000', ' +8x', 'x', '', '2147483648', '1.5']);
  const type = () => r.one(['', '', ` type="${r.one(['a', 'A', 'i', 'I', '1', 'x'])}"`]);
  const list = (depth: number): string => {
    const tag = r.one(['ol', 'ol', 'ol', 'ul']);
    const attrs = tag === 'ul' ? '' : r.one(['', ` start="${value()}"`]) + r.one(['', '', ' reversed']) + type() + r.one(['', ' title="start=9"']);
    const item = () => `<li${tag === 'ul' ? '' : r.one(['', '', ` value="${value()}"`]) + type()}>x${depth < 3 && r.next() < 0.3 ? list(depth + 1) : ''}${r.one(['</li>', ''])}`;
    return `<${tag}${attrs}>${item()}${r.some(4, item)}</${tag}>`;
  };
  return Array.from({ length: 10 }, () => list(0)).join('\n');
}

// ---- pages --------------------------------------------------------------------------------

function random(seed: number) {
  let a = seed * 7717 + 3;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { next, below, one: <T>(list: readonly T[]) => list[below(list.length)]!, some: (max: number, of: () => string, sep = '') => Array.from({ length: below(max + 1) }, of).join(sep) };
}

const INLINE = ['em', 'b', 'u', 's', 'strong', 'i', 'del', 'sub', 'sup', 'span', 'mark', 'code', 'small', 'strike'];
const SIGNS = ['&#x1F600;', '&nbsp;', '\u00a0', '&#8203;', '&amp;', '&lt;p&gt;', '&quot;', '\u2022', '***', '#', '1.', '&hellip;'];

/** Every word is "w<number>q" and stands once in the page, so a lost, doubled or moved one shows. Hostile markup only when asked for. */
export function randomPage(seed: number, hostile: boolean): string {
  const r = random(seed);
  let made = 0;
  let notes = 0;
  const word = () => `w${++made}q`;
  const footnote = () => {
    const n = r.next() < 0.6 || !notes ? ++notes : 1 + r.below(notes);
    return `${word()}<sup id="r${n}"><a title="${r.one(['', 'a>b'])}" href="#n${n}">${n}</a></sup>${r.one(['', word()])}`;
  };
  const wrapped = (depth: number) => {
    const tag = r.one(INLINE);
    return `<${tag}${r.one(['', ' class="a>b"', " data-x='\"'"])}>${inlines(depth)}</${tag}>`;
  };
  const broken: (() => string)[] = [
    () => `<!-->${word()}<!-- x -->`, () => `<!-- x --!>${word()}`, () => `<b class="x"">${word()}</b> 6" tall`, () => `${word()}</br>${word()}`,
    () => `It&#146;s ${word()}`, () => `caf&eacute x`, () => `caf&eacute;`, () => `<title>${word()}</title>`, () => `<b title="see id=n${1 + r.below(notes + 1)}">${word()}</b>`,
    () => `<p title="see id=n${1 + r.below(notes + 1)}">${word()}</p>`, () => `<b title=it's>${word()}</b>`, () => `${word()}<?php echo "a>b" ?>${word()}`,
    () => `<script>${word()}</script>`, () => `<noscript><p>${word()}</p></noscript>`, () => `<b${word()}`, () => `</p a="x>y">${word()}`, () => `<table>${word()}<tr><td>${word()}</table>`,
    () => `<a href="#n1"><a href="#n2">${word()}</a>${word()}</a>`, () => `<select><option>${word()}</select>`, () => `&#0;${word()}`, () => `<textarea><p>${word()}</textarea>`,
  ];
  const pieces: ((depth: number) => string)[] = [
    word, word, word, footnote, wrapped, wrapped,
    () => word() + r.one(['<br>', '<br/>', '<BR >']) + word(),
    () => `[[${word()}|${word()} ${word()}]]`, () => `[[${word()}]]`,
    (depth) => `<a href="${r.one(['x.html', '#zz', 'a>b', "it's"])}" title='${r.one(['a > b', 'say "hi"', '<p>'])}'>${inlines(depth)}</a>`,
    () => `${word()}<a href="#r1">${r.one(['\u21a9', '\u21a9\ufe0e', ' ', '^', `back ${word()}`])}</a>${word()}`,
    () => ` ${r.one(SIGNS)} `, () => word() + r.one(SIGNS) + word(),
    () => `<!-- ${r.one(['<p>', '</b>', '"', '--', '<h2>'])} -->`,
    () => r.one(['\n', ' \n  ', '\r\n', '\t']),
    () => (hostile ? r.one(broken)() : `<${r.one(INLINE)}>${word()}`),
    () => (hostile ? r.one(broken)() : `${word()}</${r.one(INLINE)}>`),
  ];
  const inline = (depth: number): string => (depth > 2 ? word() : r.one(pieces)(depth));
  const inlines = (depth = 0): string => r.some(4, () => inline(depth + 1), r.one([' ', ' ', '']));
  const heading = () => {
    const level = 1 + r.below(5);
    return `<h${level}>${inlines()}</h${r.one([level, level, 1 + r.below(5)])}>`;
  };
  const within = (depth: number) => r.some(3, () => block(depth + 1));
  const blocks: ((depth: number) => string)[] = [
    heading, heading,
    (depth) => `<ul>${r.some(3, () => `<li>${r.one(['', '<input type=checkbox checked> '])}${inlines()}${r.next() < 0.4 ? block(depth + 1) : ''}${r.one(['</li>', ''])}`)}</ul>`,
    (depth) => `<ol${r.one(['', ' start="3"', ' type="a" reversed'])}>${r.some(3, () => `<li>${inlines()}${r.next() < 0.4 ? block(depth + 1) : ''}</li>`)}</ol>`,
    (depth) => `<blockquote>${within(depth)}</blockquote>`,
    (depth) => `<blockquote data-callout="note"><p class="callout-title">${word()}</p>${within(depth)}</blockquote>`,
    () => `<pre>${word()}\n${r.one(['***', word()])}\r\n\n${inlines()}</pre>`,
    (depth) => `<div>${within(depth)}</div>`,
    (depth) => `<section id="n${1 + r.below(9)}">${within(depth)}</section>`,
    () => inlines(),
    () => r.one(['<hr>', '<p>***</p>', '<p>---</p>', '<p>&nbsp;</p>', '<p></p>', '<!-- <h2>gone</h2> -->']),
    () => `<article><h${2 + r.below(2)}>${inlines()}<br>${word()}</h2></article>`,
  ];
  const paragraph = () => `<p${r.one(['', " class='x>y'", ' id=k'])}>${inlines()}${r.one(['</p>', '</p>', '</p>', ''])}`;
  const block = (depth: number): string => (depth > 2 || r.next() < 0.3 ? paragraph() : r.one(blocks)(depth));
  const body = Array.from({ length: 3 + r.below(10) }, () => block(0));
  for (let n = 1; n <= notes; n++) {
    if (r.next() < 0.15) continue;
    const back = `<a href="#r${n}">${r.one(['\u21a9', 'back', String(n)])}</a>`;
    const text = r.one([`<p id="n${n}"><sup>${n}</sup>${inlines()} ${back}</p>`, `<ol><li id="n${n}">${inlines()}${back}</li></ol>`, `<p id=n${n}>${n}${r.one(['.', ')', ''])} ${inlines()}</p>`, `<div id="n${n}"><p>[${n}] ${inlines()}</p><p>${inlines()}</p></div>`]);
    body.splice(r.below(body.length + 1), 0, text);
  }
  return (r.next() < 0.3 ? `<h1>${word()}</h1>` : '') + body.join(r.one(['\n', '\r\n', '']));
}

// ---- what the book holds ------------------------------------------------------------------

const PARTS = /^(?:P|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|DIV|SECTION|ARTICLE|HR|BR|BODY)$/;

/** An element's words; in a chapter, a flag's in its place and a footnote's in \uE00E and \uE00F. */
function wordsOf(node: Node, stickies: ReadonlyMap<string, string>): string {
  // brackets in code are no link's
  if (node.nodeType === Node.TEXT_NODE) return node.parentElement?.closest('pre, code') ? (node as Text).data.replaceAll('[[', '') : (node as Text).data;
  if (!(node instanceof HTMLElement) || /^(?:SCRIPT|STYLE)$/.test(node.nodeName)) return '';
  if (node.matches('.ph-mark')) return `\n${stickies.get(node.dataset['sid']!)}\n`;
  if (node.matches('.fn')) return `\uE00E${node.dataset['note']}\uE00F`;
  const inner = [...node.childNodes].map((child) => wordsOf(child, stickies)).join('');
  return PARTS.test(node.nodeName) ? `\n${inner}\n` : inner;
}

const tokens = (text: string): string[] => text.match(/w\d+q/g) ?? [];
/** Words with nothing between them. */
const joins = (text: string) => new Set([...text.matchAll(/w\d+q(?=(w\d+q))/g)].map((m) => m[0] + m[1]));

/** What the book of a page's rows does to its words, or null for nothing. */
function harm(page: Page, body: HTMLElement, draft: BookDraft): string | null {
  const stickies = new Map(draft.stickies.map((s) => [s.id, s.text]));
  const book = [page.ownHeading ?? '', ...draft.meta.chapterOrder.map((id) => {
    const el = document.createElement('div');
    el.innerHTML = draft.chapters[id]!;
    return `${draft.meta.chapterTitles[id] ?? ''}\n${wordsOf(el, stickies)}`;
  })].join('\n');
  // a typed link shows its words and drops its target
  const shown = wordsOf(body, stickies).replace(/\[\[w\d+q\|/g, '[[');
  const held = tokens(book);
  const missing = tokens(shown).filter((t) => !held.includes(t));
  if (missing.length) return `lost ${missing}`;
  // two numbers may lead to one note, and each marker then holds its words
  const noted = new Set(tokens((book.match(/\uE00E[^\uE00F]*\uE00F/g) ?? []).join(' ')));
  const main = tokens(book.replace(/\uE00E[^\uE00F]*\uE00F/g, ' '));
  if (main.length !== new Set(main).size || main.some((t) => noted.has(t))) return 'doubled a word';
  // the page's own heading is held first, wherever it stands
  const own = new Set(tokens(page.ownHeading ?? ''));
  if (tokens(shown).filter((t) => !noted.has(t) && !own.has(t)).join() !== main.filter((t) => !own.has(t)).join()) return 'moved a word';
  const were = joins(shown.replace(/\[\[|\]\]/g, ''));
  const joined = [...joins(book)].filter((pair) => !were.has(pair));
  return joined.length ? `joined ${joined}` : null;
}

export interface Tried { refused: number; unfit: number; whole: number; footnotes: number; harms: string[] }

/** Each page is refused, or its book holds every word a browser shows. */
export function tryPages(from: number, count: number, hostile: boolean): Tried {
  const out: Tried = { refused: 0, unfit: 0, whole: 0, footnotes: 0, harms: [] };
  for (let seed = from; seed < from + count; seed++) {
    const html = note(randomPage(seed, hostile));
    const body = parse(html);
    const page = readPage(html, 'x');
    if (misread(page, body)) {
      out.refused++;
      continue;
    }
    for (const level of new Set([page.guess, 2, 3])) {
      const rows = rowsAt(page, level);
      if (rows.some((row) => row.refused)) {
        out.unfit++;
        continue;
      }
      const ids = rows.map((row) => row.id);
      const draft = draftBook(page, level, ids, { madeFrom: 'x' });
      const said = harm(page, body, draft) ?? (missingWords(page, level, ids, draft) && 'the check says it differs');
      if (said) out.harms.push(`seed ${seed}, level ${level}: ${said}\n${html}`);
      out.whole++;
      out.footnotes += Object.values(draft.chapters).join('').split('class="fn"').length - 1;
    }
  }
  return out;
}
