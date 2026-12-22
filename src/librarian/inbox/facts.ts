// What can be known about an inbox note without judgement, ported from hoard's
// ambient/facts.py: whether it must be held back from a model, the metadata at its top,
// and the fact sheet the work order carries. Facts only; nothing here files or names.
// An HTML note is read through noteMarkdown for links and words, and as itself for
// properties, tag walls and addresses. Pure.
import { createHash } from 'node:crypto';
import * as dangling from '../dangling.ts';
import { FrontmatterError, split } from '../frontmatter.ts';
import {
  type NoteBlock, decode, isHtmlNote, linkedText, noteBlocks, noteHref, noteMarkdown, noteProperties, openTags, pathFrom,
} from '../html-note.ts';
import { key, fileKey, linksIn, occurrences } from '../links.ts';
import { LIBRARIAN_CALLOUT } from '../lint.ts';
import { getLogger } from '../log.ts';
import type { ManifestRecordV1 } from '../manifest.ts';
import { PageIndex } from '../page-index.ts';
import { byCodePoint, pyStrip, splitlines } from '../py.ts';
import type { Layout, Scheme } from '../scheme.ts';
import { type Note, includeAttachment } from '../vault.ts';
import { MEDIA_MARKER_PREFIX, SETTLE_KEY } from './clock.ts';
import { isWallLine, secretLines } from './patterns.ts';

const log = getLogger('librarian.inbox');

export const isHtml = (rel: string, text: string) => rel.endsWith('.html') && isHtmlNote(text);
export const isNotePath = (rel: string) => /\.(?:md|html)$/.test(rel);
/** The note as the Markdown it stands for, with LF line ends. */
export const asMarkdown = (rel: string, text: string) => (isHtml(rel, text) ? noteMarkdown(text) : text).replace(/\r\n?/g, '\n');

/**
 * The lines that look like they hold a credential: the file's own, which is what the
 * commit gate reads, and those of the words as they show, where a tag may part a name
 * from its value.
 */
export function secretsIn(rel: string, text: string): number[] {
  const found = new Set(secretLines(text));
  for (const block of isHtml(rel, text) ? noteBlocks(text) : []) {
    const above = text.slice(0, block.start).split('\n').length - 1;
    for (const n of secretLines(block.text)) found.add(above + n);
  }
  return [...found].sort((a, b) => a - b);
}

// ---- holds: per file, recomputed on every pass -------------------------------------------

export interface MediaFields { file: string; size: string; sha256: string }

/** The file, size and sha256 a media arrival marker names, or null when one is missing. */
export function parseMarker(text: string): MediaFields | null {
  const found = Object.fromEntries([...text.matchAll(/^- (file|size|sha256): (.+?)(?: bytes)?$/gm)].map((m) => [m[1]!, pyStrip(m[2]!)]));
  return found['file'] && found['size'] && found['sha256'] ? found as unknown as MediaFields : null;
}

export interface MediaProbe {
  isFile(file: string): boolean;
  size(file: string): number;
  sha(file: string): string;
}

/** Why a marker cannot be acted on from this checkout, or null. The media is outside git. */
export function mediaProblem(fields: MediaFields | null, probe: MediaProbe): string | null {
  if (!fields) return 'marker lacks a file, size or sha256 line';
  if (!probe.isFile(fields.file)) return `media file not on this host: ${fields.file}`;
  const size = String(probe.size(fields.file));
  if (size !== fields.size) return `media size ${size} differs from the marker's ${fields.size}`;
  return probe.sha(fields.file) === fields.sha256 ? null : "media sha256 differs from the marker's";
}

/** Whether a note holds nothing to file: no bytes but space, or an HTML body with no words and nothing embedded. */
export function isEmpty(rel: string, text: string): boolean {
  if (!isHtml(rel, text)) return !pyStrip(text);
  return !noteBlocks(text).length && !/<(?:img|video|audio|iframe|object|embed|svg)\b/i.test(text);
}

/** [state, why] when a ready note or marker must not go to a model, else null. */
export function hold(rel: string, state: string, read: () => string,
  media: (fields: MediaFields | null) => string | null): [string, string] | null {
  if ((state !== 'ready' && state !== 'media-marker') || !isNotePath(rel)) return null;
  let text: string;
  try {
    text = read();
  } catch (err) {
    log.warning(`inbox note ${rel} unreadable (${(err as Error).message}); held`);
    return ['held', `unreadable: ${(err as Error).message}`];
  }
  if (state === 'media-marker') {
    const problem = media(parseMarker(asMarkdown(rel, text)));
    return problem === null ? null : ['held', problem];
  }
  const lines = secretsIn(rel, text);
  if (lines.length) return ['held', `credential-shaped string on line ${lines.join(', ')}; needs the author`];
  return isEmpty(rel, text) ? ['empty', 'no content yet'] : null;
}

