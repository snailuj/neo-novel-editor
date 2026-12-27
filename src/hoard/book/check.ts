// Whether a book holds what was picked from its page: the same words, in order, parted
// where the page parts them. It reads the raw page again in its own way and shares no reading with
// page.ts or draft.ts, so a mistake there cannot hide itself here. Only a list's numbers come from
// one place, numbers.ts, which is held against a browser instead. Pure.
import { attr, decode, ENTITIES, markup, type Markup } from '../../librarian/html-note.ts';
import { WIKILINK } from '../../librarian/links.ts';
import type { BookDraft } from '../../store/types.ts';
import { itemNumbers } from './numbers.ts';
import type { Page } from './page.ts';

export interface Difference {
  row: string | null;
  chapterId: string | null;
  /** How far into what was compared, and the two sides from there. */
  at: number;
  expected: string;
  got: string;
}

// ---- the page -----------------------------------------------------------------------------

interface Item {
  kind: 'head' | 'line' | 'break';
  level: number;
  text: string;
  ids: string[];
  /** A smaller heading or a callout: a flag's words, with no marker and no footnote. */
  flag: boolean;
  marker: string;
  /** How the line opens when it opens in a <sup>, or ''. */
  raised: string;
}

interface Open { tag: string; id: string; callout: boolean; number: string; marked: boolean; box: string }

interface Reading {
  numbers: ReadonlyMap<number, string>;
  items: Item[];
  stack: Open[];
  line: string;
  /** The level of the heading open, or 0. */
  heading: number;
  code: number;
  back: string | null;
  /** Where the <sup> that opens the line ends in it; null for none, Infinity while it is open. */
  raised: number | null;
}

const BLOCK_TAGS = /^(?:p|h[1-6]|ul|ol|li|blockquote|pre|div|section|article|table|thead|tbody|tfoot|caption|tr|td|th|dl|dt|dd|header|footer|nav|main|aside|figure|figcaption|details|summary|address|form|fieldset|legend|hgroup|center|menu|dialog|search|hr)$/;
const BREAK_WORDS = new Set(['***', '* * *', '---', '#']);
// a footnote's number, held in the words as \uE001 number \uE002 id \uE003
const ATTRS = `(?:[^>"']|"[^"]*"|'[^']*')*`;
const REF = new RegExp(`<sup\\b${ATTRS}>\\s*<a\\b(${ATTRS})>\\s*([^<]*?)\\s*</a\\s*>\\s*</sup\\s*>`, 'gi');
const NUMBER = /^\[?(?:\d+|\*+|[†‡§¶])\]?$/;
const HELD_REF = /\uE001([^\uE002]*)\uE002([^\uE003]*)\uE003/g;
const CODE_BRACKET = new RegExp(`${HELD_REF.source}|[[\\]]`, 'g');
// a link within the page, its words held between \uE006 and \uE007
const HELD_BACK = /\uE006([^\uE006\uE007]*)\uE007/g;
const ARROW = '[\\^\\u2038\\u23ce\\u2190-\\u21ff\\u2900-\\u297f\\u2b00-\\u2b11\\u2b60-\\u2bb8]';
const ARROWS = new RegExp(`^(?:[ \\u00a0]|\\ufe0e|\\ufe0f)*${ARROW}(?:[ \\u00a0]|\\ufe0e|\\ufe0f|${ARROW})*$`);

const strip = (text: string) => text.replace(/[ \t\n\r\f]+/g, '');
/** The words, one space between any two. */
const fold = (text: string) => text.replace(/[ \t\n\r\f]+/g, ' ').replace(/^ | $/g, '');

// An entity `decode` does not know stays as written in a chapter's HTML, where a browser
// still reads it. Its & is marked on both sides, so one escaped a second time on the way
// differs. A title or a flag's words are plain text and hold it as written, unmarked.
const read = (html: string) => decode(html.replace(/&(?=([a-z][a-z0-9]*);)/gi, (amp, name: string) => (Object.hasOwn(ENTITIES, name.toLowerCase()) ? amp : '\uE009')));
const unmarked = (text: string) => text.replaceAll('\uE009', '&');

