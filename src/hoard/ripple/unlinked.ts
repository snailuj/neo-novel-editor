// Which notes name a page they do not link, and so may need rippling again: hoard's
// monthly look for names without links. No model reads anything. Pure.
//
// A ripple reads the pages there are on its day, so a page made later is one that no
// earlier note was ever set beside. Only those are flagged: a page the note's last ripple
// could have seen was judged then, and asking again would only repeat the answer. A note
// whose own words changed is reconcile's to find, not this file's.
//
// A name is matched as the librarian's watcher matches it (companion/mentions.ts), but for
// everyday words, as hoard's roster has it: a name made only of words the library itself
// writes small in three pages or more ("Frost") counts only where the writer chose its
// capital, so not at the start of a sentence nor in a heading.
import { mentionsIn, type Mention, type WikiPage } from '../companion/mentions.ts';
import { key } from '../../librarian/links.ts';
import type { Tree } from '../pages/identity.ts';

export interface ScanPage {
  /** `<tree>/<path>`. */
  id: string;
  title: string;
  aliases: string[];
  blocks: { text: string; heading: boolean }[];
  /** What it links to, in its words or its properties, as the links are written. */
  links: string[];
  /** When it was first committed, in seconds since the epoch; null while it is not. */
  born: number | null;
}

export interface Seen {
  /** When each note was last rippled, in seconds since the epoch. */
  rippled: ReadonlyMap<string, number>;
  /** Notes the writer set aside from rippling. */
  skipped: ReadonlySet<string>;
}

export interface Flagged {
  page: string;
  /** The pages it names and does not link, sorted. */
  names: string[];
}

/** How many pages must write a word small before it is an everyday one. */
export const EVERYDAY_PAGES = 3;

const treeOf = (id: string) => id.slice(0, id.indexOf('/')) as Tree;
/** The trees whose notes are looked through, and those whose pages are looked for. */
const NOTES: ReadonlySet<Tree> = new Set<Tree>(['sources', 'writing']);
const NAMED: ReadonlySet<Tree> = new Set<Tree>(['wiki', 'lore']);

const SMALL_WORD = /(?<![\p{L}\p{N}_'-])\p{Ll}[\p{Ll}'-]*(?![\p{L}\p{N}_-])/gu;
const SENTENCE_START = /(?:^|[.!?:;]['"’”)\]]?\s+)['"‘“([]*$/u;
const spaced = (name: string) => name.trim().split(/[-\s]+/u).join(' ');

function everydayWords(pages: readonly ScanPage[]): Set<string> {
  const seen = new Map<string, number>();
  for (const page of pages) {
    const words = new Set(page.blocks.flatMap((b) => b.text.match(SMALL_WORD) ?? []));
    for (const word of words) seen.set(word, (seen.get(word) ?? 0) + 1);
  }
  return new Set([...seen].filter(([, n]) => n >= EVERYDAY_PAGES).map(([word]) => word));
}

/** Whether a match is the page's name and not everyday words that happen to spell it. */
function isName(hit: Mention, block: ScanPage['blocks'][number], everyday: ReadonlySet<string>): boolean {
  const written = spaced(hit.text);
  if (!written.toLowerCase().split(' ').every((word) => everyday.has(word))) return true;
  const asNamed = [hit.page.title, ...hit.page.aliases].some((name) => spaced(name) === written);
  return asNamed && /^\p{Lu}/u.test(written) && !block.heading && !SENTENCE_START.test(block.text.slice(0, hit.off));
}

/** The notes to ripple again, in the order given, each with the pages it names and does not link. */
export function unlinkedNames(pages: readonly ScanPage[], { rippled, skipped }: Seen): Flagged[] {
  const everyday = everydayWords(pages);
  const named = pages.filter((p) => NAMED.has(treeOf(p.id)));
  const wiki: WikiPage[] = named.map(({ id, title, aliases }) => ({ id, title, aliases, pantsing: false }));
  const byId = new Map(named.map((p) => [p.id, { ...p, linked: new Set(p.links.map(key)) }]));
  const out: Flagged[] = [];
  for (const note of pages) {
    if (!NOTES.has(treeOf(note.id)) || skipped.has(note.id)) continue;
    const since = rippled.get(note.id) ?? -Infinity;
    const linked = new Set(note.links.map(key));
    const texts = note.blocks.map((b) => b.text);
    const hits = mentionsIn(texts, texts.map((_, i) => i), wiki, undefined, (hit) => isName(hit, note.blocks[hit.pIdx]!, everyday));
    const names = hits.map((hit) => byId.get(hit.page.id)!)
      .filter((p) => (p.born ?? Infinity) > since && !linked.has(key(p.title)) && !p.linked.has(key(note.title)))
      .map((p) => p.id).sort();
    if (names.length) out.push({ page: note.id, names });
  }
  return out;
}
