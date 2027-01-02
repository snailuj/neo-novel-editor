// A library that is a folder of a larger repository (the server's hoard clone keeps it at
// `library/`), a list of names at the top of one (the server's --folders), or the whole
// repository (the plugin). Every git command that stages, commits or lists names these
// paths, never `.`, so nothing outside the library is swept in, and every name git reports
// is mapped back to a library-relative one.
import type { Folders } from '../folders.ts';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { linkAbove, linkOn, unreadable } from './links.ts';
import type { Git, GitLog } from './runner.ts';

/**
 * Left out of the history: NEO's temp and backup copies, Finder and iCloud litter, the daily
 * backups, emailed exports, a book still being made, the error log, and the catalog NEO
 * regenerates. A book's snapshots are not among them: they hold the writer's words, and git is
 * the only backup they have.
 */
export const IGNORED = [
  '*.tmp',
  '*.bak',
  '.DS_Store',
  '*.icloud',
  'Backups/',
  'Exports/',
  '.making/',
  'neo-errors.log',
  '_catalog.txt',
];

/** What a library's own .gitignore need not say: one written before NEO made books in one step does not. */
const NEVER = ['.making/'];

/** A line NEO wrote in a library's .gitignore before snapshots went into the history. */
const OLD_SNAPSHOT_LINE = 'book-*/snapshots/';
/** A file of a book's snapshot, wherever the book's folder is. */
const SNAPSHOT_FILE = /(^|\/)book-[^/]+\/snapshots\/[^/]+\/[^/]+\.(html|json)$/;

export interface LibraryRepo {
  /** The top of the work tree. */
  top: string;
  /** '' when the library is the repository; else the library's path below top, with a trailing slash. */
  prefix: string;
  /** The absolute library folder. */
  library: string;
  /** Extra gitignore-style patterns kept out of commits, beside IGNORED; used only when the library is part of a larger repository. */
  ignore?: readonly string[];
  /** When the library is a list of names at the top: the list. prefix is '' and library is top. */
  folders?: Folders;
}

/** Whether the library is only part of its repository, so the rest must be kept out by name. */
export const isPart = (repo: LibraryRepo): boolean => repo.prefix !== '' || repo.folders !== undefined;

/** Whether a name git gave, from the top, is in a library that is part of its repository. */
export const inLibrary = (repo: LibraryRepo, name: string): boolean => (repo.folders ? repo.folders.serves(name) : repo.prefix !== '' && name.startsWith(repo.prefix));

/** What the plugin passes: a library folder that is its own repository. */
export type RepoLike = LibraryRepo | string;

export function toRepo(repo: RepoLike): LibraryRepo {
  return typeof repo === 'string' ? { top: repo, prefix: '', library: repo } : repo;
}

/**
 * The whole library as pathspecs, for commands that accept one that matches nothing
 * (diff, status, ls-files). A list's books are the only names that are a pattern.
 */
export function wholeSpecs(repo: LibraryRepo): string[] {
  if (!repo.folders) return [`:(top,literal)${repo.prefix}`];
  return repo.folders.names().map((name) => (name.includes('*') ? `:(top,glob)${escapeGlob(repo.prefix)}${name}**` : literalSpec(repo, name)));
}

/** One library-relative path as a pathspec. */
export const literalSpec = (repo: LibraryRepo, rel: string): string => `:(top,literal)${repo.prefix}${rel}`;

export const excludeSpec = (repo: LibraryRepo, rel: string): string => `:(top,exclude,literal)${repo.prefix}${rel}`;

/** A path as a commit holds it, for `commit:path`. */
export const blobPath = (repo: LibraryRepo, rel: string): string => `${repo.prefix}${rel}`;

/** Glob metacharacters in a folder name must not act as wildcards. */
const escapeGlob = (s: string): string => s.replace(/[\\*?[\]]/g, (c) => `\\${c}`);

/**
 * The ignore patterns as exclude pathspecs, for a library that cannot have a .gitignore of
 * its own; one that has is left to it, but for NEVER. A pattern with no slash but a trailing one matches at any depth, as in
 * .gitignore; one with a slash inside is anchored to the library.
 */
export function ignoreSpecs(repo: LibraryRepo, patterns: readonly string[]): string[] {
  const left = isPart(repo) ? [...patterns, ...(repo.ignore ?? [])] : patterns.filter((pattern) => NEVER.includes(pattern));
  return left.map((pattern) => {
    const dir = pattern.endsWith('/');
    const body = dir ? pattern.slice(0, -1) : pattern;
    const anchored = body.includes('/');
    return `:(top,exclude,glob)${escapeGlob(repo.prefix)}${anchored ? '' : '**/'}${body}${dir ? '/**' : ''}`;
  });
}

