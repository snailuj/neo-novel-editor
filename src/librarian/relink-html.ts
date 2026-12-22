// Link repair over ordinary HTML notes, ported from hoard's relink.py. What is broken or
// loose in one: a [[link]] still typed although its page exists, an <a href> or topic whose
// file has moved, and a name a rename map swaps. A rewrite replaces only the bytes of its
// link, and the words a reader sees change only where a map changes them, which is checked
// before the new text is handed back. Pure: the caller reads and writes.
import { decode, escapeAttr, escapeHtml, hrefTo, noteBlocks, noteHref, pathFrom, propertyTags, textOf } from './html-note.ts';
import { WIKILINK, fileKey, key, pageName, withoutExtension } from './links.ts';
import { getLogger } from './log.ts';
import { propertyTag } from './note-props.ts';
import type { PageIndex } from './page-index.ts';
import { type LinkMap, type Owner, type Rewrite, type Rewritten, type Target, splice } from './relink.ts';
import { HOARD_LAYOUT, type Layout, startsWithAny } from './scheme.ts';
import { type Note, zoneOf } from './vault.ts';

const log = getLogger('librarian.relink');

const nfc = (s: string) => s.normalize('NFC');

// ---- which page a name leads to ----------------------------------------------------------

const REFUSALS = {
  none: 'leads to no page',
  contested: 'names more than one page',
  ghost: 'leads into _deprecated/',
  outside: "is an alias of a page outside the librarian's folders",
} as const;

export type Found = { page: string; why?: undefined } | { page?: undefined; why: keyof typeof REFUSALS };
export type Find = (name: string) => Found;

/** Whether `rel` sits at the path a link writes, whole or as a tail of it. */
function atPath(rel: string, name: string): boolean {
  const [held, written] = [rel, name].map((s) => nfc(`/${s}`).toLowerCase()) as [string, string];
  return held.endsWith(written) || withoutExtension(held).endsWith(withoutExtension(written));
}

/**
 * The page a name leads to: by basename or path, or else by an alias that only one page has.
 * Unlike PageIndex.resolve it says when two pages answer, since a link written for the
 * wrong one would look right.
 */
export function pageFinder(notes: readonly Note[], attachments: Iterable<string>, index: PageIndex,
  layout: Layout = HOARD_LAYOUT): Find {
  const named = new Map<string, string[]>();
  const add = (k: string, rel: string) => named.set(k, [...(named.get(k) ?? []), rel]);
  for (const [rel] of notes) add(key(rel), rel);
  for (const rel of attachments) add(fileKey(rel), rel);
  const twice = new Set(index.collisions().filter((c) => c.kind === 'alias-alias').map((c) => key(c.name)));
  const ghost = (rel: string) => rel.startsWith(layout.deprecatedDir);
  const byAlias = (name: string): Found => {
    if (twice.has(key(name))) return { why: 'contested' };
    const page = index.resolveAlias(name)?.relpath;
    if (page === undefined) return { why: 'none' };
    if (ghost(page)) return { why: 'ghost' };
    return zoneOf(page, layout) === 'librarian' ? { page } : { why: 'outside' };
  };
  return (name) => {
    const all = named.get(key(name)) ?? named.get(fileKey(name)) ?? [];
    const here = name.includes('/') ? all.filter((rel) => atPath(rel, name)) : all;
    const live = here.filter((rel) => !ghost(rel));
    if (live.length) return live.length > 1 ? { why: 'contested' } : { page: live[0]! };
    if (here.length) return { why: 'ghost' };
    return name.includes('/') ? { why: 'none' } : byAlias(name);
  };
}

// ---- the markup --------------------------------------------------------------------------

