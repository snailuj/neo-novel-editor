// Writing one property of an ordinary HTML note. Ported from hoard's frontmatter.py
// (set_key, append_key), which did the same to a Markdown note's YAML: the tags of that one
// property are replaced where they stand, the day the note was changed is brought up to
// date, and every other byte of the file stays. Pure.
import { FrontmatterIntegrityError } from './frontmatter.ts';
import { escapeAttr, hrefTo, isHtmlNote, noteProperties, propertyTags } from './html-note.ts';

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
  return page === null ? `<meta name="${escapeAttr(key)}" content="${escapeAttr(value)}">`
    : `<link rel="topic" href="${escapeAttr(hrefTo(path, page))}">`;
}

/** Where a property the note does not have goes: after its others, else after its title, else before its words. */
function placeForNew(html: string): number {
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
  return out.slice(0, held[0]!.at) + tags.join('\n') + out.slice(held[0]!.end);
}

const valuesOf = (html: string, key: string) => [...propertyTags(html)].filter((t) => t.name === key && !t.sub).map((t) => t.value);
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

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

function write(html: string, key: string, values: readonly string[], options: WriteOptions, dated: boolean): PropertyWrite {
  const why = refusal(html, key, values, options.vocabulary);
  if (why !== null) return { html, wrote: false, refused: `Not written: ${why}.` };
  // an empty list stays an empty property, so it is seen to be there
  const tags = (values.length ? values : ['']).map((v) => propertyTag(key, v, options));
  // a topic that is a link reads as its page's name, whatever case it was given in
  const wanted = valuesOf(tags.join('\n'), key);
  if (same(valuesOf(html, key), wanted)) return { html, wrote: false, refused: null };
  let out = splice(html, key, tags);
  const both = dated && key !== 'modified';
  if (both) out = splice(out, 'modified', [propertyTag('modified', options.today, options)]);
  const wrong = (what: string) => new FrontmatterIntegrityError(`setting \`${key}\` ${what} (${options.path})`);
  if (others(html, both ? [key, 'modified'] : [key]) !== others(out, both ? [key, 'modified'] : [key])) throw wrong('changed more than the property');
  if (!same(valuesOf(out, key), wanted)) throw wrong('did not leave the value it was to');
  noteProperties(out); // throws where the head no longer reads
  return { html: out, wrote: true, refused: null };
}

/** The note with one property set, a list as one tag for each value. The same value again writes nothing. */
export function setProperty(html: string, key: string, value: string | readonly string[], options: WriteOptions): PropertyWrite {
  return write(html, key, typeof value === 'string' ? [value] : value, options, true);
}

/**
 * The note with one more value on a property that may hold several, once. `modified` stays:
 * the use of this is a note's place in a project's list, which is no change to the note.
 */
export function appendProperty(html: string, key: string, value: string, options: WriteOptions): PropertyWrite {
  if (!LIST_KEYS.has(key)) return { html, wrote: false, refused: `Not written: \`${key}\` holds one value, so there is no list to add to.` };
  const held = valuesOf(html, key).filter(Boolean);
  if (held.includes(value)) return { html, wrote: false, refused: null };
  return write(html, key, [...held, value], options, false);
}
