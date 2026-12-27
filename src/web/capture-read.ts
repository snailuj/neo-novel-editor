// Reads a capture back and changes one line of it, working on the text of the page. Every other
// byte stays, because the author may have edited the page on another device. A page of any other
// shape is refused (null) and shown read-only: guessing at it could tick or split the wrong thing.
import { itemLine } from './capture-page.ts';

export type LineKind = 'heading' | 'text' | 'bullet' | 'item';
export interface Line { kind: LineKind; text: string }
export interface Item extends Line { on: boolean; box: Tag }
export interface Page { kind: 'list' | 'note'; title: string; created: string; lines: Line[]; items: Item[]; end: ListEnd | null }

/** `nth`: which of the items that read the same, counted from 0. For an addition, how many there were before it. */
export type Edit = { op: 'tick'; text: string; nth: number; on: boolean } | { op: 'add'; text: string; nth: number };

interface Tag { name: string; close: boolean; attrs: string; from: number; to: number }
/** Where a new item goes: the closing tag of the list, and the whitespace its items start with. */
interface ListEnd { at: number; indent: string }

const TAG = /<(\/?)([a-z][a-z0-9]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/iy;
const ATTR = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const UNREAD = /<!--[\s\S]*?-->|<!doctype[^>]*>/iy;
const TEXT = /[^<]+/y;

const FRAME = new Set(['html', 'head', 'body', 'meta', 'link', 'base']);
const RAW = new Set(['title', 'style', 'script']);
const INLINE = new Set(['a', 'abbr', 'b', 'cite', 'code', 'del', 'em', 'i', 'ins', 'kbd', 'label', 'mark', 'q', 's', 'small', 'span', 'strong', 'sub', 'sup', 'u']);
const PARAGRAPH = /^(p|h[1-6])$/;
const LIST = /^[uo]l$/;

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', hellip: '\u2026', ndash: '\u2013', mdash: '\u2014', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d' };

function decode(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, dec, hex, name) => {
    if (name !== undefined) return NAMED[name] ?? whole;
    const code = dec === undefined ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const words = (text: string) => text.replace(/\s+/g, ' ').trim();

function attributes(tag: Tag): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, name, double, single, bare] of tag.attrs.matchAll(ATTR)) found.set(name.toLowerCase(), double ?? single ?? bare ?? '');
  return found;
}

/** What is being read: the open tags, innermost last, and the line and list they are in. */
interface Reader { page: Page; open: string[]; line: (Line & { box?: Tag; on?: boolean }) | null; list: { boxes: number; items: number; indent: string } | null; html: string }

const indentAt = (html: string, at: number): string => {
  const before = html.slice(html.lastIndexOf('\n', at - 1) + 1, at);
  return before.trim() === '' ? before : '';
};

/** Whether the tag was understood where it stands. */
function openTag(r: Reader, tag: Tag): boolean {
  const { name } = tag;
  if (FRAME.has(name)) {
    if (name === 'meta' && attributes(tag).get('name') === 'created') r.page.created = decode(attributes(tag).get('content') ?? '');
    return r.open.length === 0;
  }
  if (name === 'br') { if (r.line) r.line.text += ' '; return r.line !== null; }
  if (name === 'input') return openBox(r, tag);
  if (INLINE.has(name)) { r.open.push(name); return r.line !== null; }
  return openBlock(r, tag);
}

function openBlock(r: Reader, { name, from }: Tag): boolean {
  const inside = r.open.at(-1);
  r.open.push(name);
  if (LIST.test(name)) { r.list = { boxes: 0, items: 0, indent: '' }; return inside === undefined; }
  if (PARAGRAPH.test(name)) { r.line = { kind: name === 'p' ? 'text' : 'heading', text: '' }; return inside === undefined; }
  if (name !== 'li' || r.list === null || !LIST.test(inside ?? '')) return false;
  r.list.items += 1;
  r.list.indent = indentAt(r.html, from);
  r.line = { kind: 'bullet', text: '' };
  return true;
}

/** A box counts only as the first thing in a list item. */
function openBox(r: Reader, tag: Tag): boolean {
  const { line, list } = r;
  const attrs = attributes(tag);
  if (!line || !list || line.kind !== 'bullet' || line.text.trim() !== '' || attrs.get('type')?.toLowerCase() !== 'checkbox') return false;
  Object.assign(line, { kind: 'item', on: attrs.has('checked'), box: tag });
  list.boxes += 1;
  return true;
}

