// Writing and removing one property of an ordinary HTML note. Ported from hoard's
// frontmatter.py (set_key, append_key), which did the same to a Markdown note's YAML: the
// tags of that one property are replaced where they stand, or taken out with their lines, the
// day the note was changed is brought up to date, and every other byte of the file stays. Pure.
import { FrontmatterIntegrityError } from './frontmatter.ts';
import { escapeAttr, hrefTo, isHtmlNote, noteProperties, pathFrom, type PropertyTag, propertyTags } from './html-note.ts';

/** Keys that may hold more than one value. */
export const LIST_KEYS: ReadonlySet<string> = new Set(['project', 'setting', 'aliases', 'topics', 'tags', 'role']);
/** The writer's own words, kept in the head: no write reaches them. */
const PROTECTED = new Set(['legacy_frontmatter', 'provenance.legacy_frontmatter']);
/** The nested keys that may be written. `provenance.*` says where a note came from, so none of it is. */
const NESTED: ReadonlySet<string> = new Set(['pipeline.state', 'pipeline.venue', 'pipeline.date']);

export interface PropertyWrite {
  html: string;
  wrote: boolean;
  /** What about the note stopped the write, or null. */
  refused: string | null;
}

export interface WriteOptions {
  /** The day of the write, as YYYY-MM-DD, for `modified`. */
  today: string;
  /** The keys a note may carry. */
  vocabulary: readonly string[];
  /** The note's own path in the library, which a topic's address starts from. */
  path: string;
  /** The path of the page a name leads to, or null: a topic with a page is a link to it. */
  find?: (name: string) => string | null;
  /** Refuses a nested key, as `librarian setkey` always has. */
  topKeysOnly?: boolean;
}

