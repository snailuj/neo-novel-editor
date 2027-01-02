// What names a page: its tree (a folder at the library's root) and its path inside that
// folder, with forward slashes on every system. wiki/ and sources/ are NEO's own; lore/,
// projects/, writing/, inbox/ and templates/ are a notes vault's, kept as ordinary HTML notes
// (librarian/html-note.ts). Pure. A path is checked here once, so
// the store never joins one that could leave its tree or land in a hidden folder.

export type Tree = 'wiki' | 'lore' | 'projects' | 'sources' | 'writing' | 'inbox' | 'templates';
/** The trees an import puts pages in. */
export type ImportTree = 'wiki' | 'sources';
/** Every tree, in the order a [[link]] looks for its page: the pages about things, then the writer's own text. */
export const TREES: readonly Tree[] = ['wiki', 'lore', 'projects', 'sources', 'writing', 'inbox', 'templates'];
/** Trees that hold only the writer's words: the librarian suggests on their pages and never writes one. */
export const AUTHOR_TREES: ReadonlySet<Tree> = new Set<Tree>(['sources', 'writing', 'inbox', 'templates']);
/** A notes vault's own folders, whose pages are ordinary HTML notes. */
export const VAULT_TREES: ReadonlySet<Tree> = new Set<Tree>(['lore', 'projects', 'writing', 'inbox', 'templates']);
/**
 * Trees of blanks, which are pages and not notes: in the folder tree and in pages.names, and
 * no reader of notes returns them (search, Ctrl+O, the "[" list, the notes changed lately,
 * backlinks, the Ripple, the librarian's checks and hub tables). Marks, merge and history take
 * them as they do any page.
 */
export const UNREAD_TREES: ReadonlySet<Tree> = new Set<Tree>(['templates']);
/** The trees of the notes, as TREES orders them. */
export const READ_TREES: readonly Tree[] = TREES.filter((tree) => !UNREAD_TREES.has(tree));
/** Whether a page id, or a folder with its slash, is in a tree of blanks. */
export const isUnread = (id: string): boolean => UNREAD_TREES.has(id.slice(0, id.indexOf('/')) as Tree);
/** The pages whose names a page going to `to` (an id, or a folder with its slash) cannot have: a blank takes a name from a blank alone. */
export const rivalsOf = <P extends { id: string }>(pages: readonly P[], to: string): readonly P[] => (isUnread(to) ? pages : pages.filter((p) => !isUnread(p.id)));

/** Pages in the order a link prefers them: by tree, then by id. */
export function byPreference(a: { id: string; tree: Tree }, b: { id: string; tree: Tree }): number {
  return TREES.indexOf(a.tree) - TREES.indexOf(b.tree) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export interface PageRef {
  tree: Tree;
  path: string;
}

/** A request the store will not carry out; `code` is stable for callers, `message` for the log. */
export class PageRefused extends Error {
  readonly code: 'unsafe' | 'taken' | 'other-tree' | 'missing' | 'stale' | 'title';

  constructor(code: PageRefused['code'], message: string) {
    super(message);
    this.name = 'PageRefused';
    this.code = code;
  }
}

const EXTENSION = '.html';

/** The path itself, or a PageRefused saying why it is not one the store may touch. */
export function checkPath(p: unknown): string {
  const refuse = (why: string) => new PageRefused('unsafe', `${JSON.stringify(p)} is not a page path: ${why}`);
  if (typeof p !== 'string' || p === '') throw refuse('it is empty');
  if (/[\\\0]/.test(p)) throw refuse('it holds a backslash or a null');
  if (p.startsWith('/') || /^[a-z]:/i.test(p)) throw refuse('it is absolute');
  const segments = p.split('/');
  for (const s of segments) {
    if (s === '') throw refuse('it has an empty segment');
    if (s === '.' || s === '..') throw refuse('it leaves the tree');
    if (s.startsWith('.')) throw refuse('it is hidden');
  }
  if (!p.endsWith(EXTENSION)) throw refuse(`it does not end in ${EXTENSION}`);
  return p;
}

export function idOf(ref: PageRef): string {
  return `${ref.tree}/${ref.path}`;
}

/** Where a page's marks are kept, relative to the library: the one place marks/store.ts and a rename agree on. */
export function marksOf(id: string): string {
  return `.neo/marks/${idOf(parseId(id))}.json`;
}

export function parseId(id: unknown): PageRef {
  if (typeof id !== 'string') throw new PageRefused('unsafe', `${JSON.stringify(id)} is not a page id`);
  const slash = id.indexOf('/');
  const tree = id.slice(0, slash);
  if (slash < 0 || !(TREES as readonly string[]).includes(tree)) {
    throw new PageRefused('unsafe', `${JSON.stringify(id)} does not start with a tree and a slash`);
  }
  return { tree: tree as Tree, path: checkPath(id.slice(slash + 1)) };
}

// A title becomes the target of a [[link]], which the grammar ends at ] | # or ^; a
// backtick starts inline code, where no link is read (librarian/links.ts maskCodeSpans).
export const UNLINKABLE = /[[\]|#^`\p{Cc}]/u;

/** The path's title, or a PageRefused('title') when no link could name it. */
export function checkTitle(p: string): string {
  const title = titleOf(p);
  if (title.trim() === '' || title !== title.trim() || UNLINKABLE.test(title)) {
    throw new PageRefused('title', `${JSON.stringify(title)} cannot be a page title: it is empty, has spaces at an end, or holds one of [ ] | # ^ \``);
  }
  return title;
}

/** The file name without .html. */
export function titleOf(p: string): string {
  const name = p.slice(p.lastIndexOf('/') + 1);
  return name.endsWith(EXTENSION) ? name.slice(0, -EXTENSION.length) : name;
}
