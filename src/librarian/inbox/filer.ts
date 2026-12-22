// Filing one inbox note, given the calls only a model can make: hoard's ambient/filer.py
// for an HTML note. The words from <body> on stay where they are to the byte, but for the
// addresses that must change for links to lead where they led; the head is written anew,
// and what the old one said goes into provenance.legacy_frontmatter. Everything here is
// planning and checking: refusals come first and nothing is written. Pure.
import {
  type PropertyTag, escapeHtml, isHtmlNote, noteBlocks, noteMarkdown, noteProperties, propertyTags, textOf,
} from '../html-note.ts';
import { key, linksIn } from '../links.ts';
import * as lint from '../lint.ts';
import { movedNote, readdress } from '../note-address.ts';
import { propertyTag } from '../note-props.ts';
import { PageIndex } from '../page-index.ts';
import { pageFinder } from '../relink-html.ts';
import { byCodePoint, pyRepr } from '../py.ts';
import { type Scheme, startsWithAny } from '../scheme.ts';
import { type Note, includeNote } from '../vault.ts';
import { INBOX, MEDIA_MARKER_PREFIX, asPosix } from './clock.ts';
import { gateTakesWall } from './patterns.ts';
import { type View, type ViewInput, buildView, isEmpty, manifestState, secretsIn, topWall } from './facts.ts';

/** The note cannot be filed as asked; nothing on disk has changed. */
export class Refused extends Error {
  override name = 'Refused';
}

/** What planning asks of the vault. */
export interface FilingProbe {
  isFile(rel: string): boolean;
  exists(rel: string): boolean;
  /** A file's text exactly as it is; throws for one that is not UTF-8. */
  read(rel: string): string;
  sha(rel: string): string;
  uncommitted(rel: string): boolean;
  /** The day of the commit that added the note, following renames, or null. */
  created(rel: string): string | null;
  vault(): ViewInput;
}

export interface Filing {
  path: string;
  dest: string;
  /** The caller's judgement: the fields of the new page. */
  fields: unknown;
  now: Date;
}

export interface Plan {
  path: string;
  dest: string;
  src_sha256: string;
  text: string;
  legacy_moved: boolean;
  aliases_added: string[];
  created: string | null;
  relink_needed: string[];
  /** Pages whose addresses for the note change: the new file, and whether a typed [[link]] to the old name is left. */
  readdressed: Map<string, { text: string; typed: boolean }>;
  lint: string[];
  lint_fails: boolean;
}

/** Keys the caller may set besides the vocabulary's own; `modified` and `provenance` are not among them. */
const CALLER_PROVENANCE = ['author', 'published', 'url', 'generator'];
const KEY_ORDER = ['type', 'project', 'setting', 'draft_status', 'pipeline', 'stage', 'created', 'role', 'topics', 'tags',
  'aliases', 'format', 'wg-word-goal', 'wg-daily-word-goal'];

type Fields = Record<string, unknown>;

const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

function refuseUnless(ok: unknown, why: string): asserts ok {
  if (!ok) throw new Refused(why);
}

// ---- the fields ----------------------------------------------------------------------------

/** One value as the text of one tag. */
function oneLine(name: string, value: unknown): string {
  refuseUnless(typeof value === 'string' || typeof value === 'number', `${name} must be a string, a number or a list of them`);
  refuseUnless(!/[\r\n]/.test(String(value)), `${name} does not fit on one line`);
  return String(value);
}

function checkVocabulary(fields: Fields, scheme: Scheme): void {
  const unknown = Object.keys(fields).filter((k) => k !== 'provenance' && (k === 'modified' || !scheme.vocabulary.includes(k)));
  refuseUnless(!unknown.length, `fields outside the vocabulary or not the caller's to set: ${unknown.sort(byCodePoint).join(', ')}`);
  refuseUnless(scheme.types.includes(fields['type'] as string), `type must be one of ${[...scheme.types].sort(byCodePoint).join(', ')}`);
  const status = fields['draft_status'];
  refuseUnless(status === undefined || scheme.draftStatuses.includes(status as string), `draft_status ${pyRepr(status)} is not on the ladder`);
  const roles = fields['role'];
  // a scheme that names no role takes any
  refuseUnless(roles === undefined || (isStrings(roles) && (!scheme.roles.length || roles.every((r) => scheme.roles.includes(r)))),
    `role must be a list drawn from ${[...scheme.roles].sort(byCodePoint).join(', ') || 'any names'}`);
}