// A comment, or an element whose content is not the note's words, is one token, so nothing in it is a tag.
const TOKEN = /<!--[\s\S]*?(?:-->|$)|<(script|style|template|title|noscript|textarea)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<!doctype[^>]*>|<(\/?)([a-z][a-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const TAG_SPLIT = /(<(?:[^>"']|"[^"]*"|'[^']*')*>)/;
const VOID = new Set(['area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'source', 'track', 'wbr']);

interface Element {
  tag: string;
  attrs: string;
  attrsAt: number;
  /** Where the element opens, where its content starts and ends, and where it ends. */
  at: number;
  inner: number;
  close: number;
  end: number;
}

/** The elements of the given kinds, in the order they open; one never closed runs to the end. */
function elements(html: string, tags: ReadonlySet<string>): Element[] {
  const found: Element[] = [];
  const open: Element[] = [];
  for (const m of html.matchAll(TOKEN)) {
    const tag = m[3]?.toLowerCase();
    if (tag === undefined || !tags.has(tag)) continue;
    if (m[2]) {
      const at = open.findLastIndex((e) => e.tag === tag);
      if (at !== -1) Object.assign(open.splice(at, 1)[0]!, { close: m.index, end: m.index + m[0].length });
    } else {
      const element = {
        tag, attrs: m[4] ?? '', attrsAt: m.index + 1 + tag.length, at: m.index,
        inner: m.index + m[0].length, close: html.length, end: html.length,
      };
      found.push(element);
      open.push(element);
    }
  }
  return found;
}

const ATTR = /([^\s"'>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;

/** One attribute of a tag: where its value sits among the attributes, its quote, and the value as written. */
function attribute(attrs: string, name: string): { at: number; end: number; quote: string; raw: string } | null {
  for (const m of attrs.matchAll(ATTR)) {
    if (m[1]!.toLowerCase() !== name || m[2] === undefined) continue;
    const quote = m[2][0] === '"' || m[2][0] === "'" ? m[2][0] : '';
    const end = m.index + m[0].length;
    return { at: end - m[2].length, end, quote, raw: quote ? m[2].slice(1, -1) : m[2] };
  }
  return null;
}

/** Whether every tag that opens in a fragment closes in it, and none closes that it did not open. */
function balanced(fragment: string): boolean {
  const open: string[] = [];
  for (const m of fragment.matchAll(TOKEN)) {
    const tag = m[3]?.toLowerCase();
    if (tag === undefined || VOID.has(tag) || m[4]!.endsWith('/')) continue;
    if (!m[2]) open.push(tag);
    else if (open.pop() !== tag) return false;
  }
  return !open.length;
}

// ---- typed links -------------------------------------------------------------------------

/** A [[link]] typed as text: where it sits in the file, its parts as a reader sees them, and the file's own bytes for the words it shows. */
interface Typed {
  at: number;
  end: number;
  embed: string;
  target: string;
  anchor: string;
  piped: boolean;
  words: string;
  wordsAt: number;
  /** Why the markup around it stops a rewrite, or null. */
  stuck: string | null;
}

const PIECE = /(<(?:[^>"']|"[^"]*"|'[^']*')*>)|&(?:#x[0-9a-f]+|#\d+|[a-z]+);|[\s\S]/gi;

/** A block's text, tags left out and entities read, each unit with the file positions it came from; masked words are blanked. */
function textWithPlaces(html: string, start: number, end: number, masked: readonly Element[]): { text: string; from: number[]; to: number[] } {
  let text = '';
  const from: number[] = [];
  const to: number[] = [];
  const near = masked.filter((e) => e.inner < end && e.close > start);
  for (const m of html.slice(start, end).matchAll(PIECE)) {
    if (m[1]) continue;
    const at = start + m.index;
    const hidden = near.some((e) => at >= e.inner && at < e.close);
    for (const unit of (hidden ? '\u0001' : decode(m[0])).split('')) {
      text += unit;
      from.push(at);
      to.push(at + m[0].length);
    }
  }
  return { text, from, to };
}

function stuckBy(html: string, at: number, end: number, wordsAt: number, words: string): string | null {
  if (/<a[\s>]/i.test(words)) return 'has a link inside it';
  const around = html.slice(at, wordsAt) + html.slice(wordsAt + words.length, end);
  return around.includes('<') || !balanced(words) ? 'has markup inside its brackets' : null;
}

function typedAt(html: string, m: RegExpExecArray, { text, from, to }: ReturnType<typeof textWithPlaces>): Typed {
  const { embed, target, anchor = '', display } = m.groups as Record<string, string>;
  const last = m.index + m[0].length - 1;
  const bar = display === undefined ? -1 : text.indexOf('|', m.indices!.groups!['display']![0]);
  // an empty display shows nothing of its own: the link reads as its target
  const piped = bar !== -1 && text.slice(bar + 1, last - 1).trim() !== '';
  const at = from[m.index]!;
  const end = to[last]!;
  let wordsAt = piped ? to[bar]! : to[m.index + embed!.length + 1]!;
  let words = html.slice(wordsAt, from[piped || bar === -1 ? last - 1 : bar]);
  if (!piped) {
    wordsAt += words.length - words.trimStart().length;
    words = words.trim();
  }
  return { at, end, embed: embed!, target: target!, anchor, piped, words, wordsAt, stuck: stuckBy(html, at, end, wordsAt, words) };
}

/** Every link typed in the note's text: none in code, pre, a comment, an attribute or another link. */
function typedLinks(html: string): Typed[] {
  const masked = elements(html, new Set(['a', 'code', 'pre']));
  return noteBlocks(html).filter((b) => b.kind !== 'code' && b.inner.includes(']')).flatMap((b) => {
    const places = textWithPlaces(html, b.start, b.end, masked);
    const links = new RegExp(WIKILINK.source, 'dgu');
    return [...places.text.matchAll(links)].map((m) => typedAt(html, m, places));
  });
}

// ---- the check ---------------------------------------------------------------------------

/** One replacement in the file, and the words a reader is to see in its place. */
export interface Edit {
  at: number;
  end: number;
  next: string;
  seen: string;
}

/** The words of the note's body, each typed link counted as what it shows. */
function readerText(html: string): string {
  const shown = typedLinks(html).filter((t) => !t.embed && t.stuck === null)
    .map((t): [[number, number], string] => [[t.at, t.end], t.words]);
  const read = splice(html, shown);
  return textOf(read.slice(Math.max(0, read.search(/<body\b/i))));
}

/** Throws where the edits would leave a reader other words than each says it does. */
export function assertSameWords(html: string, edits: readonly Edit[], relpath: string): void {
  const marked = splice(html, edits.map((e, i) => [[e.at, e.end], `\u0000${i}\u0000`]));
  // eslint-disable-next-line no-control-regex
  const wanted = readerText(marked).replace(/\u0000(\d+)\u0000/g, (_, i: string) => edits[Number(i)]!.seen);
  const got = readerText(splice(html, edits.map((e) => [[e.at, e.end], e.next])));
  if (got !== wanted) throw new Error(`relink: the rewrite changed the words of ${relpath}; nothing written`);
}

// ---- the rewrites ------------------------------------------------------------------------

export interface HtmlOptions {
  mapping: LinkMap;
  find: Find;
  /** Whether a file is in the library, by its path there. */
  exists: (relpath: string) => boolean;
  /** Whose rewrites to keep; all when null or not given. */
  owners?: ReadonlySet<Owner> | null;
  /** Touch mapped names only. */
  mapOnly?: boolean;
  layout?: Layout;
}

interface Pending extends Edit {
  where: Rewrite['where'];
}

/** What one note's rewrite works with, and what it gathers. */
interface Work extends HtmlOptions {
  relpath: string;
  html: string;
  pending: Pending[];
  notes: string[];
}

const lineOf = (html: string, at: number) => html.slice(0, at).split('\n').length;

function leave({ notes, relpath, html }: Work, at: number, what: string, why: string): void {
  notes.push(`${relpath}:${lineOf(html, at)}: not rewritten: ${what} ${why}`);
}

/** The map's entry for a name as written, noting a name that only case keeps from matching. */
function mapped(work: Work, name: string, at: number): Target | undefined {
  const target = work.mapping.get(nfc(name));
  if (!target) {
    for (const old of work.mapping.keys()) {
      if (key(name) === key(old) && nfc(name) !== old) {
        work.notes.push(`map: [[${name}]] matches '${old}' by case only -- not swapped (${work.relpath}:${lineOf(work.html, at)})`);
      }
    }
  }
  return target;
}

/** What the words shown become under a rename, where they were just the old name; null where they stay. */
function renamed(words: string, old: string, anchor: string, { name, pipe, display }: Target): string | null {
  if (pipe) return null;
  const shown = nfc(textOf(words).trim());
  if (shown === nfc(old)) return display ?? name;
  return anchor && shown === nfc(old + anchor) ? name + anchor : null;
}

/** The words with their one run of text replaced, the tags about it kept; null where tags split it. */
function reword(words: string, to: string): string | null {
  const parts = words.split(TAG_SPLIT);
  const runs = parts.flatMap((part, i) => (i % 2 === 0 && part.trim() ? [i] : []));
  if (runs.length !== 1) return null;
  const run = parts[runs[0]!]!;
  parts[runs[0]!] = run.replace(run.trim(), () => escapeHtml(to));
  return parts.join('');
}

/** The words of a link under a map entry. */
function newWords(work: Work, words: string, old: string, anchor: string, target: Target, at: number): string {
  const to = renamed(words, old, anchor, target);
  if (to === null) return words;
  const got = reword(words, to);
  if (got === null) work.notes.push(`${work.relpath}:${lineOf(work.html, at)}: the words ${words} keep the old name: markup splits it`);
  return got ?? words;
}

/** A link still typed, to `name`, showing `words`; the pipe is left out where the words are the name. */
function typedForm(embed: string, name: string, words: string, piped: boolean): string {
  const bare = !piped || (!embed && words === escapeHtml(name));
  return `${embed}[[${escapeHtml(name)}${bare ? '' : `|${words}`}]]`;
}

const anchorTag = (work: Work, page: string, anchor: string, words: string) =>
  `<a href="${escapeAttr(hrefTo(work.relpath, page, anchor))}">${words}</a>`;

function typedMapped(work: Work, t: Typed, target: Target): void {
  const found = work.find(target.name);
  const raw = work.html.slice(t.at, t.end);
  if (found.why === 'ghost') return leave(work, t.at, raw, REFUSALS.ghost);
  const renaming = !t.piped && !target.pipe;
  const name = t.anchor ? target.name + t.anchor : target.display ?? target.name;
  const words = renaming ? reword(t.words, name) ?? escapeHtml(name) : newWords(work, t.words, t.target, t.anchor, target, t.at);
  let next: string;
  if (found.page !== undefined && !t.embed) next = anchorTag(work, found.page, t.anchor, words);
  else {
    if (found.why === 'contested' || found.why === 'outside') leave(work, t.at, `[[${target.name}]]`, REFUSALS[found.why]);
    next = typedForm(t.embed, target.name + t.anchor, words, t.embed ? t.piped : true);
  }
  work.pending.push({ at: t.at, end: t.end, next, seen: textOf(t.embed ? next : words), where: 'body' });
}

function typedLink(work: Work, t: Typed): void {
  const raw = work.html.slice(t.at, t.end);
  if (t.stuck !== null) return leave(work, t.at, raw, t.stuck);
  const target = mapped(work, t.target, t.at);
  if (target) return typedMapped(work, t, target);
  if (work.mapOnly) return;
  if (t.embed) return leave(work, t.at, raw, 'is an embed, which no link stands for');
  const found = work.find(t.target);
  if (found.page !== undefined) {
    work.pending.push({ at: t.at, end: t.end, next: anchorTag(work, found.page, t.anchor, t.words), seen: textOf(t.words), where: 'body' });
  } else if (found.why !== 'none') leave(work, t.at, raw, REFUSALS[found.why]);
}

// ---- links by address --------------------------------------------------------------------

/** Whether a relative path goes above the library's folder, which pathFrom would quietly stop at. */
function climbsOut(from: string, file: string): boolean {
  let depth = from.split('/').length - 1;
  for (const step of file.split('/')) {
    if (step === '..') depth -= 1;
    else if (step && step !== '.') depth += 1;
    if (depth < 0) return true;
  }
  return false;
}

/** A tag's href to a note that is not there, taken apart; null for a link to leave be. */
function missingLink(work: Work, attrs: string) {
  const href = attribute(attrs, 'href');
  const to = href && noteHref(decode(href.raw));
  if (!href || !to || (!climbsOut(work.relpath, to.file) && work.exists(pathFrom(work.relpath, to.file)))) return null;
  return { href, name: pageName(to.file), anchor: to.anchor };
}

type Missing = NonNullable<ReturnType<typeof missingLink>>;

/** The tag with its href led to `page`, the #fragment as it was written. */
function ledTo(work: Work, tag: string, attrsFrom: number, { href }: Missing, page: string): string {
  const hash = href.raw.search(/(?<!&)#/);
  const address = hrefTo(work.relpath, page);
  const quote = href.quote === "'" && !address.includes("'") ? "'" : '"';
  const value = `${quote}${escapeAttr(address)}${hash === -1 ? '' : href.raw.slice(hash).replaceAll('"', '&quot;')}${quote}`;
  return tag.slice(0, attrsFrom + href.at) + value + tag.slice(attrsFrom + href.end);
}

/** Whether a link's words can stand in a typed link and read the same. */
function typable(words: string, inCode: boolean): boolean {
  const text = textOf(words);
  return !inCode && !!text.trim() && !/[\]\n]|\[\[/.test(words) && !/<a[\s>]/i.test(words);
}

/** An <a> to a page a map names but nobody has made: the typed link it becomes, or null. */
function backToTyped(work: Work, a: Element, link: Missing, target: Target, words: string): Pending | null {
  const inCode = elements(work.html, new Set(['code', 'pre'])).some((e) => a.at >= e.inner && a.at < e.close);
  const next = newWords(work, words, link.name, link.anchor, target, a.at);
  const name = target.name + link.anchor;
  if (!typable(next, inCode)) return null;
  return { at: a.at, end: a.end, next: typedForm('', name, next, true), seen: textOf(next), where: 'body' };
}

function addressLink(work: Work, a: Element): void {
  const link = missingLink(work, a.attrs);
  if (!link) return;
  const target = mapped(work, link.name, a.at);
  if (!target && work.mapOnly) return;
  const found = work.find(target?.name ?? link.name);
  const open = work.html.slice(a.at, a.inner);
  const words = work.html.slice(a.inner, a.close);
  if (found.page !== undefined) {
    const shown = target ? newWords(work, words, link.name, link.anchor, target, a.at) : words;
    const next = ledTo(work, open, a.attrsAt - a.at, link, found.page) + shown + work.html.slice(a.close, a.end);
    work.pending.push({ at: a.at, end: a.end, next, seen: textOf(shown), where: 'body' });
    return;
  }
  if (!target || found.why !== 'none') return leave(work, a.at, open, REFUSALS[found.why]);
  const typed = backToTyped(work, a, link, target, words);
  if (typed) work.pending.push(typed);
  else leave(work, a.at, open, 'cannot be written as a typed link; edit it by hand');
}

// ---- topics ------------------------------------------------------------------------------

const TOPIC = /^\[\[([^\]|#^]+)\]\]$/;

function topicEdit(work: Work, at: number, end: number, next: string): void {
  work.pending.push({ at, end, next, seen: '', where: 'topics' });
}

/** The tag a topic takes under a new name: a link to its page, else the name alone. */
function topicTag(work: Work, name: string, page: string | undefined): string {
  return propertyTag('topics', `[[${name}]]`, { path: work.relpath, find: () => page ?? null });
}

/** A <link rel="topic"> whose file is not there. */
function topicLink(work: Work, at: number, raw: string): void {
  const link = missingLink(work, raw.slice('<link'.length));
  if (!link) return;
  const target = mapped(work, link.name, at);
  if (!target && work.mapOnly) return;
  const found = work.find(target?.name ?? link.name);
  if (found.page !== undefined) return topicEdit(work, at, at + raw.length, ledTo(work, raw, '<link'.length, link, found.page));
  if (target && found.why === 'none') return topicEdit(work, at, at + raw.length, topicTag(work, target.name, undefined));
  leave(work, at, raw, REFUSALS[found.why]);
}

/** A topic that holds more than a name (a display, a heading) is the writer's to edit, where it would otherwise change. */
function topicWithMore(work: Work, at: number, value: string): void {
  const inner = new RegExp(WIKILINK.source, 'u').exec(value)?.groups?.['target'];
  if (inner !== undefined && (work.mapping.has(nfc(inner)) || (!work.mapOnly && work.find(inner).page !== undefined))) {
    leave(work, at, `topic ${value}`, 'is more than a name; edit it by hand');
  }
}

/** A <meta name="topics"> that holds a name: a link once the name has a page, or the map's new name. */
function topicName(work: Work, at: number, raw: string, value: string): void {
  const name = TOPIC.exec(value)?.[1]?.trim();
  if (name === undefined) return topicWithMore(work, at, value);
  const target = mapped(work, name, at);
  if (!target && work.mapOnly) return;
  const wanted = target?.name ?? name;
  const found = work.find(wanted);
  const tag = () => topicEdit(work, at, at + raw.length, topicTag(work, wanted, found.page));
  if (found.page !== undefined) return tag();
  // a name nobody has made a page for is an outline: only a map changes it
  if (found.why === 'ghost' || (found.why !== 'none' && !target)) return leave(work, at, `[[${wanted}]]`, REFUSALS[found.why]);
  if (!target) return;
  if (found.why !== 'none') leave(work, at, `[[${wanted}]]`, REFUSALS[found.why]);
  tag();
}

function topics(work: Work): void {
  for (const { name, sub, value, at, end } of propertyTags(work.html)) {
    if (name !== 'topics' || sub) continue;
    const raw = work.html.slice(at, end);
    if (/^<link/i.test(raw)) topicLink(work, at, raw);
    else topicName(work, at, raw, value);
  }
}

// ---- one note ----------------------------------------------------------------------------

/** Whose words a rewrite at `at` sits in. */
function ownerOf(relpath: string, html: string, layout: Layout): (p: Pending) => Owner {
  const human = elements(html, new Set(['blockquote']))
    .filter((e) => attribute(e.attrs, 'data-callout')?.raw.toLowerCase() === 'human');
  const authorBody = startsWithAny(relpath, layout.authorBodyDirs);
  return ({ where, at }) => {
    if (where === 'topics') return 'librarian';
    if (authorBody) return 'author-body';
    return human.some((e) => at >= e.at && at < e.end) ? 'human-span' : 'librarian';
  };
}

/**
 * One HTML note with its links repaired and its mapped names swapped: the new text, every
 * rewrite made, and notes for what was left alone and why. Every byte outside a rewrite
 * stays. Throws where a rewrite would change what a reader sees other than by a map.
 */
export function rewriteHtml(relpath: string, html: string, options: HtmlOptions): Rewritten {
  const work: Work = { ...options, relpath, html, pending: [], notes: [] };
  topics(work);
  typedLinks(html).forEach((t) => typedLink(work, t));
  elements(html, new Set(['a'])).forEach((a) => addressLink(work, a));

  const owner = ownerOf(relpath, html, options.layout ?? HOARD_LAYOUT);
  const kept = work.pending.filter((p) => options.owners?.has(owner(p)) ?? true).sort((a, b) => a.at - b.at);
  if (!kept.length) return { text: html, rewrites: [], notes: work.notes };
  assertSameWords(html, kept, relpath);
  const rewrites = kept.map((p): Rewrite => ({
    relpath, lineno: lineOf(html, p.at), where: p.where, owner: owner(p), old: html.slice(p.at, p.end), new: p.next,
  }));
  return { text: splice(html, kept.map((p) => [[p.at, p.end], p.next])), rewrites, notes: work.notes };
}

// ---- writing -----------------------------------------------------------------------------

export interface Disk {
  read: (relpath: string) => string;
  write: (relpath: string, text: string) => void;
  rewrite: (relpath: string, html: string) => Rewritten;
}

/**
 * Writes every planned note, reading each again first: one whose rewrites are no longer the
 * planned number changed under the run (a sync landing an edit) and is refused.
 */
export function applyRewrites(planned: readonly Rewrite[], { read, write, rewrite }: Disk): { applied: Rewrite[]; findings: string[] } {
  const counts = new Map<string, number>();
  for (const { relpath } of planned) counts.set(relpath, (counts.get(relpath) ?? 0) + 1);
  const applied: Rewrite[] = [];
  const findings: string[] = [];
  for (const [relpath, count] of counts) {
    const result = rewrite(relpath, read(relpath));
    if (result.rewrites.length !== count) {
      findings.push(`${relpath}: changed while this run was working on it (${count} rewrite(s) planned, `
        + `${result.rewrites.length} now); nothing written -- rerun once it has settled`);
      continue;
    }
    write(relpath, result.text);
    applied.push(...result.rewrites);
  }
  log.info(`relink: applied ${applied.length} rewrite(s) in ${counts.size - findings.length} file(s)`);
  return { applied, findings };
}
