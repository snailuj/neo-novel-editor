// Reading the two task notes, Task Backlog and Tasks Done. A task is one list item with a
// checkbox: its words, then a tail in the last <code> that holds its roles, tags, dates and
// ID. Items hang under headings, and an item may hold lists of its own. The shapes the note
// editor and a hand leave are all read here, and what cannot be understood is marked, so
// that nothing is ever written near it. Works on the file's text with offsets into it, so
// that an edit touches only what it must. Pure.
import { type Markup, attr, markup, textOf } from '../html-note.ts';

export const DATE_KEYS = ['added', 'planned', 'due', 'done', 'retired'] as const;
export type DateKey = (typeof DATE_KEYS)[number];

export interface Tail {
  id: string;
  roles: string[];
  tags: string[];
  dates: Partial<Record<DateKey, string>>;
  from: string | null;
  /** key:value parts of no known key, kept as they are. */
  other: string[];
}

/** A stretch of the file, from `at` up to but not `end`. */
export interface Span { at: number; end: number }

export interface Item extends Span {
  openEnd: number;
  /** Where its own words stop: where its first list starts, or its </li>. */
  ownEnd: number;
  /** Where its </li> starts. */
  closeAt: number;
  /** The checkbox, or null for a note. */
  box: (Span & { attrs: string }) | null;
  ticked: boolean;
  /** It has a checkbox and words. */
  task: boolean;
  words: string;
  tail: Tail | null;
  /** The words inside the tail's <code>. */
  code: Span | null;
  heading: string;
  /** Its lines are not as a task's lines are, so nothing is written to them. */
  unclear: boolean;
  lists: List[];
  children: Item[];
}

export interface List extends Span {
  openEnd: number;
  closeAt: number;
  /** It has its own end tag, and so has every list around it. */
  closed: boolean;
  items: Item[];
}

export interface Section {
  heading: string;
  at: number;
  end: number;
  /** The line of text under the heading, or null. */
  intro: Span | null;
  /** The lists that belong to no item, in order. */
  lists: List[];
}

export interface Doc {
  sections: Section[];
  /** The items that hang under no other, in file order. */
  items: Item[];
  /** Lines under the headings that are no part of the format. */
  unread: number;
}

const ID = /^[a-z0-9]{5,6}$/;
const OLD_ID = /^[A-Za-z0-9_-]+$/;
const DATED = /^(added|planned|due|done|retired):(\d{4}-\d\d-\d\d)$/;
const DIGIT = /\d/;
const NONE: ReadonlySet<string> = new Set();

/** One part of a tail, put where it belongs. */
function readPart(tail: Tail, part: string): void {
  const dated = DATED.exec(part);
  if (dated) tail.dates[dated[1] as DateKey] = dated[2]!;
  else if (part.startsWith('from:')) tail.from = part.slice(5);
  else if (part.startsWith('#')) tail.tags.push(part);
  else if (part.includes(':')) tail.other.push(part);
  else tail.roles.push(part);
}

/** A part that says by itself it is in a tail: a date, a tag or a source. */
const isMark = (part: string): boolean => DATED.test(part) || part.startsWith('#') || part.startsWith('from:');

/**
 * Whether the last word of a code makes it a tail, and not words the writer typed as code.
 * An ID is 5 characters of a-z and 0-9, or 6 in an older one; with no mark before it, it
 * holds a digit, as every ID made here does, or the library lists it. An older ID of
 * another shape stands behind a date, or is listed.
 */
function endsTail(parts: readonly string[], id: string, older: ReadonlySet<string>): boolean {
  if (older.has(id)) return true;
  if (ID.test(id)) return DIGIT.test(id) || parts.some(isMark);
  return OLD_ID.test(id) && parts.some((p) => DATED.test(p));
}

/** A tail's text in its parts, or null when it is no tail. `older` are the IDs the library lists from before. */
export function parseTail(text: string, older = NONE): Tail | null {
  const parts = text.trim().split(/\s+/);
  const id = parts.pop()!;
  if (!endsTail(parts, id, older)) return null;
  const tail: Tail = { id, roles: [], tags: [], dates: {}, from: null, other: [] };
  for (const part of parts) readPart(tail, part);
  return tail;
}