/** The caller's judgement calls, checked against the vocabulary. */
function checkFields(given: unknown, scheme: Scheme): Fields {
  refuseUnless(isObject(given), 'fields must be a JSON object');
  checkVocabulary(given, scheme);
  for (const name of ['topics', 'tags', 'aliases']) {
    refuseUnless(given[name] === undefined || isStrings(given[name]), `${name} must be a list of strings`);
  }
  for (const topic of (given['topics'] ?? []) as string[]) {
    refuseUnless(topic.startsWith('[[') && topic.endsWith(']]'), `topic ${pyRepr(topic)} is not a wikilink`);
  }
  refuseUnless(!('stage' in given) || given['type'] === 'project', 'stage is for project pages only');
  const provenance = given['provenance'] ?? {};
  refuseUnless(isObject(provenance) && Object.keys(provenance).every((k) => CALLER_PROVENANCE.includes(k)),
    `provenance may carry only ${CALLER_PROVENANCE.join(', ')}; origin, ingested, method and legacy_frontmatter are computed`);
  return given;
}

/** The tags a field stands for, as [name, value]: one for each value of a list, a dotted name for each part of a mapping. */
function pairs(name: string, value: unknown): [string, string][] {
  if (name === 'pipeline' && isObject(value)) return Object.entries(value).map(([k, v]) => [`${name}.${k}`, oneLine(name, v)]);
  return (Array.isArray(value) ? value : [value]).map((v) => [name, oneLine(name, v)]);
}

// ---- the old head ---------------------------------------------------------------------------

interface Legacy {
  /** What goes into the legacy value, or null. */
  value: string | null;
  /** The note with what moved out of its body gone. */
  text: string;
}

type Span = Pick<PropertyTag, 'at' | 'end'>;

const plain = (text: string) => textOf(text).replace(/\s+/g, ' ').trim();

/** The note's <title> where it says something of its own: not a name the file has or had, and not the first heading. */
function ownTitle(html: string, names: readonly string[]): Span | null {
  const found = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html.slice(0, html.search(/<body\b/i)));
  const said = plain(found?.[1] ?? '');
  const heading = noteBlocks(html).find((b) => /^h[1-6]$/.test(b.kind));
  if (!found || !said || [...names, ...(heading ? [plain(heading.inner)] : [])].includes(said)) return null;
  return { at: found.index, end: found.index + found[0].length };
}

/** The whole lines that the tags stand on, in order, each line once. */
function wholeLines(html: string, tags: readonly Span[], eol: string): string {
  const ranges: [number, number][] = [];
  for (const { at, end } of tags) {
    const start = html.lastIndexOf('\n', at) + 1;
    const newline = html.indexOf('\n', end);
    const stop = newline === -1 ? html.length : newline;
    const last = ranges.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], stop);
    else ranges.push([start, stop]);
  }
  return ranges.map(([from, to]) => html.slice(from, to).replace(/\r$/, '')).join(eol);
}

/** Refuses a head that a new one would lose something of: anything but the doctype, charset, title and properties. */
function checkHead(html: string, tags: readonly PropertyTag[]): void {
  const body = html.search(/<body\b/i);
  refuseUnless(body > 0 && html[body - 1] === '\n', 'the note has no <body> tag on a line of its own; file it by hand');
  let rest = html.slice(0, body);
  for (const { at, end } of tags.toReversed()) rest = rest.slice(0, at) + rest.slice(end);
  rest = rest.replace(/^\ufeff|<!doctype html>|<meta charset=[^>]*>|<title>[\s\S]*?<\/title>|<\/?html>|<\/?head>/gi, '');
  refuseUnless(!rest.trim(), 'the head holds more than properties (a style, a script, a comment or a tag that is none), '
    + 'which a new head would lose; file it by hand');
}

