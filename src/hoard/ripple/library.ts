// The pages ripple reads, on the main side: every page of the trees of notes from the
// page store, each with its title, aliases, owner and words. A page of an author's tree
// (sources/, say) is the author's always; any other is whoever its sidecar or its own
// properties say, the author's when those do not read.
// The two task notes are left out, so they are no source, candidate or target. Reading never
// writes.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { HoardPageV1 } from '../../generated/hoard-page-v1.js';
import { validateHoardPageV1 } from '../../generated/validators.cjs';
import { key } from '../../librarian/links.ts';
import { isHtmlNote, noteProperties } from '../../librarian/html-note.ts';
import { isTaskNote } from '../../librarian/tasks/notes.ts';
import { linkedTexts } from '../html.ts';
import type { PageStore } from '../pages/store.ts';
import { AUTHOR_TREES, byPreference, type Tree, UNREAD_TREES } from '../pages/identity.ts';
import type { OwnerOf, Owner } from './ports.ts';
import { corpusOf, type Corpus } from './shortlist.ts';

export interface RipplePage {
  /** `<tree>/<path>`; also the page's file, relative to the library. */
  id: string;
  tree: Tree;
  title: string;
  aliases: string[];
  owner: Owner;
  /** The page's paragraphs, a blank line between. */
  text: string;
}

export interface PageLibrary {
  /** Sorted by id. */
  pages: RipplePage[];
}

type Log = (level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown) => void;

const strings = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string' && v.trim() !== '');

/** A page's sidecar path, relative to the library. */
export const sidecarRel = (id: string) => `.neo/pages/${id}.json`;

/** A page's sidecar, or null when it has none or it does not read (logged). */
export function readSidecar(root: string, id: string, log: Log): HoardPageV1 | null {
  const file = path.join(root, ...sidecarRel(id).split('/'));
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (validateHoardPageV1(data)) return data;
    log('warn', 'ripple: a page sidecar is not a page sidecar, so it is ignored', { file, why: validateHoardPageV1.errors });
  } catch (err) {
    log('warn', 'ripple: a page sidecar does not read, so it is ignored', { file, why: String(err) });
  }
  return null;
}

/** A page's properties: an ordinary HTML note's own, else its sidecar's; {} when there are none, or they do not read (logged). */
export function pageProperties(root: string, id: string, html: string, log: Log): Record<string, unknown> {
  if (!isHtmlNote(html)) {
    const fm = readSidecar(root, id, log)?.frontmatter;
    return fm && typeof fm === 'object' ? fm as Record<string, unknown> : {};
  }
  try {
    return noteProperties(html);
  } catch (err) {
    log('warn', 'ripple: a page\'s properties do not read, so they are ignored', { page: id, why: String(err) });
    return {};
  }
}

/** Where a page came from, as it says: its sidecar's source, or a note's provenance.origin; null for neither. */
export function pageOrigin(root: string, id: string, html: string | null, log: Log): string | null {
  if (html === null || !isHtmlNote(html)) return readSidecar(root, id, log)?.source.path ?? null;
  const provenance = pageProperties(root, id, html, log)['provenance'];
  const origin = typeof provenance === 'object' && provenance !== null ? (provenance as Record<string, unknown>)['origin'] : null;
  return typeof origin === 'string' ? origin : null;
}

/** A page's text as ripple reads it: its paragraphs, a blank line between. */
export function pageText(html: string): string {
  return linkedTexts(html).filter((p) => p.trim()).join('\n\n');
}

export async function readLibrary(o: { root: string; store: Pick<PageStore, 'list' | 'read'>; ownerOf: OwnerOf; log: Log }): Promise<PageLibrary> {
  const pages: RipplePage[] = [];
  for (const entry of await o.store.list()) {
    if (UNREAD_TREES.has(entry.tree) || isTaskNote(entry.id)) continue;
    const file = await o.store.read(entry.id);
    if (!file) continue; // gone since the listing
    let owner: Owner = 'author';
    if (!AUTHOR_TREES.has(entry.tree)) {
      try {
        owner = await o.ownerOf(o.root, entry.id);
      } catch (err) {
        o.log('warn', 'ripple: a page\'s owner does not read, so the page is the author\'s', { page: entry.id, why: String(err) });
      }
    }
    const aliases = strings(pageProperties(o.root, entry.id, file.html, o.log)['aliases']);
    pages.push({ id: entry.id, tree: entry.tree, title: entry.title, aliases, owner, text: pageText(file.html) });
  }
  return { pages };
}

/**
 * A page by id, title or alias, as a [[link]] finds it: the trees in their order, so a
 * wiki page wins a title a source holds.
 */
export function findPage(library: PageLibrary, name: string): RipplePage | null {
  const exact = library.pages.find((p) => p.id === name);
  if (exact) return exact;
  const k = key(name.replace(/^\[\[|\]\]$/g, '').split(/[|#]/)[0] ?? '');
  const inOrder = [...library.pages].sort(byPreference);
  return inOrder.find((p) => key(p.title) === k) ?? inOrder.find((p) => p.aliases.some((a) => key(a) === k)) ?? null;
}

/** A page's id as a corpus path; the shortlist reads .md names. */
export const corpusPath = (id: string) => id.replace(/\.html$/, '.md');

/** Every tree as a shortlist corpus (in a link's order, so it finds the page a link does), and each corpus path's page. */
export function pagesCorpus(library: PageLibrary, log?: Log): { corpus: Corpus; byPath: Map<string, RipplePage> } {
  const byPath = new Map<string, RipplePage>();
  const docs = [];
  const inOrder = [...library.pages].sort(byPreference);
  for (const page of inOrder) {
    const relpath = corpusPath(page.id);
    byPath.set(relpath, page);
    docs.push({ relpath, aliases: page.aliases, body: page.text });
  }
  const corpus = corpusOf(docs);
  // the shortlist leaves out a page in a folder that starts with _ or .
  for (const [relpath, page] of byPath) {
    if (corpus.byRel.has(relpath)) continue;
    byPath.delete(relpath);
    log?.('warn', 'ripple: a page sits in a folder whose name starts with _ or ., so it is left out of the shortlist', { page: page.id });
  }
  return { corpus, byPath };
}
