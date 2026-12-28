// Writing one property of an ordinary HTML note. Ported from hoard's frontmatter.py
// (set_key, append_key), which did the same to a Markdown note's YAML: the tags of that one
// property are replaced where they stand, the day the note was changed is brought up to
// date, and every other byte of the file stays. Pure.
import { FrontmatterIntegrityError } from './frontmatter.ts';
import { escapeAttr, hrefTo, isHtmlNote, noteProperties, pathFrom, propertyTags } from './html-note.ts';

/** Keys that may hold more than one value. */
export const LIST_KEYS: ReadonlySet<string> = new Set(['project', 'setting', 'aliases', 'topics', 'tags', 'role']);
/** The writer's own words, kept in the head: no write reaches them. */
const PROTECTED = new Set(['legacy_frontmatter', 'provenance.legacy_frontmatter']);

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

/** The file with a property's tags replaced, the first where the first was, each on a line of its own. */
function splice(html: string, key: string, tags: readonly string[]): string {
  const held = [...propertyTags(html)].filter((t) => t.name === key && !t.sub);
  if (!held.length) {
    const at = placeForNew(html);
    const [before, after] = [html.slice(0, at), html.slice(at)];
    return `${before}${before && !before.endsWith('\n') ? '\n' : ''}${tags.join('\n')}${after.startsWith('\n') ? '' : '\n'}${after}`;
  }
  let out = html;
  for (const { at, end } of held.slice(1).toReversed()) {
    // a tag alone on its line takes the line with it
    const start = out[at - 1] === '\n' && /^\r?\n/.test(out.slice(end)) ? at - 1 : at;
    out = out.slice(0, start) + out.slice(end);
  }
  return out.slice(0, held[0]!.at) + tags.join(html.includes('\r\n') ? '\r\n' : '\n') + out.slice(held[0]!.end);
}

/** The tags that hold a key's values: each as written, as read, and the page a link among them leads to. */
const tagsOf = (html: string, key: string, path: string) => [...propertyTags(html)].filter((t) => t.name === key && !t.sub)
  .map((t) => ({ text: html.slice(t.at, t.end), value: t.value, page: t.to === undefined ? null : pathFrom(path, t.to) }));
const valuesOf = (html: string, key: string) => [...propertyTags(html)].filter((t) => t.name === key && !t.sub).map((t) => t.value);
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
type Held = ReturnType<typeof tagsOf>[number];
/** Two links that read alike may still lead to two pages. */
const onePage = (a: Held, b: Held) => a.page === null || b.page === null || a.page === b.page;
/** A topic's name as links compare it, in any letter case. */
const folded = (name: string) => name.normalize('NFC').toLowerCase();

/** Every property tag but those of `keys`, and the note under the head: what a write must leave as it was. */
function others(html: string, keys: readonly string[]): string {
  const body = html.search(/<body\b/i);
  const kept = [...propertyTags(html)].filter((t) => t.sub || !keys.includes(t.name)).map((t) => html.slice(t.at, t.end));
  return JSON.stringify([kept, body === -1 ? null : html.slice(body)]);
}

function refusal(html: string, key: string, values: readonly string[], vocabulary: readonly string[]): string | null {
  if (PROTECTED.has(key)) return `\`${key}\` holds the writer's own words, which are protected`;
  if (!isHtmlNote(html)) return 'the file is not an HTML note';
  if (!vocabulary.includes(key)) return `\`${key}\` is outside the vocabulary`;
  if ([...propertyTags(html)].some((t) => t.name === key && t.sub)) return `the note's \`${key}\` is nested, with no value of its own`;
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
  let out = splice(html, key, tags);
  const both = dated && key !== 'modified';
  if (both) out = splice(out, 'modified', [propertyTag('modified', options.today, options)]);
  const wrong = (what: string) => new FrontmatterIntegrityError(`setting \`${key}\` ${what} (${options.path})`);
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
  const why = refusal(html, key, values, options.vocabulary);
  // an empty list stays an empty property, so it is seen to be there
  return why === null ? write(html, key, tagsFor(html, key, values.length ? values : [''], options), options, true) : refused(html, why);
}

/**
 * The note with one more value on a property that may hold several, once. `modified` stays:
 * the use of this is a note's place in a project's list, which is no change to the note.
 */
export function appendProperty(html: string, key: string, value: string, options: WriteOptions): PropertyWrite {
  if (!LIST_KEYS.has(key)) return refused(html, `\`${key}\` holds one value, so there is no list to add to`);
  const why = refusal(html, key, [value], options.vocabulary);
  if (why !== null) return refused(html, why);
  const held = tagsOf(html, key, options.path).filter((t) => t.value);
  const [next] = tagsFor(html, key, [value], options) as [string];
  const as = tagsOf(next, key, options.path)[0];
  const there = held.some((h) => h.text === next || (key === 'topics' && !!as && folded(h.value) === folded(as.value) && onePage(h, as)));
  return there ? { html, wrote: false, refused: null } : write(html, key, [...held.map((t) => t.text), next], options, false);
}