const lineOf = (html: string, at: number) => html.slice(0, at).split('\n').length;

/**
 * The wall's lines, and the blank ones after them, moved out of the body. The legacy value is
 * all that leaves it, newlines at the ends aside: the commit gate compares the two byte for byte.
 */
function withoutWall(html: string, rel: string): Legacy {
  const wall = topWall('note.html', html);
  if (!wall) return { value: null, text: html };
  refuseUnless(wall.alone, 'the tag wall at the top of the body is not on lines of its own, so it cannot be moved; file it by hand');
  const end = wall.end + /^(?:[ \t]*\r?\n)*/.exec(html.slice(wall.end))![0].length;
  const moved = html.slice(wall.start, end);
  refuseUnless(gateTakesWall(html.slice(html.search(/<body\b/i), wall.start), moved), `${rel}: line ${lineOf(html, wall.start)}: the commit gate does not take `
    + 'this tag wall as one (it takes paragraphs of #tags, [[links]] and `Key:: value` lines, with line breaks and links and no other markup, '
    + 'right after the body tag or the first heading), so file it by hand');
  return { value: moved.replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, ''), text: html.slice(0, wall.start) + html.slice(end) };
}

/**
 * A head that keeps an old legacy value: the gate takes a filing that leaves it as it was
 * and adds nothing to it, so whatever else the head said would be lost.
 */
function keptLegacy(html: string, rel: string, tags: readonly PropertyTag[], title: Span | null): string | null {
  const held = tags.find((t) => t.name === 'provenance' && t.sub === 'legacy_frontmatter');
  if (!held) return null;
  refuseUnless(tags.length === 1 && !title, `${rel}: line ${lineOf(html, held.at)}: the head keeps an old legacy_frontmatter beside other properties or `
    + 'a title of its own, and the commit gate takes the old value unchanged with nothing added, so file it by hand');
  return held.value;
}

/**
 * What the note's head or tag wall said, and the note to move. One legacy source to a
 * filing, as the commit gate takes one.
 */
function splitLegacy(html: string, rel: string, names: readonly string[], eol: string): Legacy {
  const tags = [...propertyTags(html)];
  checkHead(html, tags);
  const title = ownTitle(html, names);
  if (!tags.length) {
    const wall = withoutWall(html, rel);
    if (!title) return wall;
    refuseUnless(wall.value === null, `${rel}: line ${lineOf(html, title.at)}: the note has a title of its own and a tag wall, `
      + 'and the commit gate takes one legacy source per filing, so file it by hand');
    return { value: wholeLines(html, [title], eol), text: html };
  }
  refuseUnless(!topWall('note.html', html), 'the note has both properties in its head and a tag wall or `Key::` run at the top '
    + 'of its body; the commit gate takes one legacy source per filing, so file it by hand');
  const provenance = tags.filter((t) => t.name === 'provenance').map((t) => t.sub);
  refuseUnless(!provenance.includes('legacy_frontmatter') || provenance.every((s) => s === 'legacy_frontmatter'),
    'the note has a legacy_frontmatter and other provenance, so it was filed before');
  const kept = keptLegacy(html, rel, tags, title);
  if (kept !== null) return { value: kept, text: html };
  return { value: wholeLines(html, [...tags, ...(title ? [title] : [])].sort((a, b) => a.at - b.at), eol), text: html };
}

// ---- the plan ---------------------------------------------------------------------------------