/**
 * Names git returned (relative to the top of the work tree) as library-relative names.
 * A name outside the library is dropped and logged: it should be unreachable, since every
 * command carries the library's pathspec, and passing it on would give the gate and the
 * callers a path they could not read.
 */
export function libraryNames(repo: LibraryRepo, names: readonly string[], log?: GitLog): string[] {
  if (!isPart(repo)) return [...names];
  const inside: string[] = [];
  const outside: string[] = [];
  for (const name of names) (inLibrary(repo, name) ? inside : outside).push(name);
  if (outside.length) log?.('warn', 'git.outside_library: names outside the library were dropped', { prefix: repo.prefix, names: outside });
  return inside.map((name) => name.slice(repo.prefix.length));
}

export interface CommitSpecs {
  /** For diff and commit: what names the library's part of this commit; none when it has nothing git can take. */
  all: string[];
  /** The git commands that stage it, run from the top. */
  add: { args: string[]; input?: string }[];
  /**
   * What the diff and the commit leave out: the excludes given, and what was found that
   * would fail them. They go before the specs: git takes the folder that all the specs share
   * off each pathspec, excludes too, and so misreads an exclude of another place. It finds
   * no shared folder when the first pathspec is an exclude.
   */
  excludes: string[];
  /** The links that changed files lie beyond, below the listed names: left out, and still to be logged. */
  linked: string[];
}

/** Those of the names git lists that are not beyond a link, and the links the others are beyond. */
function apart(repo: LibraryRepo, names: readonly string[]): { near: string[]; links: string[] } {
  const links = new Set<string>();
  const near = names.filter((name) => {
    const link = linkAbove(repo.library, name.slice(repo.prefix.length));
    if (link !== null) links.add(link);
    return link === null;
  });
  return { near, links: [...links] };
}

/**
 * Those of `specs` with one of the staged `names` under them, and every exclude. `git commit` fails on one with
 * nothing under it, as when a folder's one new file has gone since the specs were made.
 */
export function specsHolding(repo: LibraryRepo, specs: readonly string[], names: readonly string[]): string[] {
  const held = new Set(names.flatMap((name) => {
    const steps = name.split('/');
    const above = steps.slice(1).map((_, i) => `${steps.slice(0, i + 1).join('/')}/`);
    return ['', ...above, name].map((at) => literalSpec(repo, at));
  }));
  return specs.filter((spec) => spec.startsWith(':(top,exclude,') || held.has(spec) || held.has(`${spec}/`));
}

/** The names last logged as left out, by library and reason, so the same ones are not logged at every commit. */
const lastLeftOut = new Map<string, string>();

/** Logs `names`, left out of a commit for the reason `message` gives, when they are not those of the commit before. */
export function logLeftOut(repo: LibraryRepo, message: string, names: readonly string[], log?: GitLog): void {
  const key = `${repo.library}\n${message}`;
  const said = names.join('\n');
  if (said !== '' && said !== lastLeftOut.get(key)) log?.('warn', message, { names });
  lastLeftOut.set(key, said);
}

/** Those of the list's names, and of `held`, that are a link now. git takes no path beyond one: `git add` fails on it, and the commit with it. */
function linkedNames(repo: LibraryRepo, held: readonly string[], log?: GitLog): Set<string> {
  const names = [...new Set([...repo.folders!.names(), ...held])].sort().filter((name) => linkOn(repo.library, name.replace(/\/$/, '')) !== null);
  logLeftOut(repo, 'git.linked_left_out: a served name is a link, so nothing below it is committed until it is a plain file or folder again', names, log);
  return new Set(names);
}

/** Whether git's answer spells a name with the sign for bytes that are not text, and no file has that name: the real one is lost, and `update-index` would pass over it in silence. */
const misread = (repo: LibraryRepo, name: string): boolean => name.includes('\ufffd') && !existsSync(path.join(repo.library, name));

