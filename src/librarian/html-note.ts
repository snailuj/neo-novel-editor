// An ordinary HTML note: a whole HTML document whose words are in real headings, lists,
// tables and paragraphs, whose links are <a href="Other.html">, and whose properties are
// <meta name content> tags in its head. NEO's own pages and chapters are fragments (a run
// of <p>, no doctype), so the opening tells the two apart and no reader of those changes.
//
// Three readings, all from one walk over the tags: its blocks (the runs of words between
// block tags, with where each sits in the file), its properties, and the Markdown note it
// stands for, which is what the librarian's checks judge. Works on text, not a DOM, so the
// command line, the main side and the window count the same blocks. Pure.
import { type Frontmatter, split } from './frontmatter.ts';

/** Named entities a note may hold; any other stays as written. */
export const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', hellip: '\u2026',
  mdash: '\u2014', ndash: '\u2013', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d',
};

/** Text with its entities read. */
export function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** The text of a fragment of HTML, as textContent reads it. A `<` with no name after it opens no tag. */
export function textOf(html: string): string {
  return decode(html.replace(/<(?=[a-z/!?])(?:(?:[^>"']|"[^"]*"|'[^']*')*>|[^>]*>)/gi, ''));
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;');
}

export const escapeAttr = (text: string) => escapeHtml(text).replace(/"/g, '&quot;');

/** Whether a file is an ordinary HTML note, not one of NEO's own fragments. */
export function isHtmlNote(text: string): boolean {
  return /^\ufeff?\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s+html|html|head|meta|title|body)\b/i.test(text);
}

export type BlockKind = 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'li' | 'quote' | 'code' | 'cell';

export interface NoteBlock {
  kind: BlockKind;
  /** Where the block's words sit in the file, inline tags included. */
  start: number;
  end: number;
  inner: string;
  text: string;
  /** How many lists it is in. */
  depth: number;
  /** Its number in a numbered list, or null. */
  number: number | null;
  /** In a quotation, whatever its kind. */
  quoted: boolean;
  /** The kind of callout it is in (data-callout on the blockquote); '' for none. */
  callout: string;
  /** Where the table row a cell is in opens; -1 outside a table. */
  row: number;
}

// Where a tag, a comment or a doctype may begin. As in a browser, `<!` and `<?` open a comment
// that ends at the next `>`, or with the file.
const OPENING = /<!--[\s\S]*?(?:-->|$)|<[!?][^>]*(?:>|$)|<(\/?)([a-z][a-z0-9-]*)/gi;
/** What counts in a tag's attributes: its end, a quote, or an `=` with the unquoted value behind it. */
const SIGN = /[>"'=]/g;
const BARE = /\s*[^\s"'>]/y;
const BARE_END = /[\s>]/g;

interface Tag { at: number; end: number; closes: boolean; tag: string; attrs: string }

/** Finds the first match at or after a place, or the end of the text; asked again from before that one, it does not look again. */
function firstOf(pattern: RegExp, text: string): (from: number) => number {
  let [asked, found] = [0, -1];
  return (from) => {
    if (from < asked || from > found) {
      pattern.lastIndex = from;
      [asked, found] = [from, pattern.exec(text)?.index ?? text.length];
    }
    return found;
  };
}

/**
 * Finds the `>` that ends a tag, or -1. Attribute values are read as values, so a > inside one
 * does not end the tag, nor does a quote inside an unquoted one (title=it's) open another.
 */
function endFinder(html: string): (from: number) => number {
  const nextSign = firstOf(SIGN, html);
  const bareEnd = firstOf(BARE_END, html);
  // signs that a tag with no end went past: a tag that comes to one has no end either. Without
  // this, each `<` of a long broken note reads on to the end of the file.
  const endless = new Set<number>();
  const pastValue = (at: number): number => {
    const sign = html[at]!;
    if (sign !== '=') return html.indexOf(sign, at + 1) + 1 || html.length;
    BARE.lastIndex = at + 1;
    return BARE.test(html) ? bareEnd(BARE.lastIndex) : at + 1;
  };
  return (from) => {
    const seen: number[] = [];
    let at = nextSign(from);
    while (at < html.length && html[at] !== '>' && !endless.has(at)) {
      seen.push(at);
      at = nextSign(pastValue(at));
    }
    if (html[at] === '>') return at;
    for (const sign of seen) endless.add(sign);
    return -1;
  };
}

/** Finds the next tag from a place, with '' for the name of a comment or a doctype; null for none. A `<` whose tag has no end opens none. */
function tagFinder(html: string): (from: number) => Tag | null {
  const opening = new RegExp(OPENING.source, OPENING.flags);
  const endOf = endFinder(html);
  return (from) => {
    opening.lastIndex = from;
    for (let m = opening.exec(html); m; m = opening.exec(html)) {
      const [past, name] = [opening.lastIndex, m[2]];
      if (!name) return { at: m.index, end: past, closes: false, tag: '', attrs: '' };
      const end = endOf(past);
      if (end !== -1) return { at: m.index, end: end + 1, closes: !!m[1], tag: name.toLowerCase(), attrs: html.slice(past, end) };
    }
    return null;
  };
}
const BLOCK = new Set(['html', 'head', 'body', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'blockquote', 'pre', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'div', 'section', 'article',
  'header', 'footer', 'nav', 'main', 'aside', 'figure', 'figcaption', 'details', 'summary', 'address', 'hr']);
/** Elements whose content is not the note's words. */
const SILENT = new Set(['script', 'style', 'template', 'title', 'noscript']);
/** Elements that end when the next of their kind opens, their end tag being optional. */
const SELF_ENDING = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th']);

/** A block tag that stands open. */
export interface Open { tag: string; at: number; callout: string; /** the items a list has opened */ items: number }

/** An attribute's value in a tag's attributes, its entities read; null when the tag has none of that name. */
export function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

function kindIn(stack: readonly Open[]): BlockKind {
  for (const { tag } of stack.toReversed()) {
    if (/^h[1-6]$/.test(tag)) return tag as BlockKind;
    if (tag === 'pre') return 'code';
    if (tag === 'td' || tag === 'th') return 'cell';
    if (tag === 'li') return 'li';
    if (tag === 'blockquote') return 'quote';
  }
  return 'p';
}

function blockFrom(html: string, from: number, to: number, stack: readonly Open[]): NoteBlock | null {
  const raw = html.slice(from, to);
  const start = from + (raw.length - raw.trimStart().length);
  const inner = raw.trim();
  const text = textOf(inner);
  if (!text.trim() && !/<img\b/i.test(inner)) return null;
  const lists = stack.filter((o) => o.tag === 'ul' || o.tag === 'ol');
  return {
    kind: kindIn(stack), start, end: start + inner.length, inner, text,
    depth: lists.length, number: lists.at(-1)?.tag === 'ol' ? lists.at(-1)!.items : null,
    quoted: stack.some((o) => o.tag === 'blockquote'),
    callout: stack.findLast((o) => o.callout)?.callout ?? '',
    row: stack.findLast((o) => o.tag === 'tr')?.at ?? -1,
  };
}

function enter(stack: Open[], tag: string, attrs: string, at: number): void {
  if (stack.at(-1)?.tag === 'p') stack.pop();
  if (SELF_ENDING.has(tag) && stack.at(-1)?.tag === tag) stack.pop();
  const list = stack.at(-1);
  if (tag === 'li' && list) list.items++;
  if (tag !== 'hr') stack.push({ tag, at, items: 0, callout: tag === 'blockquote' ? attr(attrs, 'data-callout') ?? '' : '' });
}

function leave(stack: Open[], tag: string): void {
  const i = stack.findLastIndex((o) => o.tag === tag);
  if (i !== -1) stack.length = i;
}

/** Where a silent element that opens at `from` ends: past its end tag, or the end of the file. */
function pastSilent(html: string, tag: string, from: number): number {
  const close = new RegExp(`</${tag}\\s*>`, 'gi');
  close.lastIndex = from;
  return close.exec(html) ? close.lastIndex : html.length;
}

/** One piece of a note's markup: a tag, or whole a comment, a doctype ('' for its tag) or a silent element. */
export interface Markup {
  at: number;
  end: number;
  tag: string;
  closes: boolean;
  attrs: string;
  silent: boolean;
  /** It parts the words before it from those after. */
  block: boolean;
}

/** The note's markup in order; what lies between two pieces is words. */
export function* markup(html: string): Generator<Markup> {
  const next = tagFinder(html);
  for (let m = next(0); m; ) {
    const silent = !m.closes && SILENT.has(m.tag);
    const end = silent ? pastSilent(html, m.tag, m.end) : m.end;
    yield { ...m, end, silent, block: !m.tag || silent || BLOCK.has(m.tag) };
    m = next(end);
  }
}

/** A fragment's text as it was read, and where in the fragment the bytes of each UTF-16 unit of it start and end. */
export interface Units { text: string; start: number[]; end: number[] }

/** A fragment's text unit by unit, tags left out. `read` reads an entity or a line end. */
export function unitsOf(html: string, read: (piece: string) => string = decode): Units {
  const units: Units = { text: '', start: [], end: [] };
  const put = (from: number, to: number) => {
    for (const m of html.slice(from, to).matchAll(/&(?:#\w+|\w+);?|\r\n?|[^&\r]+|&/g)) {
      const text = read(m[0]);
      const asWritten = text === m[0];
      for (let i = 0; i < text.length; i++) {
        units.start.push(from + m.index + (asWritten ? i : 0));
        units.end.push(from + m.index + (asWritten ? i + 1 : m[0].length));
      }
      units.text += text;
    }
  };
  let at = 0;
  for (const m of markup(html)) {
    put(at, m.at);
    at = m.end;
  }
  put(at, html.length);
  return units;
}

/** Each tag that opens in the note, with where its attributes begin; none in a comment, a script or a style. */
export function* openTags(html: string): Generator<{ at: number; attrs: string }> {
  for (const m of markup(html)) if (m.tag && !m.closes) yield { at: m.at + 1 + m.tag.length, attrs: m.attrs };
}

/** The tags open after this piece of markup, `stack` being those before it. */
export function nest(stack: Open[], { tag, silent, block, closes, attrs, at }: Markup): void {
  if (!block || !tag || silent) return;
  if (closes) leave(stack, tag);
  else enter(stack, tag, attrs, at);
}

/** The note's blocks in order: each run of words that no block tag parts. */
export function noteBlocks(html: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  const stack: Open[] = [];
  let from = 0;
  const cut = (to: number, next: number) => {
    const block = blockFrom(html, from, to, stack);
    if (block) blocks.push(block);
    from = next;
  };
  for (const m of markup(html)) {
    if (!m.block) continue;
    cut(m.at, m.end);
    nest(stack, m);
  }
  cut(html.length, html.length);
  return blocks;
}

/** The file with one block's inner HTML replaced; every other byte stays. */
export function replaceBlock(html: string, block: Pick<NoteBlock, 'start' | 'end'>, inner: string): string {
  return html.slice(0, block.start) + inner + html.slice(block.end);
}

/** The file with a paragraph added after its last block, on a line of its own so git blames it alone. */
export const appendParagraph = (html: string, inner: string): string => appendLines(html, [`<p>${inner}</p>`]);

/** The file with lines of HTML added after its last block. */
export function appendLines(html: string, lines: readonly string[]): string {
  const close = /<\/body\s*>|<\/html\s*>/i.exec(html)?.index ?? html.length;
  const head = html.slice(0, close).trimEnd();
  return `${head}\n${lines.join('\n')}\n${html.slice(close)}`;
}

/** A new note: its properties in the head (a dotted name for a nested one), then a heading and its paragraphs, each on its own line. */
export function newNote(title: string, props: readonly (readonly [name: string, value: string])[], body: readonly string[]): string {
  const metas = props.map(([name, value]) => `<meta name="${escapeAttr(name)}" content="${escapeAttr(value)}">`);
  return ['<!doctype html>', '<meta charset="utf-8">', `<title>${escapeHtml(title)}</title>`, ...metas, '<body>', `<h1>${escapeHtml(title)}</h1>`, ...body, '</body>', ''].join('\n');
}

// ---- links -------------------------------------------------------------------------------

const LINK = /<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a\s*>/gi;

/** The file a link to another note names, relative to the note, and its #fragment; null for any other link. */
export function noteHref(href: string): { file: string; anchor: string } | null {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(href)) return null;
  const hash = href.indexOf('#');
  const raw = hash === -1 ? href : href.slice(0, hash);
  if (!/\.(?:html|md)$/i.test(raw)) return null;
  const undo = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s; // a stray % is the name's own
    }
  };
  return { file: undo(raw), anchor: hash === -1 ? '' : undo(href.slice(hash)) };
}

const nameOf = (file: string) => file.slice(file.lastIndexOf('/') + 1).replace(/\.(?:html|md)$/i, '');

/** The path in the library of a file that the note at `from` names relative to itself. */
export function pathFrom(from: string, file: string): string {
  const out = from.split('/').slice(0, -1);
  for (const step of file.split('/')) {
    if (step === '..') out.pop();
    else if (step && step !== '.') out.push(step);
  }
  return out.join('/');
}

/** A block's inner HTML with each link to a note as the [[link]] it stands for. */
export function linksAsWiki(inner: string): string {
  return inner.replace(LINK, (whole, attrs: string, shown: string) => {
    const to = noteHref(attr(attrs, 'href') ?? '');
    if (!to) return whole;
    const target = nameOf(to.file) + to.anchor;
    return textOf(shown) === target ? `[[${escapeHtml(target)}]]` : `[[${escapeHtml(target)}|${shown}]]`;
  });
}

/** A block's words with its links to notes written as [[links]]. */
export const linkedText = (inner: string): string => textOf(linksAsWiki(inner));

/** A file or folder name as an address writes it: escaped, but for the comma, which hoard's converter leaves as it is. */
export const addressStep = (name: string): string => encodeURIComponent(name).replace(/%2C/g, ',');

/** The address of one page in a link from another, both named by their paths in the library. */
export function hrefTo(from: string, to: string, anchor = ''): string {
  const [a, b] = [from.split('/').slice(0, -1), to.split('/')];
  let same = 0;
  while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++;
  const steps = [...a.slice(same).map(() => '..'), ...b.slice(same).map(addressStep)];
  const tail = anchor ? `#${addressStep(anchor.replace(/^#/, ''))}` : '';
  return steps.join('/') + tail;
}

/** An <a> from one page to another. */
export function linkTo(from: string, to: string, shown: string, anchor = ''): string {
  return `<a href="${escapeAttr(hrefTo(from, to, anchor))}">${escapeHtml(shown)}</a>`;
}

// ---- properties --------------------------------------------------------------------------

/** Names a web page's own machinery uses, which are no property of the note. */
const NOT_PROPERTIES = new Set(['viewport', 'color-scheme', 'theme-color', 'robots', 'referrer', 'generator', 'application-name']);
/** Properties that are lists even when the note holds one value. */
const LISTS = new Set(['aliases', 'tags', 'topics', 'role']);
const PLAIN = /^(?:\d{4}-\d\d-\d\d|\d+)$/;
const scalar = (value: string) => (PLAIN.test(value) ? value : JSON.stringify(value));

interface Property {
  name: string;
  sub: string;
  value: string;
  /** The file a topic's <link> leads to, as the tag writes it. */
  to?: string;
}
/** One tag of the head that holds a property, and where the tag is; `sub` is the name of a nested one after its dot. */
export interface PropertyTag extends Property { at: number; end: number }

/** The topic a <link rel="topic"> names, or null for any other link. */
function topicIn(attrs: string): Property | null {
  const to = attr(attrs, 'rel')?.toLowerCase() === 'topic' ? noteHref(attr(attrs, 'href') ?? '') : null;
  return to && { name: 'topics', sub: '', value: `[[${nameOf(to.file)}]]`, to: to.file };
}

/** The property a <meta name content> holds, a dot parting a nested name, or null for the page's own machinery. */
function propertyIn(attrs: string): Property | null {
  const full = attr(attrs, 'name');
  if (!full || NOT_PROPERTIES.has(full.toLowerCase())) return null;
  const [name, sub] = full.includes('.') ? [full.slice(0, full.indexOf('.')), full.slice(full.indexOf('.') + 1)] : [full, ''];
  return { name, sub, value: attr(attrs, 'content') ?? '' };
}

/** The tags of the head that hold the note's properties, in order. */
export function* propertyTags(html: string): Generator<PropertyTag> {
  const body = html.search(/<body\b/i);
  const head = body === -1 ? html : html.slice(0, body);
  const next = tagFinder(head);
  for (let m = next(0); m; m = next(m.end)) {
    if (m.closes || (m.tag !== 'meta' && m.tag !== 'link')) continue;
    const found = m.tag === 'link' ? topicIn(m.attrs) : propertyIn(m.attrs);
    if (found) yield { ...found, at: m.at, end: m.end };
  }
}

/** Each property as one line of YAML, with where in the file it is first given. */
function yamlLines(html: string): { at: number; line: string }[] {
  const byName = Map.groupBy(propertyTags(html), (p) => p.name);
  return [...byName].map(([name, rows]) => {
    const nested = rows.filter((r) => r.sub);
    const values = rows.map((r) => scalar(r.value));
    const value = nested.length ? `{${nested.map((r) => `${JSON.stringify(r.sub)}: ${scalar(r.value)}`).join(', ')}}`
      : LISTS.has(name) || rows.length > 1 ? `[${values.join(', ')}]` : values[0]!;
    return { at: rows[0]!.at, line: `${/^[A-Za-z_][\w-]*$/.test(name) ? name : JSON.stringify(name)}: ${value}` };
  });
}

/** The note's properties as frontmatter would hold them; {} for none. Throws FrontmatterError when they do not read. */
export function noteProperties(html: string): Frontmatter {
  const lines = yamlLines(html).map((p) => p.line);
  return lines.length ? split(`---\n${lines.join('\n')}\n---\n`).fm ?? {} : {};
}

// ---- the note as Markdown ----------------------------------------------------------------

const MARKS: readonly [RegExp, string][] = [[/<\/?(?:strong|b)>/gi, '**'], [/<\/?(?:em|i)>/gi, '*'], [/<\/?(?:s|del)>/gi, '~~'], [/<\/?mark>/gi, '==']];

/** Words as inline code: between two marks when they hold one themselves. */
const asCode = (words: string) => (words.includes('`') ? `\`\` ${words} \`\`` : `\`${words}\``);

function inlineMarkdown(inner: string): string {
  let out = linksAsWiki(inner).replace(/<br\s*\/?>/gi, ' ').replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, words: string) => asCode(words));
  for (const [tag, mark] of MARKS) out = out.replace(tag, mark);
  return textOf(out).replace(/\s+/g, ' ').trim();
}

function blockMarkdown(b: NoteBlock, opensCallout: boolean): string {
  // words a quotation may be from, on the one line the block has
  if (b.kind === 'code') return asCode(b.text.replace(/\s+/g, ' ').trim());
  const words = inlineMarkdown(b.inner);
  if (b.kind === 'cell') return `| ${words} |`;
  const quote = b.quoted ? `> ${opensCallout ? `[!${b.callout}] ` : ''}` : '';
  if (b.kind === 'li') return `${quote}${'  '.repeat(Math.max(0, b.depth - 1))}${b.number === null ? '-' : `${b.number}.`} ${words}`;
  return b.kind === 'p' || b.kind === 'quote' ? quote + words : `${quote}${'#'.repeat(Number(b.kind[1]))} ${words}`;
}

/** Where a line of Markdown comes from: where its words start in the file, and where they end. */
interface Source { at: number; end: number; line: string }

/** The blocks as Markdown lines, a table row's cells on one, each with where it sits in the file. */
function bodyLines(html: string): Source[] {
  const out: Source[] = [];
  let before: NoteBlock | null = null;
  for (const b of noteBlocks(html)) {
    const line = blockMarkdown(b, !!b.callout && before?.callout !== b.callout);
    const last = out.at(-1);
    if (last && b.row !== -1 && before?.row === b.row) {
      last.line += line.slice(1);
      last.end = b.end;
    } else out.push({ at: b.start, end: b.end, line });
    before = b;
  }
  return out;
}

/** The Markdown a note stands for, and for each of its lines the file's lines it holds the words of, from 0. */
export interface NoteSources {
  text: string;
  lines: [first: number, last: number][];
}

/**
 * The Markdown note an HTML note stands for, for the checks that read Markdown. Each line
 * keeps the number it has in the file, so a finding points at the right one. A file that
 * leaves no room for that (its head and first words share a line, say) comes out packed,
 * a block to a line.
 */
export function noteSources(html: string): NoteSources {
  const front = yamlLines(html);
  const body = bodyLines(html);
  const starts = [0];
  for (let i = html.indexOf('\n'); i !== -1; i = html.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineOf = (at: number) => starts.findLastIndex((s) => s <= at);
  const lastFront = Math.max(0, ...front.map((p) => lineOf(p.at)));
  const firstBody = body.length ? lineOf(body[0]!.at) : starts.length;
  const roomy = front.every((p) => lineOf(p.at) > 0) && firstBody - lastFront > 1;
  const span = ({ at, end }: Source): [number, number] => [lineOf(at), lineOf(Math.max(at, end - 1))];
  if (front.length && !roomy) {
    const heads = front.map((p): [number, number] => [lineOf(p.at), lineOf(p.at)]);
    return {
      text: `---\n${front.map((p) => p.line).join('\n')}\n---\n${body.map((b) => b.line).join('\n')}\n`,
      lines: [[0, 0], ...heads, [0, 0], ...body.map(span)],
    };
  }
  const out = starts.map((_, i) => ({ line: '', from: [i, i] as [number, number] }));
  for (const p of front) {
    const slot = out[lineOf(p.at)]!;
    slot.line = slot.line ? `${slot.line}\n${p.line}` : p.line;
  }
  for (const b of body) {
    const [first, last] = span(b);
    const slot = out[first]!;
    slot.line = slot.line ? `${slot.line} ${b.line}` : b.line;
    slot.from = [first, Math.max(last, slot.from[1])];
  }
  if (front.length) {
    out[0]!.line = '---';
    out[firstBody - 1]!.line = '---';
    if (!body.length) out.push({ line: '', from: [0, 0] }); // the closing --- is only read as one with a line after it
  }
  return {
    text: out.map((slot) => slot.line).join('\n'),
    // a slot holding two properties is two lines of the text
    lines: out.flatMap((slot) => slot.line.split('\n').map(() => slot.from)),
  };
}

export const noteMarkdown = (html: string): string => noteSources(html).text;
