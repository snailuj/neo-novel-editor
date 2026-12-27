// An HTML note read for making a book of it: its words in order, as headings, paragraph
// lines, callouts, scene breaks and the things a book cannot hold. Where the sections
// fall is page.ts's job, and what a chapter's HTML looks like is draft.ts's. Pure.
import { attr, decode, ENTITIES, markup, textOf, type Markup } from '../../librarian/html-note.ts';
import { WIKILINK } from '../../librarian/links.ts';
import { typedMarks } from '../../librarian/typed-marks.ts';
import { itemNumbers } from './numbers.ts';

/** A stretch of words that share their formatting. */
export interface Run {
  text: string;
  /** The book's inline tags round it, outermost first. */
  tags: string[];
  /** An entity this reader does not know: written back as it stands, so a browser still reads it. */
  raw?: true;
  code?: true;
  /** A checkbox drawn as a character. */
  box?: true;
  /** Which <a href> the words are in, counted from 1. */
  link?: number;
  /** The id a link within the page leads to. */
  back?: string;
  /** Which <sup> the words are in, counted from 1. */
  raised?: number;
  /** The id a footnote's number leads to; `text` is the number. */
  ref?: string;
}

export interface Refusal { why: 'table' | 'picture' | 'mark' | 'unknown'; what: string }

interface Placed {
  /** Where it starts in the file. */
  at: number;
  /** The ids of the blocks it is in, outermost first. */
  ids: string[];
}
export type Heading = Placed & { t: 'heading'; end: number; level: number; runs: Run[]; links: number; bad: Refusal[] };
export type Line = Placed & { t: 'line'; runs: Run[]; links: number; marker: string };
export type Callout = Placed & { t: 'callout'; lines: Run[][]; links: number };
export type Unit = Heading | Line | Callout
  /** `runs` are the words that said it, '' for a <hr>: inside a footnote they are still words. */
  | (Placed & { t: 'break'; runs: Run[] })
  /** An outermost list starts. */
  | (Placed & { t: 'list' })
  | (Placed & { t: 'bad'; bad: Refusal });

interface Open { tag: string; id: string; callout: boolean; /** what a browser numbers an item with, "3.", or '' outside a numbered list */ number: string; marked: boolean; box: string }

interface Walk {
  html: string;
  numbers: ReadonlyMap<number, string>;
  units: Unit[];
  stack: Open[];
  /** The formatting tags open, by their own names. */
  formats: string[];
  runs: Run[];
  lineAt: number;
  heading: Heading | null;
  callout: Callout | null;
  link: { n: number; href: string } | null;
  links: number;
  sups: number;
  code: number;
  /** Past the head. */
  body: boolean;
  /** Everything before this offset has been read. */
  from: number;
}

const FORMATS: Readonly<Record<string, string>> = { em: 'i', i: 'i', strong: 'b', b: 'b', u: 'u', s: 's', strike: 's', del: 's', sub: 'sub', sup: 'sup' };
/** A browser does not carry these on into the next block when their end tag is missing. */
const CLOSED_BY_BLOCKS = new Set(['del', 'sub', 'sup']);
const HEAD = new Set(['html', 'head', 'body', 'meta', 'link', 'base']);
const KNOWN = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'hr', 'br', 'pre', 'code', 'div', 'section',
  'article', 'a', 'em', 'i', 'strong', 'b', 'u', 's', 'strike', 'del', 'sub', 'sup', 'span', 'mark', 'small', 'input']);
const PICTURES = new Set(['img', 'picture', 'svg', 'video', 'audio', 'iframe', 'object', 'canvas']);
const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'hr', 'pre', 'div', 'section', 'article',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'dl', 'dt', 'dd', 'header', 'footer', 'nav', 'main', 'aside', 'figure',
  'figcaption', 'details', 'summary', 'address', 'form', 'fieldset', 'legend', 'hgroup', 'center', 'menu', 'dialog', 'search']);