// ---- the tag wall --------------------------------------------------------------------------

export interface Wall {
  /** First and last line of the run, from 1: of the body for Markdown, of the file for HTML. */
  lines: [number, number];
  /** Where the run's whole lines start and end in an HTML file. */
  start: number;
  end: number;
  /** Whether those lines hold the wall and its paragraph tags and nothing else, so they can be moved. */
  alone: boolean;
}

function markdownWall(text: string): Wall | null {
  const lines = splitlines(text);
  let i = lines.findIndex((l) => pyStrip(l));
  if (i === -1) return null;
  if (/^#[ \t]/.test(lines[i]!)) i++;
  let run: [number, number] | null = null;
  for (; i < lines.length; i++) {
    if (!pyStrip(lines[i]!)) continue;
    if (!isWallLine(lines[i]!)) break;
    run = [run?.[0] ?? i + 1, i + 1];
  }
  return run && { lines: run, start: 0, end: 0, alone: true };
}

function isWallBlock(b: NoteBlock): boolean {
  if (b.kind !== 'p' || b.quoted || b.depth || /<(?:img|video|audio|iframe|svg)\b/i.test(b.inner)) return false;
  const lines = b.inner.split(/<br\s*\/?>|\n/i).map((l) => pyStrip(linkedText(l))).filter(Boolean);
  return lines.length > 0 && lines.every(isWallLine);
}

/** The run of wall paragraphs at the top of an HTML body, after its <h1> if it has one. */
function htmlWall(html: string): Wall | null {
  const blocks = noteBlocks(html);
  const run: NoteBlock[] = [];
  for (const b of blocks.slice(blocks[0]?.kind === 'h1' ? 1 : 0)) {
    const before = run.at(-1);
    // anything but the two paragraph tags between them ends the run
    if (!isWallBlock(b) || (before && !/^\s*<\/p\s*>\s*<p\b[^>]*>\s*$/i.test(html.slice(before.end, b.start)))) break;
    run.push(b);
  }
  if (!run.length) return null;
  const [from, to] = [run[0]!.start, run.at(-1)!.end];
  const start = html.lastIndexOf('\n', from) + 1;
  const newline = html.indexOf('\n', to);
  const end = newline === -1 ? html.length : newline + 1;
  const line = (at: number) => html.slice(0, at).split('\n').length;
  const alone = /^[ \t]*<p\b[^>]*>\s*$/i.test(html.slice(start, from)) && /^\s*<\/p\s*>\s*$/i.test(html.slice(to, end));
  return { lines: [line(from), line(to)], start, end, alone };
}

/** The tag wall or `Key:: value` run at the top of a note's body, or null. `text` is the body of a Markdown note, the whole file of an HTML one. */
export function topWall(rel: string, text: string): Wall | null {
  return isHtml(rel, text) ? htmlWall(text) : markdownWall(text);
}

// ---- the fact sheet --------------------------------------------------------------------------

export interface ViewInput {
  /** Every note as the checks read it. */
  notes: readonly Note[];
  attachments: readonly string[];
  /** Every file of the vault, dot files and derived output aside. */
  files: readonly string[];
  records: readonly ManifestRecordV1[];
  scheme: Scheme;
  layout: Layout;
  /** A note's text as its file has it: the rendering in `notes` drops pictures and links to files. */
  raw(rel: string): string;
}

export interface View extends ViewInput {
  index: PageIndex;
  /** Link key to every file answering to it. */
  names: Map<string, string[]>;
  present: ReadonlySet<string>;
  /** Body hash to the notes that have those words. */
  bodies: Map<string, string[]>;
  /** Link key of a target to the notes linking it. */
  inbound: Map<string, string[]>;
  /** A file's path to the HTML notes that show or link it by address. */
  addressed: Map<string, string[]>;
  /** Unresolved targets by name, styling ignored. */
  waiting: Map<string, { targets: string[]; linked_from: string[] }>;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** What two names share when only case and separators differ, as dangling.ts compares them. */
const loose = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

function push(map: Map<string, string[]>, k: string, value: string): void {
  const held = map.get(k);
  if (!held) map.set(k, [value]);
  else if (!held.includes(value)) held.push(value);
}

function bodyOf(markdown: string): string {
  try {
    return split(markdown).body;
  } catch (err) {
    if (!(err instanceof FrontmatterError)) throw err;
    // a page whose properties will not read still has words to match
    log.warning(`same-words check used the whole text: ${err.message}`);
    return markdown;
  }
}

/** The words of a note for comparison: an HTML rendering pads with blank lines by the size of its head. */
const wordsHash = (body: string) => {
  const words = body.split('\n').filter((l) => pyStrip(l)).join('\n');
  return words ? sha256(words) : null;
};

/** Every file a note's embeds and links to non-notes name, as written. */
function addresses(html: string): string[] {
  const found: string[] = [];
  for (const { attrs } of openTags(html)) {
    for (const m of attrs.matchAll(/(?:^|\s)(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
      const address = decode(m[1] ?? m[2] ?? m[3] ?? '');
      if (!noteHref(address) && !/^(?:[a-z][a-z0-9+.-]*:|[/#?]|$)/i.test(address)) found.push(address);
    }
  }
  return found;
}

/** The file a note at `rel` means by an address, whether or not it is there. */
function fileAt(rel: string, address: string): string {
  let file = address.replace(/[?#].*$/, '');
  try {
    file = decodeURIComponent(file);
  } catch {
    log.warning(`${rel}: a stray % in ${address} is taken as part of the name`);
  }
  return pathFrom(rel, file);
}

function addressedFiles({ notes, raw }: ViewInput, present: ReadonlySet<string>): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const [rel] of notes) {
    if (!rel.endsWith('.html')) continue;
    let text: string;
    try {
      text = raw(rel);
    } catch (err) {
      // one page that will not read must not cost every sheet
      log.warning(`${rel}: its pictures and file links are not counted: ${(err as Error).message}`);
      continue;
    }
    for (const address of addresses(text)) {
      const at = fileAt(rel, address);
      if (present.has(at)) push(found, at, rel);
    }
  }
  return found;
}

/** What a fact sheet compares a note against, read once for all of them. */
export function buildView(input: ViewInput): View {
  const { notes, attachments, files, layout } = input;
  const index = PageIndex.fromNotes(notes, attachments);
  const names = new Map<string, string[]>();
  const isNote = new Set(notes.map(([rel]) => rel));
  for (const rel of new Set([...isNote, ...files])) {
    push(names, isNote.has(rel) || rel.endsWith('.md') ? key(rel) : fileKey(rel), rel);
  }
  const present = new Set(files);
  const bodies = new Map<string, string[]>();
  const inbound = new Map<string, string[]>();
  for (const [rel, text] of notes) {
    const hash = wordsHash(bodyOf(text));
    if (hash) push(bodies, hash, rel);
    for (const target of linksIn(text)) push(inbound, key(target), rel);
  }
  const waiting: View['waiting'] = new Map();
  const addressed = addressedFiles(input, present);
  for (const { target, sources } of dangling.collect(notes, attachments, layout)) {
    const entry = waiting.get(loose(target)) ?? { targets: [], linked_from: [] };
    entry.targets.push(target);
    entry.linked_from.push(...sources.filter((s) => !entry.linked_from.includes(s)));
    waiting.set(loose(target), entry);
  }
  return { ...input, index, names, present, bodies, inbound, addressed, waiting };
}

/** `librarian check`'s three answers for a src, by the same rule. */
export function manifestState(records: readonly ManifestRecordV1[], src: string, srcSha: string): string {
  const same = records.filter((r) => r.src === src);
  if (same.some((r) => r.src_sha256 === srcSha)) return 'ingested';
  return same.length ? 'changed' : 'not ingested';
}

interface Links {
  links: { resolved: Record<string, string>; alias_only: Record<string, string>; dangling: string[] };
  embeds: { unfiled: Record<string, string[]>; missing: string[] };
}

const once = (list: string[], value: string) => {
  if (!list.includes(value)) list.push(value);
};

function addWikilink(view: View, got: Links, target: string, embed: boolean): void {
  const page = view.index.resolve(target);
  if (page) {
    got.links.resolved[target] = page.relpath;
  } else if (embed) {
    const elsewhere = view.names.get(fileKey(target));
    if (elsewhere) got.embeds.unfiled[target] = [...elsewhere].sort(byCodePoint);
    else once(got.embeds.missing, target);
  } else {
    const aliased = view.index.resolveAlias(target);
    if (aliased) got.links.alias_only[target] = aliased.relpath;
    else once(got.links.dangling, target);
  }
}

/** An address the note at `rel` gives for a file: filed where the librarian keeps files, elsewhere, or missing. */
function addAddress(view: View, got: Links, rel: string, address: string): void {
  const at = fileAt(rel, address);
  if (!view.present.has(at)) once(got.embeds.missing, address);
  else if (includeAttachment(at, view.layout)) got.links.resolved[address] = at;
  else got.embeds.unfiled[address] = [at];
}

function noteLinks(view: View, rel: string, text: string): Links {
  const got: Links = { links: { resolved: {}, alias_only: {}, dangling: [] }, embeds: { unfiled: {}, missing: [] } };
  for (const o of occurrences(asMarkdown(rel, text))) addWikilink(view, got, o.target, !!o.embed);
  if (isHtml(rel, text)) for (const address of addresses(text)) addAddress(view, got, rel, address);
  return got;
}

/** The note's properties as a fact: whether there are any, whether they read, and which the vocabulary lacks. */
function propertyFacts(view: View, rel: string, text: string) {
  try {
    const fm = isHtml(rel, text) ? noteProperties(text) : split(asMarkdown(rel, text)).fm;
    if (!fm || !Object.keys(fm).length) return { fm: {}, facts: { present: false, parses: true } };
    const outside = Object.keys(fm).filter((k) => !view.scheme.vocabulary.includes(k) && k !== SETTLE_KEY);
    return { fm, facts: { present: true, parses: true, keys: Object.keys(fm), outside_vocabulary: outside } };
  } catch (err) {
    if (!(err instanceof FrontmatterError)) throw err;
    log.warning(`${rel}: properties not read: ${err.message}`);
    return { fm: {}, facts: { present: true, parses: false, error: err.message } };
  }
}

/** Links elsewhere that wait for this note by its file name, heading or alias. */
function waitingFor(view: View, names: readonly unknown[]) {
  const found = names.filter((n): n is string => typeof n === 'string').map(loose).filter(Boolean);
  return [...new Set(found)].sort(byCodePoint).flatMap((n) => view.waiting.get(n) ?? []);
}

export interface FileFacts {
  bytes: number;
  sha256: string;
  /** Git author names on the note's history, newest first. */
  authors: string[];
  /** The note's text, or null for a file that is not read as text. */
  text: string | null;
}

function noteFacts(view: View, rel: string, text: string) {
  const markdown = asMarkdown(rel, text);
  const body = bodyOf(markdown);
  const { fm, facts } = propertyFacts(view, rel, text);
  const h1 = splitlines(body).find((l) => l.startsWith('# '))?.slice(2).trim() ?? null;
  const hash = wordsHash(body);
  const aliases = (fm as Record<string, unknown>)['aliases'] ?? [];
  return {
    kind: 'note',
    lines: splitlines(text).length,
    secret_lines: secretsIn(rel, text),
    frontmatter: facts,
    top_wall_lines: topWall(rel, isHtml(rel, text) ? text : body)?.lines ?? null,
    librarian_callout: splitlines(body).some((l) => pyStrip(l) === LIBRARIAN_CALLOUT),
    h1,
    same_body_as: (hash ? view.bodies.get(hash) ?? [] : []).filter((p) => p !== rel).sort(byCodePoint),
    ...noteLinks(view, rel, text),
    waiting_links: waitingFor(view, [key(rel.slice(rel.lastIndexOf('/') + 1)), h1, ...(Array.isArray(aliases) ? aliases : [aliases])]),
  };
}

/** The fact sheet for one inbox file. */
export function dossier(view: View, rel: string, file: FileFacts): Record<string, unknown> {
  const others = (paths: readonly string[] | undefined) => (paths ?? []).filter((p) => p !== rel).sort(byCodePoint);
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  const own = isNotePath(rel) ? key(name) : fileKey(name);
  const facts = {
    bytes: file.bytes,
    sha256: file.sha256,
    commit_authors: file.authors,
    manifest: manifestState(view.records, rel, file.sha256),
    basename_taken_by: others(view.names.get(own)),
    // every note linking this file by its name or address now; renamed or moved, they need correcting
    linked_from: others([...new Set([...view.inbound.get(own) ?? [], ...view.addressed.get(rel) ?? []])]),
  };
  if (!isNotePath(rel) || file.text === null) return { ...facts, kind: 'attachment' };
  if (rel.startsWith(MEDIA_MARKER_PREFIX)) return { ...facts, kind: 'media-marker', media: parseMarker(asMarkdown(rel, file.text)) };
  return { ...facts, ...noteFacts(view, rel, file.text) };
}