/** A line's words with each typed [[link]] as the words it shows. */
export function unlinked(text: string): string {
  return text.replace(/[ \t\n\r\f]+/g, ' ').replace(WIKILINK, (...found) => {
    const { embed, display = '' } = found.at(-1) as Record<string, string | undefined>;
    const whole = found[0] as string;
    if (embed) return whole;
    const shown = display.replace(/^\\?\|/, '');
    return shown.trim() ? shown : whole.slice(2, whole.length - 2 - display.length);
  }).replace(/^ +| +$/g, '');
}

function takeMarker(reading: Reading): string {
  const at = reading.stack.findLastIndex((o) => o.tag === 'li');
  const item = reading.stack[at];
  if (!item || item.marked) return '';
  item.marked = true;
  const lists = reading.stack.slice(0, at).filter((o) => o.tag === 'ul' || o.tag === 'ol');
  if (item.number) return `${item.number} ${item.box} `;
  return `${item.box || (lists.length > 1 ? '\u25e6' : '\u2022')} `;
}

function endLine(reading: Reading): void {
  const text = unlinked(reading.line);
  const raised = reading.raised === null ? '' : fold(reading.line.slice(0, reading.raised));
  reading.raised = null;
  // a link goes on into the next line
  reading.line = reading.back === null ? '' : '\uE006';
  const level = reading.heading;
  reading.heading = 0;
  if (/^[ \u00a0]*$/.test(words(text))) return;
  // a callout goes in a flag whole, so a number leads to all of it or to none
  const callout = reading.stack.findIndex((o) => o.callout);
  const flag = callout !== -1;
  const ids = reading.stack.slice(0, flag ? callout + 1 : undefined).map((o) => o.id).filter(Boolean);
  const item: Item = { kind: level ? 'head' : 'line', level, text, ids, flag, marker: '', raised };
  if (!level && !flag) {
    item.marker = takeMarker(reading);
    if (!item.marker && BREAK_WORDS.has(fold(words(text)))) item.kind = 'break';
  }
  reading.items.push(item);
}

function addText(reading: Reading, raw: string): void {
  if (!raw) return;
  const pre = reading.stack.some((o) => o.tag === 'pre');
  const lines = pre ? raw.split('\n') : [raw];
  lines.forEach((line, i) => {
    if (i) endLine(reading);
    const text = read(line);
    // brackets in code are not a link; a footnote's number keeps its own
    reading.line += pre || reading.code ? text.replace(CODE_BRACKET, (found) => ({ '[': '\uE004', ']': '\uE005' })[found] ?? found) : text;
  });
}

/** The line without what is held in it and no-one sees. */
const bare = (line: string) => strip(line.replace(/[\uE006\uE007]/g, ''));