/** Whether the library's own ignore file still holds the old snapshot line. Read, never rewritten: the file is the writer's. */
function hidesSnapshots(library: string): boolean {
  try {
    return readFileSync(path.join(library, '.gitignore'), 'utf8').split(/\r?\n/).includes(OLD_SNAPSHOT_LINE);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

/**
 * The snapshot files that the old line hides from git, by their names from the top. They are
 * then new files like any other, given to `update-index` by name; once tracked, no ignore file
 * touches them.
 */
async function hiddenSnapshots(git: Git, repo: LibraryRepo, excludes: readonly string[], asked: readonly string[]): Promise<string[]> {
  if (!hidesSnapshots(repo.library)) return [];
  const { stdout } = await git.run(repo.top, ['ls-files', '-z', '--full-name', '--others', '--ignored', '--exclude-standard', '--', ...excludes, ...asked]);
  return stdout.split('\0').filter((name) => SNAPSHOT_FILE.test(name));
}

/**
 * The whole library for a commit, or `paths` of it. `git add` and `git commit` fail on a
 * pathspec that matches nothing, so each is narrowed to what git has something under: in the
 * work tree, the index, or HEAD alone (a deletion staged already, which no add may name).
 * Tracked files are added with -u, since -A refuses a name the clone's ignore file also
 * holds, in an exclude too; a file that is ignored and not tracked is in none of the three.
 * New files are given to `update-index` one by one: it takes a name as it is, whatever the
 * ignore file says, and passes over one that has gone since it was listed. No name at all
 * means nothing to commit: excludes alone would take the whole repository. A library that is
 * the whole repository is named as it is, unless an old ignore line hides snapshots in it.
 * Of the others nothing beyond a link is staged: Git for
 * Windows takes a junction for the folder it leads to, and would read the files there.
 */
export async function commitSpecs(git: Git, repo: LibraryRepo, excludes: readonly string[], paths?: readonly string[], log?: GitLog): Promise<CommitSpecs> {
  const asked = paths?.map((p) => literalSpec(repo, p)) ?? wholeSpecs(repo);
  if (!asked.length) return { all: [], add: [], excludes: [], linked: [] };
  const hidden = await hiddenSnapshots(git, repo, excludes, asked);
  if (!isPart(repo) && !paths && !hidden.length) return { all: asked, add: [{ args: ['add', '-A', '--', ...excludes, ...asked] }], excludes: [...excludes], linked: [] };
  const under = async (...command: string[]) => {
    const { stdout } = await git.run(repo.top, [...command, '-z', '--', ...excludes, ...asked]);
    return stdout.split('\0').filter(Boolean);
  };
  const listed = [...await under('ls-files', '--full-name', '--others', '--exclude-standard'), ...hidden];
  const { near: others, links: beside } = apart(repo, listed);
  const { near: modified, links: above } = apart(repo, await under('ls-files', '--full-name', '--modified'));
  const links = [...new Set([...beside, ...above])];
  const beyond = (name: string) => links.some((link) => name.startsWith(`${link}/`));
  // what a commit names a file by: itself, the listed folder or file it is under, or the library
  const spoken = (name: string) => (paths ? name : repo.folders ? name.replace(/\/.*/s, '/') : '');
  // only what git would read now: a file as it was committed is not opened again
  const stuck = libraryNames(repo, [...modified, ...others]).filter((name) => unreadable(repo.library, name));
  if (!paths) logLeftOut(repo, 'git.unreadable_left_out: a file cannot be read, or something else is in its place, so it is kept out of the history until that is put right', [...stuck].sort(), log);
  const named = (names: readonly string[]) => [...new Set(libraryNames(repo, names).filter((name) => !stuck.includes(name)).map(spoken))];
  const tracked = named(await under('ls-files', '--full-name', '--cached'));
  const staged = named(await under('diff', '--cached', '--name-only', '--no-renames'));
  // a folder with a repository of its own is the only one listed as a folder; adding it fails while it has no commit
  const own = others.filter((name) => name.endsWith('/')).map((name) => name.slice(repo.prefix.length));
  if (!paths) logLeftOut(repo, 'git.own_repo_left_out: a folder holds a repository of its own, so it is kept out of the history', own, log);
  const files = others.filter((name) => !name.endsWith('/'));
  const untracked = named(files);
  const linked = repo.folders && !paths ? linkedNames(repo, [...tracked, ...named(listed), ...staged], log) : new Set<string>();
  const specs = (names: readonly string[]) => names.filter((name) => !linked.has(name) && !beyond(name)).map((name) => literalSpec(repo, name));
  const left = [...excludes, ...[...links, ...own, ...stuck].map((name) => excludeSpec(repo, name))];
  const known = specs(tracked);
  const fresh = libraryNames(repo, files).filter((name) => !stuck.includes(name) && !links.includes(name) && !linked.has(spoken(name)));
  if (!paths) logLeftOut(repo, 'git.unnamed_left_out: the name of a new file is not UTF-8 text, so it is kept out of the history until it is renamed', fresh.filter((name) => misread(repo, name)), log);
  const add: CommitSpecs['add'] = [];
  if (known.length) add.push({ args: ['add', '-u', '--', ...left, ...known] });
  // --remove passes over a name that is not there; --replace is what `git add` does where a file and a folder change places
  if (fresh.length) add.push({ args: ['update-index', '--add', '--remove', '--replace', '-z', '--stdin'], input: fresh.map((name) => `${blobPath(repo, name)}\0`).join('') });
  return { all: [...new Set(specs([...tracked, ...untracked, ...staged]))], add, excludes: left, linked: links.filter((link) => !linked.has(`${link}/`)) };
}