function closeTag(r: Reader, { name, from }: Tag): boolean {
  if (FRAME.has(name)) return r.open.length === 0;
  if (r.open.pop() !== name) return false;
  if (INLINE.has(name)) return true;
  if (r.line) {
    r.line.text = words(r.line.text);
    r.page.lines.push(r.line);
    if (r.line.kind === 'item') r.page.items.push(r.line as Item);
    r.line = null;
  } else if (r.list) {
    if (r.list.boxes > 0 || r.list.items === 0) r.page.end = { at: from, indent: r.list.indent };
    r.list = null;
  }
  return true;
}

function text(r: Reader, raw: string): boolean {
  if (!r.line) return raw.trim() === '';
  r.line.text += decode(raw);
  return true;
}

function match(pattern: RegExp, html: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(html);
}

/** The end of what was read at `at`, or null when it was not understood. */
function step(r: Reader, at: number): number | null {
  const { html } = r;
  const plain = match(TEXT, html, at);
  if (plain) return text(r, plain[0]) ? TEXT.lastIndex : null;
  if (match(UNREAD, html, at)) return UNREAD.lastIndex;
  const found = match(TAG, html, at);
  if (!found) return null;
  const tag: Tag = { name: found[2].toLowerCase(), close: found[1] !== '', attrs: found[3], from: at, to: TAG.lastIndex };
  if (RAW.has(tag.name)) return raw(r, tag);
  return (tag.close ? closeTag(r, tag) : openTag(r, tag)) ? tag.to : null;
}

/** A title, style or script holds text up to its own closing tag, whatever that text looks like. */
function raw(r: Reader, tag: Tag): number | null {
  const end = new RegExp(`</${tag.name}\\s*>`, 'ig');
  const found = tag.close ? null : match(end, r.html, tag.to);
  if (!found) return null;
  if (tag.name === 'title') r.page.title = words(decode(r.html.slice(tag.to, found.index)));
  return end.lastIndex;
}

export function readCapture(html: string): Page | null {
  const r: Reader = { page: { kind: 'note', title: '', created: '', lines: [], items: [], end: null }, open: [], line: null, list: null, html };
  for (let at = 0; at < html.length;) {
    const next = step(r, at);
    if (next === null) return null;
    at = next;
  }
  if (r.open.length > 0 || (r.page.lines.length === 0 && r.page.end === null)) return null;
  if (r.page.end) r.page.kind = 'list';
  return r.page;
}

export function tick(html: string, index: number, on: boolean): string | null {
  const found = readCapture(html)?.items[index];
  return found ? setBox(html, found, on) : null;
}

function setBox(html: string, { box, on: was }: Item, on: boolean): string {
  if (was === on) return html;
  const from = box.from + 1 + box.name.length;
  const attrs = on ? `${box.attrs} checked` : box.attrs.replace(ATTR, (whole, name) => (name.toLowerCase() === 'checked' ? '' : whole));
  return html.slice(0, from) + attrs + html.slice(from + box.attrs.length);
}

export function addItem(html: string, item: string): string | null {
  const end = readCapture(html)?.end;
  if (!end) return null;
  const newline = html.includes('\r\n') ? '\r\n' : '\n';
  const lineStart = html.lastIndexOf('\n', end.at - 1) + 1;
  const ownLine = html.slice(lineStart, end.at).trim() === '';
  const at = ownLine ? lineStart : end.at;
  return `${html.slice(0, at)}${ownLine ? end.indent : newline}${itemLine(item, false)}${newline}${html.slice(at)}`;
}

const reading = (page: Page, text: string) => page.items.filter((i) => i.text === words(text));

/** How many items read as these words do. */
export const countOf = (page: Page, text: string) => reading(page, text).length;

/**
 * The page after these edits, each found by the words of its item. `missed` are ticks whose item
 * is no longer there. Applying the same edits again changes nothing, so an edit whose answer was
 * lost can be sent once more.
 */
export function applyEdits(html: string, edits: readonly Edit[]): { html: string; missed: Edit[] } | null {
  const missed: Edit[] = [];
  let now = html;
  for (const edit of edits) {
    const page = readCapture(now);
    if (!page) return null;
    const same = reading(page, edit.text);
    if (edit.op === 'tick') {
      const found = same[edit.nth] ?? same.at(-1);
      if (found) now = setBox(now, found, edit.on); else missed.push(edit);
    } else if (same.length <= edit.nth) {
      const added = addItem(now, edit.text);
      if (added === null) return null;
      now = added;
    }
  }
  return { html: now, missed };
}

/** The words of any page, a line for each block, for one that can only be shown. */
export function plainText(html: string): string[] {
  return html.replace(/<!--[\s\S]*?-->|<(script|style|title|template)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/\s+/g, ' ')
    .replace(/<!?\/?([a-z][a-z0-9]*)\b[^>]*>/gi, (_, name) => (INLINE.has(name.toLowerCase()) ? '' : '\n'))
    .split('\n').map((line) => words(decode(line))).filter(Boolean);
}