function checkboxIn(reading: Reading, m: Markup): void {
  if (attr(m.attrs, 'type')?.toLowerCase() !== 'checkbox') return;
  const box = /(?:^|\s)checked(?=[\s=/]|$)/i.test(m.attrs.replace(/"[^"]*"|'[^']*'/g, '""')) ? '\u2611' : '\u2610';
  const item = reading.stack.findLast((o) => o.tag === 'li');
  if (item && !item.marked && !reading.heading && !bare(reading.line) && !reading.stack.some((o) => o.callout)) item.box = box;
  else reading.line += box;
}

function popTo(reading: Reading, index: number): void {
  if (index !== -1) reading.stack.length = index;
}

function openTag(reading: Reading, m: Markup): void {
  const { stack } = reading;
  if (stack.at(-1)?.tag === 'p') stack.pop();
  if (m.tag === 'li') {
    const at = stack.findLastIndex((o) => /^(?:li|ul|ol)$/.test(o.tag));
    if (stack[at]?.tag === 'li') popTo(reading, at);
  }
  if (m.tag === 'hr') {
    if (!stack.some((o) => o.callout)) reading.items.push({ kind: 'break', level: 0, text: '', ids: stack.map((o) => o.id).filter(Boolean), flag: false, marker: '', raised: '' });
    return;
  }
  if (/^h[1-6]$/.test(m.tag) && stack.every((o) => /^(?:div|section|article)$/.test(o.tag))) reading.heading = Number(m.tag[1]);
  stack.push({
    tag: m.tag, id: attr(m.attrs, 'id') ?? '', callout: m.tag === 'blockquote' && attr(m.attrs, 'data-callout') !== null,
    number: reading.numbers.get(m.at) ?? '', marked: false, box: '',
  });
}

function superscript(reading: Reading, m: Markup): void {
  if (!m.closes && !fold(words(arrowless(reading.line)))) reading.raised = Infinity;
  else if (m.closes && reading.raised === Infinity) reading.raised = reading.line.length;
}

function linkTag(reading: Reading, m: Markup): void {
  if (reading.back !== null) reading.line += '\uE007';
  const href = m.closes ? null : attr(m.attrs, 'href');
  reading.back = href?.startsWith('#') ? href : null;
  if (reading.back !== null) reading.line += '\uE006';
}

function inlineTag(reading: Reading, m: Markup): void {
  if (m.tag === 'code') reading.code = Math.max(0, reading.code + (m.closes ? -1 : 1));
  else if (m.tag === 'input' && !m.closes) checkboxIn(reading, m);
  else if (m.tag === 'sup') superscript(reading, m);
  else if (m.tag === 'a') linkTag(reading, m);
  else if (m.tag === 'br') {
    if (reading.heading) reading.line += ' ';
    else endLine(reading);
  }
}

function readTag(reading: Reading, m: Markup): void {
  if (!BLOCK_TAGS.test(m.tag)) return inlineTag(reading, m);
  const heading = reading.heading > 0;
  endLine(reading);
  // a heading ends at the next block, and any heading's end tag ends it
  if (heading) popTo(reading, reading.stack.findLastIndex((o) => /^h[1-6]$/.test(o.tag)));
  if (m.closes) popTo(reading, reading.stack.findLastIndex((o) => o.tag === m.tag));
  else openTag(reading, m);
}

/** The page's words in order, its footnote numbers held where they stand. */
function readItems(html: string): Item[] {
  const held = html.replace(REF, (whole, attrs: string, shown: string) => {
    const href = attr(attrs, 'href');
    const number = decode(shown);
    return href?.startsWith('#') && NUMBER.test(number) ? `\uE001${number}\uE002${href.slice(1)}\uE003` : whole;
  });
  const reading: Reading = { numbers: itemNumbers(held), items: [], stack: [], line: '', heading: 0, code: 0, back: null, raised: null };
  let from = 0;
  for (const m of markup(held)) {
    addText(reading, held.slice(from, m.at));
    from = m.end;
    if (m.tag && !m.silent) readTag(reading, m);
  }
  addText(reading, held.slice(from));
  endLine(reading);
  return reading.items;
}

// ---- what the book should hold ------------------------------------------------------------

/** The page's own heading taken out: the opening h1 that is the only one, or has no words under it. */
function withoutOwn(items: Item[]): Item[] {
  const heads = items.filter((i) => i.kind === 'head');
  const [first] = heads;
  if (first?.level !== 1) return items;
  const next = items.slice(items.indexOf(first) + 1).find((i) => i.kind !== 'break');
  const own = heads.filter((h) => h.level === 1).length === 1 || !next || next.kind === 'head';
  return own ? items.filter((i) => i !== first) : items;
}

interface Row { id: string; part: boolean; head: Item | null; items: Item[] }

function rowsOf(items: readonly Item[], level: number): Row[] {
  const rows: Row[] = [];
  let current: Row | null = null;
  let headings = 0;
  const start = (head: Item | null, part: boolean) => {
    const row = { id: `${head ? 'head' : 'lead'}-${headings}`, part, head, items: [] };
    rows.push(row);
    return row;
  };
  for (const item of items) {
    if (item.kind === 'head') headings++;
    if (item.kind === 'head' && item.level <= level) {
      const row = start(item, item.level < level);
      current = row.part ? null : row;
    } else if (current || item.kind !== 'break') (current ??= start(null, false)).items.push(item);
  }
  return rows;
}

const refsIn = (item: Item) => [...item.text.matchAll(HELD_REF)].map((m) => m[2]!);

/** The ids a number can turn into a note. */
function noteBlocksOf(items: readonly Item[]): Set<string> {
  const ids = new Set(items.flatMap(refsIn));
  for (const item of items) {
    for (const id of item.kind === 'head' ? item.ids : refsIn(item)) if (item.ids.includes(id)) ids.delete(id);
  }
  const worded = new Set(items.filter((i) => i.text && i.kind !== 'break').flatMap((i) => i.ids));
  return new Set([...ids].filter((id) => worded.has(id)));
}

const plainRefs = (text: string) => text.replace(HELD_REF, '$1').replaceAll('\uE004', '[').replaceAll('\uE005', ']');
const words = (text: string) => plainRefs(text).replace(/[\uE006\uE007]/g, '');
/** The text with no arrow back in it. */
const arrowless = (text: string) => `${text}\uE007`.replace(HELD_BACK, (link, shown: string) => (ARROWS.test(shown) ? ' ' : link));

/** A note's words: its block's, less its number where a sign says it is one, and the arrow back. */
function noteWords(items: readonly Item[], id: string): string {
  const numbers = items.flatMap((i) => [...i.text.matchAll(HELD_REF)]).filter((m) => m[2] === id).map((m) => m[1]!.replace(/^\[|\]$/g, ''));
  const own = items.filter((i) => i.text && i.ids.includes(id));
  const lines = own.map((i) => fold(words(arrowless(i.text))));
  const first = lines[0] ?? '';
  // the number stands in a <sup>, or as one itself
  const number = /^[ \uE006\uE007]*\uE001[^\uE003]*\uE003/.exec(arrowless(own[0]?.text ?? ''))?.[0];
  const raised = fold(words(arrowless(own[0]?.raised || (number ?? ''))));
  for (const n of numbers) {
    const signed = [`[${n}]`, `${n}.`, `${n})`];
    const found = raised && [...signed, n].includes(raised) ? raised
      : [...signed, ...(/^\d+$/.test(n) ? [] : [n])].find((form) => first === form || first.startsWith(`${form} `));
    if (!found) continue;
    lines[0] = first.slice(found.length);
    break;
  }
  return fold(lines.join(' '));
}

interface Expected {
  row: Row;
  kind: 'part' | 'unnumbered' | 'chapter';
  title: string;
  /** Every word in order, a footnote marker as \uE000. */
  main: string;
  /** How many characters that are no flag's stand before each scene break. */
  breaks: number[];
  notes: string[];
}

interface Notes { blocks: ReadonlySet<string>; taken: ReadonlySet<string>; items: readonly Item[] }

function addLine(out: Expected, item: Item, notes: Notes, plain: number): number {
  // a number in a flag's words or in a note stays a number
  const flag = item.flag || item.kind === 'head';
  const text = flag || item.ids.some((id) => notes.blocks.has(id)) ? item.text : item.text.replace(HELD_REF, (whole, _, id: string) => {
    if (!notes.taken.has(id)) return whole;
    out.notes.push(noteWords(notes.items, id));
    return '\uE000';
  });
  const line = item.marker + words(text);
  out.main += `${flag ? unmarked(line) : line}\n`;
  return flag ? plain : plain + strip(line).length;
}

function expectedOf(row: Row, notes: Notes): Expected {
  const title = row.head ? fold(words(row.head.text)) : '';
  const out: Expected = { row, kind: row.part ? 'part' : row.head ? 'chapter' : 'unnumbered', title: row.part ? '' : unmarked(title), main: row.part ? title : '', breaks: [], notes: [] };
  if (row.part) return out;
  let plain = 0;
  const breaks = new Set<number>();
  for (const item of row.items) {
    if (item.ids.some((id) => notes.taken.has(id))) continue;
    if (item.kind === 'break') breaks.add(plain);
    else plain = addLine(out, item, notes, plain);
  }
  out.main = fold(out.main);
  out.breaks = [...breaks].filter((at) => at > 0 && at < plain);
  return out;
}

function expected(page: Page, level: number | null, picked: ReadonlySet<string>): Expected[] {
  const items = withoutOwn(readItems(page.html));
  const rows = rowsOf(items, level ?? 0).filter((row) => picked.has(row.id));
  const blocks = noteBlocksOf(items);
  const referred = rows.filter((row) => !row.part).flatMap((row) => row.items)
    .filter((item) => !item.flag && item.kind === 'line' && !item.ids.some((id) => blocks.has(id))).flatMap(refsIn);
  const notes: Notes = { blocks, taken: new Set(referred.filter((id) => blocks.has(id))), items };
  return rows.map((row) => expectedOf(row, notes));
}

// ---- what the book holds ------------------------------------------------------------------

interface Held { main: string; breaks: number[]; notes: string[]; sids: string[] }

const PARAGRAPH = /<p( class="scene-break")?>((?:(?!<\/?p\b)[\s\S])*)<\/p>/g;
const PIECE = /<span class="ph-mark" data-sid="([^"]*)" contenteditable="false">\u2691<\/span>|<span class="fn" contenteditable="false" data-note="([^"]*)">\u200B<\/span>|<br>|<\/?(?:i|b|u|s|sub|sup)>|([^<]+)|(<)/g;

/** A chapter file taken apart; anything that is not a run of NEO's paragraphs stays in `main`, to differ. */
function held(html: string, stickies: ReadonlyMap<string, string>): Held {
  const out: Held = { main: '', breaks: [], notes: [], sids: [] };
  let plain = 0;
  for (const [, isBreak, inner] of html.matchAll(PARAGRAPH)) {
    if (isBreak) {
      if (inner === '***') out.breaks.push(plain);
      else out.main += `${inner}\n`;
      continue;
    }
    for (const [, sid, note, text, stray] of inner!.matchAll(PIECE)) {
      if (sid !== undefined) {
        out.sids.push(sid);
        out.main += `\n${stickies.get(sid) ?? '\uFFFD'}\n`;
      }
      const line = note !== undefined ? '\uE000' : read(text ?? stray ?? '');
      if (note !== undefined) out.notes.push(fold(read(note)));
      out.main += line;
      plain += strip(line).length;
    }
    out.main += '\n';
  }
  const outside = html.replace(PARAGRAPH, '');
  if (outside) out.main += `\uFFFD${outside}`;
  out.main = fold(out.main);
  return out;
}

// ---- comparing ----------------------------------------------------------------------------

function differ(row: string | null, chapterId: string | null, want: string, got: string): Difference | null {
  if (want === got) return null;
  let at = 0;
  while (want[at] === got[at]) at++;
  return { row, chapterId, at, expected: want.slice(at, at + 20), got: got.slice(at, at + 20) };
}

function chapterDiffers(want: Expected, id: string, draft: BookDraft, stickies: ReadonlyMap<string, string>): Difference | null {
  const got = held(draft.chapters[id] ?? '', stickies);
  const filed = got.sids.every((sid) => draft.stickies.some((s) => s.id === sid && s.chapterId === id && !s.resolved));
  const compare: [string, string][] = [
    [want.kind, draft.meta.chapterKinds[id] ?? 'chapter'],
    [want.title, fold(draft.meta.chapterTitles[id] ?? '')],
    [want.main, got.main],
    [want.breaks.join(','), got.breaks.join(',')],
    [want.notes.join('\n'), got.notes.join('\n')],
    ['flags filed here', filed ? 'flags filed here' : 'a flag filed elsewhere'],
  ];
  for (const [a, b] of compare) {
    const found = differ(want.row.id, id, a, b);
    if (found) return found;
  }
  return null;
}

/** null when the draft holds what was picked, else where it first differs. */
export function missingWords(page: Page, level: number | null, picked: Iterable<string>, draft: BookDraft): Difference | null {
  const want = expected(page, level, new Set(picked));
  const { chapterOrder } = draft.meta;
  const listed = differ(null, null, `${want.length} chapters`, `${chapterOrder.length} chapters`)
    ?? differ(null, null, `${want.length} files`, `${Object.keys(draft.chapters).length} files`);
  if (listed) return listed;
  const stickies = new Map(draft.stickies.map((s) => [s.id, s.text]));
  for (const [i, chapter] of want.entries()) {
    const found = chapterDiffers(chapter, chapterOrder[i]!, draft, stickies);
    if (found) return found;
  }
  const flags = Object.values(draft.chapters).join('').split('class="ph-mark"').length - 1;
  return differ(null, null, `${flags} stickies`, `${draft.stickies.length} stickies`);
}