const TOPIC = /^\[\[([^\]|#]+)\]\]$/;

/** The tag that holds one value of a property, as the converter from Markdown writes it. */
export function propertyTag(key: string, value: string, { path, find }: Pick<WriteOptions, 'path' | 'find'>): string {
  const topic = key === 'topics' ? TOPIC.exec(value)?.[1] : undefined;
  const page = topic === undefined ? null : find?.(topic) ?? null;
  // a link to a picture or a canvas would not read back as a topic
  return page === null || !/\.(?:html|md)$/i.test(page) ? `<meta name="${escapeAttr(key)}" content="${escapeAttr(value)}">`
    : `<link rel="topic" href="${escapeAttr(hrefTo(path, page))}">`;
}

/** Where a property the note does not have goes: after its others, else after its title, else before its words. */
export function placeForNew(html: string): number {
  const last = [...propertyTags(html)].at(-1);
  if (last) return last.end;
  const title = /<title\b[^>]*>[\s\S]*?<\/title\s*>/i.exec(html);
  if (title) return title.index + title[0].length;
  const body = html.search(/<body\b/i);
  return body === -1 ? 0 : body;
}

/** The key a tag holds a value of, `pipeline.state` for a nested one. */
export const keyOf = ({ name, sub }: PropertyTag) => (sub ? `${name}.${sub}` : name);
const held = (html: string, key: string) => [...propertyTags(html)].filter((t) => keyOf(t) === key);
const lineEnd = (html: string) => (html.includes('\r\n') ? '\r\n' : '\n');

/** What goes when a tag does: its line, when the tag is all that the line holds, else the tag alone. */
function placeOf(html: string, { at, end }: PropertyTag): [number, number] {
  const from = html.lastIndexOf('\n', at - 1) + 1;
  const newline = html.indexOf('\n', end);
  const to = newline === -1 ? html.length : newline + 1;
  return html.slice(from, at).trim() || html.slice(end, to).trim() ? [at, end] : [from, to];
}

/** The file without one tag, and without its line when the tag is all that the line holds. */
function without(html: string, tag: PropertyTag): string {
  const [from, to] = placeOf(html, tag);
  // the last line has no end of its own, so the one before it goes
  const before = to === html.length && !html.endsWith('\n') ? html.slice(0, from).replace(/\r?\n$/, '') : html.slice(0, from);
  return before + html.slice(to);
}

/** The file with tags put in at a place, each on a line of its own. */
function putIn(html: string, at: number, tags: readonly string[], eol: string): string {
  const [before, after] = [html.slice(0, at), html.slice(at)];
  // a file that ends without a line end still does
  const closes = after ? !/^\r?\n/.test(after) : before.endsWith('\n');
  return `${before}${before && !before.endsWith('\n') ? eol : ''}${tags.join(eol)}${closes ? eol : ''}${after}`;
}

/** The file with a property's tags replaced, the first where the first was, each on a line of its own; no tags takes them out. */
function splice(html: string, key: string, tags: readonly string[], eol: string): string {
  const [first, ...rest] = held(html, key);
  if (!first) return putIn(html, placeForNew(html), tags, eol);
  // from the last, so the places of those before it hold
  let out = (tags.length ? rest : [first, ...rest]).reduceRight(without, html);
  if (tags.length) out = out.slice(0, first.at) + tags.join(eol) + out.slice(first.end);
  return out;
}

/** The tags that hold a key's values: each as written, as read, and the page a link among them leads to. */
const tagsOf = (html: string, key: string, path: string) => held(html, key)
  .map((t) => ({ text: html.slice(t.at, t.end), value: t.value, page: t.to === undefined ? null : pathFrom(path, t.to) }));
const valuesOf = (html: string, key: string) => held(html, key).map((t) => t.value);
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
type Held = ReturnType<typeof tagsOf>[number];
/** Two links that read alike may still lead to two pages. */
const onePage = (a: Held, b: Held) => a.page === null || b.page === null || a.page === b.page;
/** A topic's name as links compare it, in any letter case. */
const folded = (name: string) => name.normalize('NFC').toLowerCase();

/** Every property tag but those of `keys`, and the note under the head: what a write must leave as it was. */
function others(html: string, keys: readonly string[]): string {
  const body = html.search(/<body\b/i);
  const kept = [...propertyTags(html)].filter((t) => !keys.includes(keyOf(t))).map((t) => html.slice(t.at, t.end));
  return JSON.stringify([kept, body === -1 ? null : html.slice(body)]);
}

function refusal(html: string, key: string, values: readonly string[], { vocabulary, topKeysOnly }: WriteOptions): string | null {
  if (PROTECTED.has(key)) return `\`${key}\` holds the writer's own words, which are protected`;
  if (!isHtmlNote(html)) return 'the file is not an HTML note';
  const nested = !topKeysOnly && NESTED.has(key);
  const name = nested ? key.slice(0, key.indexOf('.')) : key;
  if (!vocabulary.includes(name)) return `\`${key}\` is outside the vocabulary`;
  const tags = [...propertyTags(html)].filter((t) => t.name === name);
  if (nested && tags.some((t) => !t.sub && t.value)) return `the note's \`${name}\` holds a plain value, so it has nothing nested`;
  if (!nested && tags.some((t) => t.sub)) return `the note's \`${key}\` is nested, with no value of its own`;
  if (nested && values.length > 1) return `\`${key}\` holds one value`;
  if (values.some((v) => /[\r\n]/.test(v))) return `the value for \`${key}\` does not fit on one line`;
  return null;
}

/**
 * A tag for each value. One the note holds keeps its own tag, byte for byte: its name is
 * never looked up again, since another page may answer to it by now. A value is held when
 * the note reads it as written, or as the new tag for it would be read.
 */
function tagsFor(html: string, key: string, values: readonly string[], options: WriteOptions): string[] {
  const held = tagsOf(html, key, options.path);
  const take = (i: number) => held.splice(i, 1)[0]!.text;
  return values.map((value) => {
    const exact = held.findIndex((h) => h.value === value);
    if (exact !== -1) return take(exact);
    const made = propertyTag(key, value, options);
    const as = tagsOf(made, key, options.path)[0];
    const alike = held.findIndex((h) => h.value === as?.value && onePage(h, as));
    return alike === -1 ? made : take(alike);
  });
}

const refused = (html: string, why: string): PropertyWrite => ({ html, wrote: false, refused: `Not written: ${why}.` });

function write(html: string, key: string, tags: readonly string[], options: WriteOptions, dated: boolean): PropertyWrite {
  if (same(tagsOf(html, key, options.path).map((t) => t.text), tags)) return { html, wrote: false, refused: null };
  // read before anything goes: a removal can take the file's last line end with it
  const eol = lineEnd(html);
  let out = splice(html, key, tags, eol);
  const both = dated && key !== 'modified';
  if (both) out = splice(out, 'modified', [propertyTag('modified', options.today, options)], eol);
  const wrong = (what: string) => new FrontmatterIntegrityError(`writing \`${key}\` ${what} (${options.path})`);
  if (others(html, both ? [key, 'modified'] : [key]) !== others(out, both ? [key, 'modified'] : [key])) throw wrong('changed more than the property');
  // every tag written has to read back as a value of the property
  const read = valuesOf(out, key);
  if (read.length !== tags.length || !same(read, valuesOf(tags.join('\n'), key))) throw wrong('did not leave the value it was to');
  noteProperties(out); // throws where the head no longer reads
  return { html: out, wrote: true, refused: null };
}

/** The note with one property set, a list as one tag for each value. The same value again writes nothing. */
export function setProperty(html: string, key: string, value: string | readonly string[], options: WriteOptions): PropertyWrite {
  const values = typeof value === 'string' ? [value] : value;
  const why = refusal(html, key, values, options);
  // an empty list stays an empty property, so it is seen to be there
  return why === null ? write(html, key, tagsFor(html, key, values.length ? values : [''], options), options, true) : refused(html, why);
}

/** One change to a property: the head of the note as it was, and as the change left it. */
export interface PropertyChange { key: string; from: string; to: string }

/** What comes before the note's words, which holds every property. */
export function headOf(html: string): string {
  const body = html.search(/<body\b/i);
  return body === -1 ? html : html.slice(0, body);
}

/** The property tags of a head, each by its key and which of that key's it is. */
function numbered(head: string): (PropertyTag & { id: string })[] {
  const counts = new Map<string, number>();
  return [...propertyTags(head)].map((tag) => {
    const nth = counts.get(keyOf(tag)) ?? 0;
    counts.set(keyOf(tag), nth + 1);
    return { ...tag, id: `${keyOf(tag)} ${nth}` };
  });
}

/** Where in the file tag `i` of the head `as` stands there: on from the tag before it, or up to the one after it, with just what is between them there. */
function spotOf(html: string, as: string, tags: ReturnType<typeof numbered>, i: number): number | undefined {
  const [from, to] = placeOf(as, tags[i]!);
  const now = numbered(html);
  const at = (tag: { id: string } | undefined) => now.find(({ id }) => id === tag?.id);
  const before = as.slice(tags[i - 1]?.end ?? 0, from);
  const start = i === 0 ? 0 : at(tags[i - 1])?.end;
  if (start !== undefined && html.startsWith(before, start)) return start + before.length;
  const after = as.slice(to, tags[i + 1]?.at);
  const end = at(tags[i + 1])?.at;
  return end !== undefined && html.slice(0, end).endsWith(after) ? end - after.length : undefined;
}

/** Tag `i` of the head `as` put in the file where it stands there, or by the nearest tag before it, and after those of its own property. */
function putBack(html: string, as: string, i: number): string {
  const tags = numbered(as);
  const tag = tags[i]!;
  const last = held(html, keyOf(tag)).at(-1)?.end ?? 0;
  const spot = spotOf(html, as, tags, i);
  if (spot !== undefined && spot >= last) return html.slice(0, spot) + as.slice(...placeOf(as, tag)) + html.slice(spot);
  const now = numbered(html);
  const near = tags.slice(0, i).findLast(({ id }) => now.some((one) => one.id === id));
  const end = Math.max(last, now.find(({ id }) => id === near?.id)?.end ?? 0);
  return putIn(html, end || placeForNew(html), [as.slice(tag.at, tag.end)], lineEnd(html));
}

/** The file with the tags of a property as the head `as` has them: in the places of as many, or else each beside the tag it stands by there. */
function withTagsOf(html: string, key: string, as: string): string {
  const [now, put] = [held(html, key), held(as, key)];
  if (now.length === put.length) return now.reduceRight((out, tag, i) => out.slice(0, tag.at) + as.slice(put[i]!.at, put[i]!.end) + out.slice(tag.end), html);
  return numbered(as).reduce((out, tag, i) => (keyOf(tag) === key ? putBack(out, as, i) : out), now.reduceRight(without, html));
}

/**
 * The note with the tags of `change.key` as `change.to` has them, byte for byte, and `modified`
 * too where no one has changed it since. Null where the property's tags are not as
 * `change.from` has them: someone else has changed it, and theirs stays.
 */
export function moveProperty(html: string, { key, from, to }: PropertyChange): string | null {
  const head = headOf(html);
  const rest = html.slice(head.length);
  if (head === from) return to + rest;
  const texts = (of: string, key: string) => held(of, key).map((t) => of.slice(t.at, t.end));
  const unchanged = (key: string) => same(texts(head, key), texts(from, key));
  if (!unchanged(key)) return null;
  const keys = [...new Set([key, 'modified'])].filter((one) => unchanged(one) && !same(texts(from, one), texts(to, one)));
  const out = keys.reduce((now, one) => withTagsOf(now, one, to), head);
  if (others(out, keys) !== others(head, keys) || !keys.every((one) => same(texts(out, one), texts(to, one)))) {
    throw new FrontmatterIntegrityError(`putting \`${key}\` back changed more than the property`);
  }
  return out + rest;
}

/** The note with every tag of one property taken out, each with its line. A property it does not have writes nothing. */
export function removeProperty(html: string, key: string, options: WriteOptions): PropertyWrite {
  const why = refusal(html, key, [], options);
  return why === null ? write(html, key, [], options, true) : refused(html, why);
}

/**
 * The note without the `nth` value of a property, counted over those that are not empty. The
 * tags of the others stay, so of two values that read alike the right one goes. The last one
 * off takes the property.
 */
export function removeValue(html: string, key: string, nth: number, options: WriteOptions): PropertyWrite {
  const left = tagsOf(html, key, options.path).filter((t) => t.value.trim()).toSpliced(nth, 1).map((t) => t.text);
  const why = refusal(html, key, left, options);
  return why === null ? write(html, key, left, options, true) : refused(html, why);
}

/**
 * The note with one more value on a property that may hold several, once. `modified` stays:
 * the use of this is a note's place in a project's list, which is no change to the note.
 */
export function appendProperty(html: string, key: string, value: string, options: WriteOptions): PropertyWrite {
  if (!LIST_KEYS.has(key)) return refused(html, `\`${key}\` holds one value, so there is no list to add to`);
  const why = refusal(html, key, [value], options);
  if (why !== null) return refused(html, why);
  const held = tagsOf(html, key, options.path).filter((t) => t.value);
  const [next] = tagsFor(html, key, [value], options) as [string];
  const as = tagsOf(next, key, options.path)[0];
  const there = held.some((h) => h.text === next || (key === 'topics' && !!as && folded(h.value) === folded(as.value) && onePage(h, as)));
  return there ? { html, wrote: false, refused: null } : write(html, key, [...held.map((t) => t.text), next], options, false);
}