/** The note itself, checked: the refusals that need nothing but the note and the manifest. */
function readInbox(probe: FilingProbe, rel: string): { text: string; sha: string; vault: ViewInput } {
  refuseUnless(rel.startsWith(INBOX) && !rel.split('/').includes('..'), `${pyRepr(rel)} is not an inbox path`);
  refuseUnless(probe.isFile(rel), `${rel} is not a file in the inbox`);
  refuseUnless(!rel.startsWith(MEDIA_MARKER_PREFIX), 'a media marker is filed by ingesting its media, not by moving it');
  refuseUnless(!rel.endsWith('.md'), `${rel} is Markdown: convert it first with hoard's \`librarian convert-html --apply\` `
    + 'and commit that, because the conversion records who wrote each line');
  refuseUnless(rel.endsWith('.html'), 'only HTML notes are filed by this command; byte-copy an attachment by hand');
  let text: string;
  try {
    text = probe.read(rel);
  } catch (err) {
    throw new Refused(`${rel} is not UTF-8: ${(err as Error).message}`, { cause: err });
  }
  refuseUnless(isHtmlNote(text), `${rel} is not an HTML note`);
  const flagged = secretsIn(rel, text);
  refuseUnless(!flagged.length, `credential-shaped string on line ${flagged.join(', ')}; the author must move it before any copy is committed`);
  refuseUnless(!isEmpty(rel, text), `${rel} is empty`);
  const vault = probe.vault();
  const sha = probe.sha(rel);
  const state = manifestState(vault.records, rel, sha);
  refuseUnless(state !== 'ingested', `${rel} is already ingested with these bytes`);
  refuseUnless(state !== 'changed', `${rel} was ingested before with other bytes; a divergence is escalated to the author, never re-filed`);
  // words not yet committed would be staged as the librarian's
  refuseUnless(!probe.uncommitted(rel), `${rel} has uncommitted changes; commit them first`);
  return { text, sha, vault };
}

function checkDest(probe: FilingProbe, dest: string, { layout }: ViewInput): void {
  const zones = layout.librarianDirs.filter((d) => !layout.captureDirs.includes(d));
  refuseUnless(startsWithAny(dest, zones) && !dest.split('/').includes('..') && dest.endsWith('.html') && includeNote(dest, layout),
    `destination ${pyRepr(dest)} must be a .html path under ${zones.join(', ')}`);
  refuseUnless(!probe.exists(dest), `${dest} already exists`);
}

const stemOf = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1).replace(/\.html$/, '');

/** The files answering to a name, the note being filed aside. */
const holders = (view: View, name: string, rel: string) => (view.names.get(key(name)) ?? []).filter((p) => p !== rel);

/** The new page's properties, as [name, value], in hoard's order. */
function properties(filing: { rel: string; dest: string; now: Date }, fields: Fields, extra: Fields): [string, string][] {
  const block: Fields = { ...fields, ...extra };
  const provenance = { ...(block['provenance'] ?? {}) as Fields };
  const names = [...KEY_ORDER, ...Object.keys(block).filter((k) => !KEY_ORDER.includes(k) && k !== 'provenance')];
  const own = names.filter((n) => block[n] !== undefined).flatMap((n) => pairs(n, block[n]));
  const computed: [string, unknown][] = [['origin', filing.rel], ['ingested', filing.now.toISOString().slice(0, 10)], ['method', 'verbatim']];
  const given = Object.entries(provenance).map(([k, v]): [string, unknown] => [k, isStrings(v) ? v.join(', ') : v]);
  return [...own, ...[...computed, ...given].map(([k, v]): [string, string] => [`provenance.${k}`, oneLine(`provenance.${k}`, v)])];
}

const NOWHERE = '~/~/~/~/~/filing.html';
/** The note from <body> on, with every address written as it would be from one fixed place. */
function settled(html: string, at: string): string {
  const out = movedNote(html, at, NOWHERE);
  return out.slice(out.search(/<body\b/i));
}

/** The round trip: the words and where the links lead are the old ones, and the legacy value reads back whole. */
export function checkRoundTrip(page: string, filing: { rel: string; dest: string }, legacy: Legacy): void {
  const [got, was] = [settled(page, filing.dest), settled(legacy.text, filing.rel)];
  if (got !== was) {
    const lines = got.split('\n');
    const above = legacy.text.slice(0, legacy.text.search(/<body\b/i)).split('\n').length;
    const line = above + was.split('\n').findIndex((l, i) => l !== lines[i]);
    throw new Refused(`${filing.rel}: line ${line}: the filed page would not keep the body of the note as it is there, `
      + 'so nothing is written; file it by hand, or change that line first');
  }
  const read = (noteProperties(page)['provenance'] as Fields)['legacy_frontmatter'];
  if ((read ?? null) !== legacy.value) throw new Error(`filer: the new page does not keep the old head of ${filing.rel} whole; refusing to write`);
}