/** A tail as it is written: one space between its parts, in format.md's order. */
export function tailText({ roles, tags, other, dates, from, id }: Tail): string {
  const dated = (key: DateKey) => (dates[key] ? [`${key}:${dates[key]}`] : []);
  return [
    ...roles, ...tags, ...other, ...dated('added'), ...(from ? [`from:${from}`] : []),
    ...dated('planned'), ...dated('due'), ...dated('done'), ...dated('retired'), id,
  ].join(' ');
}

/** The names of a tag's attributes, each with where it sits in them, the space before it included. */
export function attrSpans(attrs: string): (Span & { name: string })[] {
  return [...attrs.matchAll(/\s*([^\s"'>/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g)]
    .map((m) => ({ name: m[1]!.toLowerCase(), at: m.index, end: m.index + m[0].length }));
}

// ---- the tree of lists and items ------------------------------------------------------------

interface El {
  tag: string;
  at: number;
  openEnd: number;
  closeAt: number;
  end: number;
  closed: boolean;
  children: El[];
}

interface Heading extends Span { openEnd: number; closeAt: number }

interface Tree { roots: El[]; headings: Heading[]; tags: Markup[] }

const LISTS = new Set(['ul', 'ol']);

function close(el: El, closeAt: number, end: number, closed: boolean): void {
  Object.assign(el, { closeAt, end, closed });
}

/** Ends every open element above `keep`, none of them having an end tag of its own. */
function cutShort(stack: El[], keep: number, at: number): void {
  for (const el of stack.splice(keep)) close(el, at, at, false);
}

function openEl(tree: Tree, stack: El[], m: Markup): void {
  if (m.tag === 'li' && stack.at(-1)?.tag === 'li') cutShort(stack, stack.length - 1, m.at);
  const el: El = { tag: m.tag, at: m.at, openEnd: m.end, closeAt: m.end, end: m.end, closed: false, children: [] };
  (stack.at(-1)?.children ?? tree.roots).push(el);
  stack.push(el);
}

function closeEl(stack: El[], m: Markup): void {
  const i = stack.findLastIndex((el) => el.tag === m.tag);
  if (i === -1) return; // a stray end tag; its line stays unread
  cutShort(stack, i + 1, m.at);
  close(stack.pop()!, m.at, m.end, true);
}

function heading(tree: Tree, stack: El[], m: Markup): void {
  const last = tree.headings.at(-1);
  if (m.closes) {
    if (last && last.closeAt === -1) Object.assign(last, { closeAt: m.at, end: m.end });
    return;
  }
  cutShort(stack, 0, m.at);
  tree.headings.push({ at: m.at, openEnd: m.end, closeAt: -1, end: m.end });
}

function tree(html: string): Tree {
  const out: Tree = { roots: [], headings: [], tags: [] };
  const stack: El[] = [];
  for (const m of markup(html)) {
    if (!m.tag) continue;
    out.tags.push(m);
    if (LISTS.has(m.tag) || m.tag === 'li') {
      if (m.closes) closeEl(stack, m);
      else openEl(out, stack, m);
    } else if (m.tag === 'h2') heading(out, stack, m);
    else if (m.tag === 'body' && m.closes) cutShort(stack, 0, m.at);
  }
  cutShort(stack, 0, html.length);
  return out;
}

// ---- one item -------------------------------------------------------------------------------

export const lineStart = (text: string, at: number): number => text.lastIndexOf('\n', at - 1) + 1;

/** Past the end of the line that the byte before `end` is on. */
export function lineEnd(text: string, end: number): number {
  const i = text.indexOf('\n', end - 1);
  return i === -1 ? text.length : i + 1;
}

const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
const blank = (html: string): boolean => html.replace(COMMENT, '').trim() === '';

/** The tags that start inside `span`. */
function tagsIn(tags: readonly Markup[], { at, end }: Span): Markup[] {
  let [low, high] = [0, tags.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (tags[mid]!.at < at) low = mid + 1;
    else high = mid;
  }
  const out: Markup[] = [];
  for (let i = low; i < tags.length && tags[i]!.at < end; i++) out.push(tags[i]!);
  return out;
}

const VOID = new Set(['br', 'input', 'img', 'wbr', 'hr', 'meta', 'link', 'source']);

/** Whether every tag that opens among these closes among them, in order. */
function balanced(tags: readonly Markup[]): boolean {
  const open: string[] = [];
  for (const { tag, closes, attrs } of tags) {
    if (VOID.has(tag) || attrs.endsWith('/')) continue;
    if (!closes) open.push(tag);
    else if (open.pop() !== tag) return false;
  }
  return open.length === 0;
}

const isBox = (m: Markup): boolean => m.tag === 'input' && attr(m.attrs, 'type')?.toLowerCase() === 'checkbox';

/** What reading an item takes: the file, its tags, and the older IDs the library lists. */
interface Read { html: string; tags: readonly Markup[]; older: ReadonlySet<string> }

/** The tail of an item: its last <code>, with nothing but end tags behind it. */
function tailOf({ html, older }: Read, own: readonly Markup[], ownEnd: number): { element: Span; code: Span; tail: Tail } | null {
  const open = own.findLast((m) => m.tag === 'code' && !m.closes);
  const shut = open && own.find((m) => m.tag === 'code' && m.closes && m.at >= open.end);
  if (!open || !shut) return null;
  const behind = html.slice(shut.end, ownEnd).replace(/<\/[a-z][^>]*>|<br\b[^>]*>/gi, '');
  if (textOf(behind.replace(COMMENT, '')).trim() !== '') return null;
  const tail = parseTail(textOf(html.slice(open.end, shut.at)), older);
  return tail && { element: { at: open.at, end: shut.end }, code: { at: open.end, end: shut.at }, tail };
}

const wordsIn = (html: string): string =>
  textOf(html.replace(COMMENT, '').replace(/<br\b[^>]*>|<\/p\s*>/gi, ' ')).replace(/\s+/g, ' ').trim();

/** Whether an item's own lines are a task's or a note's: its own end tag, its lines to itself, one box at the front. */
function clear(html: string, el: El, ownEnd: number, own: readonly Markup[], boxes: readonly Markup[]): boolean {
  const lists = el.children;
  const front = boxes[0] ? html.slice(el.openEnd, boxes[0].at).replace(/<p\b[^>]*>/gi, '') : '';
  const behind = lists.length ? html.slice(lists.at(-1)!.end, el.closeAt) : '';
  return el.closed
    && blank(html.slice(lineStart(html, el.at), el.at))
    && blank(html.slice(el.end, lineEnd(html, el.end)))
    && boxes.length <= 1 && blank(front) && blank(behind)
    && lists.every((list) => list.tag !== 'li' && list.closed)
    && balanced(own);
}

function itemOf(read: Read, el: El, heading: string, above: boolean): Item {
  const { html, tags } = read;
  const ownEnd = el.children[0]?.at ?? el.closeAt;
  const own = tagsIn(tags, { at: el.openEnd, end: ownEnd });
  const boxes = own.filter(isBox);
  const found = tailOf(read, own, ownEnd);
  const words = wordsIn(found
    ? html.slice(el.openEnd, found.element.at) + html.slice(found.element.end, ownEnd)
    : html.slice(el.openEnd, ownEnd));
  const unclear = above || !clear(html, el, ownEnd, own, boxes);
  const box = boxes[0] ? { at: boxes[0].at, end: boxes[0].end, attrs: boxes[0].attrs } : null;
  const lists = el.children.filter((c) => LISTS.has(c.tag)).map((c) => listOf(read, c, heading, above || !el.closed));
  return {
    at: el.at, end: el.end, openEnd: el.openEnd, ownEnd, closeAt: el.closeAt, box,
    ticked: !!box && attrSpans(box.attrs).some((a) => a.name === 'checked'),
    task: !!box && words !== '', words, tail: found?.tail ?? null, code: found?.code ?? null,
    heading, unclear, lists, children: lists.flatMap((list) => list.items),
  };
}

function listOf(read: Read, el: El, heading: string, above: boolean): List {
  const closed = el.closed && !above;
  return {
    at: el.at, end: el.end, openEnd: el.openEnd, closeAt: el.closeAt, closed,
    items: el.children.filter((c) => c.tag === 'li').map((c) => itemOf(read, c, heading, !closed)),
  };
}

// ---- the note -------------------------------------------------------------------------------

/** The line of text under a heading: the first tag behind it, when that is a paragraph. */
function introOf(tags: readonly Markup[], heading: Heading): Span | null {
  const [open, ...rest] = tagsIn(tags, { at: heading.end, end: Infinity });
  if (open?.tag !== 'p') return null;
  const shut = rest.find((m) => m.tag === 'p' && m.closes);
  return shut ? { at: open.at, end: shut.end } : null;
}

/** The parts of the file that are as the format has them. */
function known(sections: readonly Section[]): Span[] {
  const spans: Span[] = [];
  const list = (l: List) => {
    if (l.closed) spans.push({ at: l.at, end: l.openEnd }, { at: l.closeAt, end: l.end });
    l.items.forEach(item);
  };
  const item = (i: Item) => {
    if (!i.unclear) spans.push({ at: i.at, end: i.ownEnd }, { at: i.closeAt, end: i.end });
    i.lists.forEach(list);
  };
  for (const section of sections) {
    spans.push(section, ...(section.intro ? [section.intro] : []));
    section.lists.forEach(list);
  }
  return spans;
}

/** How many lines under the headings hold something that no part of the format accounts for. */
function unreadLines(html: string, sections: readonly Section[]): number {
  const from = sections[0]?.at;
  if (from === undefined) return 0;
  const lines = new Set<number>();
  for (const { at, end } of known(sections)) {
    for (let i = lineStart(html, at); i < end; i = lineEnd(html, i + 1)) lines.add(i);
  }
  let count = 0;
  for (let i = from; i < html.length; i = lineEnd(html, i + 1)) {
    const rest = html.slice(i, lineEnd(html, i + 1)).replace(/<p\b[^>]*>\s*<\/p>|<\/(?:body|html)\s*>/gi, '');
    if (!lines.has(lineStart(html, i)) && !blank(rest)) count++;
  }
  return count;
}

function sectionsOf(read: Read, { headings, roots }: Tree): Section[] {
  const { html, tags } = read;
  return headings.map((h, i) => {
    const text = wordsIn(html.slice(h.openEnd, h.closeAt === -1 ? h.openEnd : h.closeAt));
    const next = headings[i + 1]?.at ?? html.length;
    return {
      heading: text, at: h.at, end: h.end, intro: introOf(tags, h),
      lists: roots.filter((el) => LISTS.has(el.tag) && el.at >= h.end && el.at < next).map((el) => listOf(read, el, text, false)),
    };
  });
}

export function parseNote(html: string, older = NONE): Doc {
  const built = tree(html);
  const read: Read = { html, tags: built.tags, older };
  const sections = sectionsOf(read, built);
  const before = built.headings[0]?.at ?? html.length;
  const early = built.roots.filter((el) => LISTS.has(el.tag) && el.at < before).flatMap((el) => listOf(read, el, '', false).items);
  const items = [...early, ...sections.flatMap((s) => s.lists.flatMap((l) => l.items))];
  return { sections, items, unread: unreadLines(html, sections) };
}

/** Every item, a parent before those under it, each with the items it hangs under. */
export function* walk(items: readonly Item[], above: readonly Item[] = []): Generator<[item: Item, above: readonly Item[]]> {
  for (const item of items) {
    yield [item, above];
    yield* walk(item.children, [...above, item]);
  }
}
