// Every property of an ordinary HTML note as a list of strings, in file order. Read off the
// tags noteProperties reads, so the two cannot disagree on which values a note holds, but
// never through YAML: a head that is broken still gives the tags it can, and a number stays
// as it was written. Pure, so it goes into the window.
import { propertyTags } from './html-note.ts';

/** The frontmatter a note came with, which nothing shows. */
const LEGACY = 'legacy_frontmatter';
/** A value that is one [[name]]. A topic's <link> always reads as one, whatever its name holds. */
const ONE_NAME = /^\[\[([^[\]]+)\]\]$/;

export function noteValues(html: string): Record<string, string[]> {
  const tags = [...propertyTags(html)];
  // as the librarian reads it, a name with nested ones has no plain value
  const nested = new Set(tags.filter((t) => t.sub).map((t) => t.name));
  const out = new Map<string, string[]>();
  for (const { name, sub, value, to } of tags) {
    if (name === LEGACY || sub === LEGACY || (!sub && nested.has(name))) continue;
    const key = sub ? `${name}.${sub}` : name;
    // of two equal nested names the last wins
    const held = sub ? [] : out.get(key) ?? [];
    const word = key !== 'topics' ? value : to === undefined ? value.replace(ONE_NAME, '$1') : value.slice(2, -2);
    out.set(key, word ? [...held, word] : held);
  }
  // fromEntries defines each key as the object's own, `__proto__` included
  return Object.fromEntries(out);
}