/** Every other page that names the note by address or, where its name changes, by a typed [[link]]. */
function linkers(probe: FilingProbe, view: View, rel: string, dest: string) {
  const renamed = key(stemOf(rel)) !== key(stemOf(dest));
  const typed = new Set(renamed ? (view.inbound.get(key(stemOf(rel))) ?? []).filter((p) => p !== rel) : []);
  const readdressed: Plan['readdressed'] = new Map();
  for (const [at] of view.notes) {
    if (at === rel || !at.endsWith('.html')) continue;
    const got = readdress(at, probe.read(at), rel, dest);
    if (!got.changed) continue;
    const left = renamed && linksIn(noteMarkdown(got.html)).some((t) => key(t) === key(stemOf(rel)));
    readdressed.set(at, { text: got.html, typed: left });
  }
  return { readdressed, relink_needed: [...new Set([...typed, ...readdressed.keys()])].sort(byCodePoint) };
}

/** Lint over the page as it would be, the note gone from the inbox. */
function lintPage(view: View, rel: string, dest: string, page: string): { findings: string[]; index: PageIndex } {
  const markdown = noteMarkdown(page);
  const notes: Note[] = [...view.notes.filter(([p]) => p !== rel), [dest, markdown]];
  const index = PageIndex.fromNotes(notes, view.attachments);
  // where the scheme names no role, the page's own are the ones it takes
  const scheme = view.scheme.roles.length ? view.scheme : { ...view.scheme, roles: (noteProperties(page)['role'] ?? []) as string[] };
  return { findings: lint.checkNote(dest, markdown, { index, scheme, layout: view.layout }), index };
}

/** Everything a filing would do, computed and checked, nothing written. */
export function planFiling(probe: FilingProbe, { path, dest: to, fields: given, now }: Filing): Plan {
  const rel = asPosix(path);
  const dest = asPosix(to);
  const { text, sha, vault } = readInbox(probe, rel);
  checkDest(probe, dest, vault);
  const fields = checkFields(given, vault.scheme);
  const view = buildView(vault);
  const [oldStem, stem] = [stemOf(rel), stemOf(dest)];
  const taken = holders(view, stem, rel);
  refuseUnless(!taken.length, `basename ${pyRepr(stem)} is taken by ${taken.join(', ')} (lint LK2)`);

  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const legacy = splitLegacy(text, rel, [oldStem, stem], eol);
  const aliases = [...((fields['aliases'] ?? []) as string[])];
  // every old name a page has carried is an alias on it, unless another page holds it
  const adds = key(oldStem) !== key(stem) && !aliases.includes(oldStem) && !holders(view, oldStem, rel).length;
  if (adds) aliases.push(oldStem);
  const created = fields['created'] === undefined ? probe.created(rel) : String(fields['created']);
  const props = properties({ rel, dest, now }, fields, {
    ...(aliases.length ? { aliases } : {}), ...(created === null ? {} : { created }),
  });

  // the note is leaving the inbox, so it contests no name
  const finder = pageFinder(view.notes.filter(([p]) => p !== rel), view.attachments, view.layout);
  const find = (name: string) => finder(name).page ?? null;
  const moved = movedNote(legacy.text, rel, dest);
  const head = (value: string | null) => [
    '<!doctype html>', '<meta charset="utf-8">', `<title>${escapeHtml(stem)}</title>`,
    ...props.map(([name, v]) => propertyTag(name, v, { path: dest, find })),
    ...(value === null ? [] : [propertyTag('provenance.legacy_frontmatter', value, { path: dest, find })]),
  ].join(eol);
  const page = `${head(legacy.value)}${eol}${moved.slice(moved.search(/<body\b/i))}`;
  checkRoundTrip(page, { rel, dest }, legacy);
  const { findings } = lintPage(view, rel, dest, page);
  return {
    path: rel, dest, src_sha256: sha, text: page,
    legacy_moved: legacy.value !== null,
    aliases_added: adds ? [oldStem] : [],
    created,
    ...linkers(probe, view, rel, dest),
    lint: findings,
    lint_fails: lint.fails(findings),
  };
}