/** A heading inside one of these still starts a section; inside anything else it is words of that block. */
const WRAPPERS = new Set(['div', 'section', 'article']);
/** A paragraph that says only one of these is a scene break, as <hr> is. */
const BREAKS = new Set(['***', '* * *', '---', '#']);
const HEADING = /^h[1-6]$/;
const REF = /<sup\b(?:[^>"']|"[^"]*"|'[^']*')*>\s*<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>\s*([^<]*?)\s*<\/a\s*>\s*<\/sup\s*>/iy;
const NUMBER = /^\[?(?:\d+|\*+|[†‡§¶])\]?$/;
const ENTITY = /(&[a-z][a-z0-9]*;)/i;

/** Only what a browser folds: a no-break space is a character. */
const blank = (text: string) => !/[^ \t\n\r\f]/.test(text);

export const plain = (runs: readonly Run[]): string => runs.map((r) => r.text).join('');

const isList = (o: Open) => o.tag === 'ul' || o.tag === 'ol';
const inPre = (w: Walk) => w.stack.some((o) => o.tag === 'pre');
const idsOf = (stack: readonly Open[]) => stack.map((o) => o.id).filter(Boolean);

// ---- words --------------------------------------------------------------------------------

function put(w: Walk, run: Omit<Run, 'tags'> & { tags?: string[] }, at: number): void {
  if (!w.runs.length) w.lineAt = at;
  const tags = run.tags ?? [...new Set(w.formats.map((name) => FORMATS[name]!))];
  const link = w.link?.href ? { link: w.link.n, ...(w.link.href.startsWith('#') && { back: w.link.href.slice(1) }) } : {};
  const raised = tags.includes('sup') ? { raised: w.sups } : {};
  w.runs.push({ ...link, ...raised, ...(w.code || inPre(w) ? { code: true as const } : {}), ...run, tags });
}

function putWords(w: Walk, words: string, at: number): void {
  for (const piece of words.split(ENTITY)) {
    if (!piece) continue;
    const unknown = ENTITY.test(piece) && !Object.hasOwn(ENTITIES, piece.slice(1, -1).toLowerCase());
    put(w, unknown ? { text: piece, raw: true } : { text: decode(piece) }, at);
  }
}

/** The words up to the next tag. In a <pre> each line is a line of its own. */
function readText(w: Walk, to: number): void {
  if (to <= w.from) return;
  const words = w.html.slice(w.from, to);
  if (!blank(words)) w.body = true;
  else if (!w.runs.length && !inPre(w)) return;
  if (!inPre(w)) return putWords(w, words, w.from);
  words.split('\n').forEach((line, i) => {
    if (i) lineBreak(w);
    if (line) putWords(w, line, w.from);
  });
}

/** White space as a browser shows it: one space for any run, none at either end. A no-break space is a character. */
export function fold(runs: readonly Run[]): Run[] {
  const out: Run[] = [];
  let spaced = true;
  for (const run of runs) {
    const text: string = run.ref === undefined ? run.text.replace(/[ \t\n\r\f]+/g, ' ').replace(spaced ? /^ / : /(?!)/, '') : run.text;
    if (!text) continue;
    spaced = text.endsWith(' ');
    out.push({ ...run, text });
  }
  for (let last = out.at(-1); last && last.ref === undefined && last.text.endsWith(' '); last = out.at(-1)) {
    last.text = last.text.slice(0, -1);
    if (!last.text) out.pop();
  }
  return out;
}

/** The runs without the characters in `cut`, offsets being into the runs' words. */
export function without(runs: readonly Run[], cut: ReadonlySet<number>): Run[] {
  let at = 0;
  return runs.map((run) => {
    const from = at;
    at += run.text.length;
    return { ...run, text: run.text.split('').filter((_, i) => !cut.has(from + i)).join('') };
  });
}

/** A typed [[Name]] leaves Name, and [[Name|words]] leaves words. */
function unlink(runs: Run[]): { runs: Run[]; links: number } {
  // brackets in code are not a link's
  const words = runs.map((r) => (r.code ? r.text.replace(/[[\]]/g, '_') : r.text)).join('');
  const cut = new Set<number>();
  let links = 0;
  for (const m of words.matchAll(WIKILINK)) {
    if (m.groups!['embed']) continue;
    const shown = m.groups!['display']?.replace(/^\\?\|/, '');
    const end = m.index + m[0].length - 2;
    const from = shown?.trim() ? end - shown.length : m.index + 2;
    const to = shown === undefined || shown.trim() ? end : end - m.groups!['display']!.length;
    for (let i = m.index; i < m.index + m[0].length; i++) if (i < from || i >= to) cut.add(i);
    links++;
  }
  return links ? { runs: fold(without(runs, cut)), links } : { runs, links };
}

/** The line gathered so far, as it goes in a book, and how many links it held. One of no-break spaces alone is empty. */
function take(w: Walk): { runs: Run[]; links: number } {
  const { runs, links } = unlink(fold(w.runs));
  w.runs = [];
  if (!/[^ \u00a0]/.test(plain(runs))) return { runs: [], links };
  return { runs, links: links + new Set(runs.flatMap((r) => r.link ?? [])).size };
}

/** An item's first line carries its bullet, number or box. */
function marker(w: Walk): string {
  const at = w.stack.findLastIndex((o) => o.tag === 'li');
  const item = w.stack[at];
  if (!item || item.marked) return '';
  item.marked = true;
  const lists = w.stack.slice(0, at).filter(isList);
  if (item.number) return `${item.number} ${item.box && `${item.box} `}`;
  return `${item.box || (lists.length > 1 ? '\u25e6' : '\u2022')} `;
}

function flush(w: Walk): void {
  const { runs, links } = take(w);
  if (!runs.length) return;
  if (w.callout) {
    w.callout.lines.push(runs);
    w.callout.links += links;
    return;
  }
  const mark = marker(w);
  if (!mark && BREAKS.has(plain(runs))) w.units.push({ t: 'break', at: w.lineAt, ids: idsOf(w.stack), runs });
  else w.units.push({ t: 'line', at: w.lineAt, ids: idsOf(w.stack), runs, links, marker: mark });
}

function refuse(w: Walk, at: number, bad: Refusal, id = ''): void {
  if (w.heading) w.heading.bad.push(bad);
  else w.units.push({ t: 'bad', at, ids: [...idsOf(w.stack), ...(id ? [id] : [])], bad });
}

function closeHeading(w: Walk, at: number): void {
  const heading = w.heading!;
  w.heading = null;
  const { runs, links } = take(w);
  const open = w.stack.findLastIndex((o) => HEADING.test(o.tag));
  if (open !== -1) w.stack.length = open;
  // a heading with no words starts nothing; what it held is still on the page
  if (runs.length) w.units.push({ ...heading, end: at, runs, links });
  else heading.bad.forEach((bad) => refuse(w, heading.at, bad));
}

function endLine(w: Walk, at: number): void {
  if (w.heading) closeHeading(w, at);
  else flush(w);
}

function lineBreak(w: Walk): void {
  if (w.heading) put(w, { text: ' ' }, w.from);
  else flush(w);
}

// ---- elements -----------------------------------------------------------------------------

/** A block element ends the paragraph before it, and an item the item before it. */
function settle(w: Walk, tag: string): void {
  w.formats = w.formats.filter((name) => !CLOSED_BY_BLOCKS.has(name));
  if (w.stack.at(-1)?.tag === 'p') w.stack.pop();
  if (tag !== 'li') return;
  const at = w.stack.findLastIndex((o) => o.tag === 'li' || isList(o));
  if (w.stack[at]?.tag === 'li') w.stack.length = at;
}

function opened(w: Walk, m: Markup): Open {
  return {
    tag: m.tag, id: attr(m.attrs, 'id') ?? '', callout: m.tag === 'blockquote' && attr(m.attrs, 'data-callout') !== null,
    number: w.numbers.get(m.at) ?? '', marked: false, box: '',
  };
}

function openBlock(w: Walk, m: Markup): void {
  endLine(w, m.at);
  settle(w, m.tag);
  if (m.tag === 'hr') {
    if (!w.callout) w.units.push({ t: 'break', at: m.at, ids: idsOf(w.stack), runs: [] });
    return;
  }
  const open = opened(w, m);
  if (isList(open) && !w.stack.some(isList) && !w.callout) w.units.push({ t: 'list', at: m.at, ids: idsOf(w.stack) });
  if (HEADING.test(m.tag) && !w.callout && w.stack.every((o) => WRAPPERS.has(o.tag))) {
    w.heading = { t: 'heading', at: m.at, end: m.at, level: Number(m.tag[1]), ids: [...idsOf(w.stack), ...(open.id ? [open.id] : [])], runs: [], links: 0, bad: [] };
  }
  w.stack.push(open);
  if (open.callout) w.callout ??= { t: 'callout', at: m.at, ids: idsOf(w.stack), lines: [], links: 0 };
}

function closeBlock(w: Walk, m: Markup): void {
  endLine(w, m.at);
  settle(w, '');
  const at = w.stack.findLastIndex((o) => o.tag === m.tag);
  if (at !== -1) w.stack.length = at;
  if (!w.callout || w.stack.some((o) => o.callout)) return;
  if (w.callout.lines.length) w.units.push(w.callout);
  w.callout = null;
}

function close(w: Walk, m: Markup): void {
  if (m.tag === 'a') w.link = null;
  if (m.tag === 'code') w.code = Math.max(0, w.code - 1);
  const format = w.formats.lastIndexOf(m.tag);
  if (format !== -1) w.formats.splice(format, 1);
  if (BLOCKS.has(m.tag)) closeBlock(w, m);
}

function checkbox(w: Walk, m: Markup): void {
  if (attr(m.attrs, 'type')?.toLowerCase() !== 'checkbox') return refuse(w, m.at, { why: 'unknown', what: m.tag });
  const box = /(?:^|\s)checked(?=[\s=/]|$)/i.test(m.attrs.replace(/"[^"]*"|'[^']*'/g, '""')) ? '\u2611' : '\u2610';
  const item = w.stack.findLast((o) => o.tag === 'li');
  if (item && !item.marked && !w.callout && !w.heading && blank(plain(w.runs))) item.box = box;
  else put(w, { text: box, box: true }, m.at);
}

/** <sup><a href="#id">1</a></sup>, read whole; false when this <sup> is something else. */
function footnoteNumber(w: Walk, m: Markup): boolean {
  REF.lastIndex = m.at;
  const found = REF.exec(w.html);
  const href = found && attr(found[1]!, 'href');
  const number = found ? decode(found[2]!) : '';
  if (!href?.startsWith('#') || !NUMBER.test(number)) return false;
  if (!w.formats.includes('sup')) w.sups++;
  const tags = [...new Set([...w.formats.map((name) => FORMATS[name]!), 'sup'])];
  put(w, { text: number, tags, ref: href.slice(1) }, m.at);
  w.from = m.at + found![0].length;
  return true;
}

function unfit(tag: string): Refusal | null {
  if (PICTURES.has(tag)) return { why: 'picture', what: tag };
  if (tag === 'table') return { why: 'table', what: tag };
  return KNOWN.has(tag) ? null : { why: 'unknown', what: tag };
}

function open(w: Walk, m: Markup): void {
  w.body = true;
  const bad = unfit(m.tag);
  if (bad) refuse(w, m.at, bad, attr(m.attrs, 'id') ?? '');
  if (m.tag === 'br') return lineBreak(w);
  if (m.tag === 'input') return checkbox(w, m);
  if (m.tag === 'sup' && footnoteNumber(w, m)) return;
  if (m.tag === 'sup' && !w.formats.includes('sup')) w.sups++;
  if (m.tag in FORMATS) w.formats.push(m.tag);
  if (m.tag === 'a') w.link = { n: ++w.links, href: attr(m.attrs, 'href') ?? '' };
  if (m.tag === 'code') w.code++;
  if (BLOCKS.has(m.tag)) openBlock(w, m);
}

function element(w: Walk, m: Markup): void {
  // a comment or a doctype
  if (!m.tag) return;
  if (m.silent) {
    // in the body it is something a book cannot hold; the head's are the page's own
    if (w.body) refuse(w, m.at, { why: 'unknown', what: m.tag });
  } else if (HEAD.has(m.tag)) w.body ||= m.tag === 'body';
  else if (m.closes) close(w, m);
  else open(w, m);
}

/** Each typed mark, on the heading it stands in or as a thing of its own where it is. */
function addMarks(w: Walk): void {
  for (const mark of typedMarks(w.html)) {
    const bad: Refusal = { why: 'mark', what: mark.kind };
    const heading = w.units.find((u): u is Heading => u.t === 'heading' && u.at <= mark.start && mark.start < u.end);
    if (heading) heading.bad.push(bad);
    else {
      const around = w.units.findLast((u) => (u.t === 'line' || u.t === 'callout') && u.at <= mark.start);
      w.units.push({ t: 'bad', at: mark.start, ids: around?.ids ?? [], bad });
    }
  }
}

export function readSource(html: string): Unit[] {
  const w: Walk = {
    html, numbers: itemNumbers(html), units: [], stack: [], formats: [], runs: [], lineAt: 0, heading: null, callout: null,
    link: null, links: 0, sups: 0, code: 0, body: false, from: 0,
  };
  for (const m of markup(html)) {
    // inside a footnote's number, already read
    if (m.at < w.from) continue;
    readText(w, m.at);
    w.from = m.end;
    element(w, m);
  }
  readText(w, html.length);
  endLine(w, html.length);
  if (w.callout?.lines.length) w.units.push(w.callout);
  addMarks(w);
  // stable: things pushed late, a callout when it closes, go back to where they start
  return w.units.sort((a, b) => a.at - b.at);
}

/** The words of the page's <title>, or '' for none. */
export function titleOf(html: string): string {
  for (const m of markup(html)) {
    // a drawing's <title> names the drawing
    if (m.tag === 'svg') break;
    if (m.tag === 'title') return textOf(html.slice(m.at, m.end)).replace(/[ \t\n\r\f]+/g, ' ').trim();
  }
  return '';
}
