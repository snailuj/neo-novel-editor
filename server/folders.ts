// What the server may touch. In list mode (--folders) it serves the clone's top, but only the
// names listed: everything else there (_meta/, .github/, a stray file) is never read, written or
// committed. In both modes no request goes through a link (servedIn).
import { lstatSync, realpathSync, type Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from './errors.ts';
import { linkOn } from './history/links.ts';
import type { Log } from './log.ts';
import { checkPath, foldKey } from './paths.ts';

export interface Folders {
  /** Whether a path is one the server may touch: below a listed folder, or a listed file. Exact case. */
  serves(p: string): boolean;
  /** What is served, as /v1/state says it: sorted, folders ending in `/`. */
  names(): string[];
  /** Of `names`, those the list was given, without the app's own. */
  listed(): string[];
}

// The app's own names are served whatever the list says: in code, so no list can lose a book.
const OWN_FILES = ['library.json'];
const OWN_FOLDERS = ['.neo', 'Conflicts', 'Unsaved'];
const BOOK = 'book-';

/** `entries` are names at the clone's top, already checked: one with a dot is a file, else a folder. */
export function listFolders(entries: readonly string[]): Folders {
  const files = new Set([...entries.filter((e) => e.includes('.')), ...OWN_FILES]);
  const folders = new Set([...entries.filter((e) => !e.includes('.')), ...OWN_FOLDERS]);
  const names = [...files, ...[...folders].map((f) => `${f}/`), `${BOOK}*/`].sort();
  const given = entries.map((e) => (e.includes('.') ? e : `${e}/`)).sort();
  return {
    serves(p) {
      const slash = p.indexOf('/');
      if (slash === -1) return files.has(p);
      const top = p.slice(0, slash);
      return (folders.has(top) || top.startsWith(BOOK)) && p.length > slash + 1;
    },
    names: () => [...names],
    listed: () => [...given],
  };
}

const bare = (name: string) => name.replace(/\/$/, '');

/** The served name (one of `names`) that a disk which folds case takes `entry` for, though it is spelt differently. */
function mistakenFor(entry: Dirent, names: readonly string[]): string | undefined {
  const key = foldKey(entry.name);
  return names.map(bare).find((name) => (name === `${BOOK}*`
    // a file is never taken for a book, which is a folder
    ? key.startsWith(BOOK) && !entry.name.startsWith(BOOK) && !entry.isFile()
    : key === foldKey(name) && entry.name !== name));
}

/**
 * Compares the list with the clone's top, before anything is read or written through it.
 * Throws when an entry differs from a served name only as some disks do not see: there, the
 * tree does not know the entry, so a device's write of a new file would replace it. On every
 * platform, since a clone moves between them. A listed name that is missing or is of the
 * other kind is only logged: a folder can come later.
 */
export async function checkTop(root: string, folders: Folders, log: Log): Promise<void> {
  const top = await readdir(root, { withFileTypes: true });
  const clashes = top.flatMap((entry) => {
    const name = mistakenFor(entry, folders.names());
    if (name === undefined) return [];
    const how = entry.name.normalize('NFC') === name ? 'the same letters stored as other characters' : 'the same but for case';
    return [`the clone's top holds ${JSON.stringify(entry.name)} and the server serves ${JSON.stringify(name)}, ${how}`];
  });
  if (clashes.length) throw new Error(`${clashes.join('; ')}. On some disks a device's write would replace what the clone holds. Rename it in the clone, or give --folders the name exactly as the clone spells it, then start the server again`);
  for (const name of folders.listed()) {
    const entry = top.find((e) => e.name === bare(name));
    if (!entry) log('warn', 'folders.missing', { name: bare(name) });
    else if (name.endsWith('/') ? entry.isFile() : entry.isDirectory()) log('warn', 'folders.wrong_kind', { name: bare(name), listedAs: name.endsWith('/') ? 'folder' : 'file' });
  }
}

/** Where `dir` is once every link is followed; for one not there yet, where making it would put it. */
export function realOf(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch (e) {
    // a link that leads nowhere is there, and nothing can be made in its place
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || lstatSync(dir, { throwIfNoEntry: false })) throw e;
    return path.join(realOf(path.dirname(dir)), path.basename(dir));
  }
}

/** Whether what exists of `p` below `root` is a link or goes through one. A name no disk takes is neither. */
function linked(root: string, p: string): boolean {
  try {
    return linkOn(root, p) !== null;
  } catch (e) {
    if (['ENAMETOOLONG', 'EINVAL'].includes((e as NodeJS.ErrnoException).code ?? '')) return false;
    throw e;
  }
}

/**
 * The page whose marks (`.neo/marks/<id>.json`) or details (`.neo/pages/<id>.json`) a path holds, or
 * null for another path: `.neo/pages/renames.json` is of no one page. In any case, as some disks see it.
 */
export function pageOf(p: string): string | null {
  const [top, kind, ...id] = p.split('/');
  return foldKey(top!) === '.neo' && ['marks', 'pages'].includes(foldKey(kind ?? '')) && id.length > 1 ? id.join('/').replace(/\.json$/, '') : null;
}

/** The files kept for a page beside it. */
export const keptFor = (page: string): string[] => ['marks', 'pages'].map((kind) => `.neo/${kind}/${page}.json`);

/** Whether a path is on the list, where there is one, and for a page's marks or details the page too. What `servedIn` asks of a name, before it asks the disk. */
export function onList(folders: Folders | undefined, p: string): boolean {
  const page = pageOf(p);
  return (folders?.serves(p) ?? true) && (page === null || onList(folders, page));
}

/** Whether the server may touch a library path. Throws where the library is no longer the folder it was. */
export type Served = (p: string) => boolean;

/**
 * The one rule of what a request may reach, asked just before a file is read, written, moved,
 * deleted or named: a good path, on the list where there is one, with no link on the way
 * below `root`. A page's marks and details are served where the page is; `Folders.serves`, which
 * a commit goes by, takes them all. The library's own folder may be reached by a link, as it is at the start. One
 * put in its place later is an error, not a library whose every file is gone.
 */
export function servedIn(root: string, folders?: Folders): Served {
  const base = realOf(root);
  const moved = () => { try { return realOf(root) !== base; } catch { return true; } };
  const reaches = (p: string): boolean => {
    try { checkPath(p); } catch { return false; }
    const page = pageOf(p);
    return onList(folders, p) && !linked(root, p) && (page === null || reaches(page));
  };
  return (p) => {
    if (moved()) throw new ApiError('library_moved', 503, 'the library folder is not the one the server started with: put it back, or start the server again');
    return reaches(p);
  };
}

/** The same question of a file named by where it is on the disk, as hoard's tools and git name theirs. */
export const servesFile = ({ library, serves }: { library: string; serves: Served }, file: string): boolean => serves(path.relative(library, file).split(path.sep).join('/'));

export const notServed = (p: string) => new ApiError('not_served', 403, `not served: ${p}`, { path: p });

/** A link in the folder `p` of `root`, at any depth, or null. Each folder's listing says what is a link, so no file is asked after. */
async function linkBelow(root: string, p: string): Promise<string | null> {
  let entries: Dirent[];
  try {
    entries = await readdir(path.join(root, p), { withFileTypes: true });
  } catch (e) {
    // not there, or gone since its parent was listed: nothing to follow
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return null;
    throw e;
  }
  const link = entries.find((entry) => entry.isSymbolicLink());
  if (link) return `${p}/${link.name}`;
  const below = await Promise.all(entries.filter((entry) => entry.isDirectory()).map((entry) => linkBelow(root, `${p}/${entry.name}`)));
  return below.find((found) => found !== null) ?? null;
}

/**
 * Refuses while `.neo` under `root` is a link or holds one. The librarian's stores read,
 * list and make their files there themselves, not through the tree, so this is asked once
 * before any of them runs rather than by each at every file.
 */
export async function refuseLinked(root: string): Promise<void> {
  const link = linkOn(root, '.neo') ?? await linkBelow(root, '.neo');
  if (link) throw new ApiError('linked', 409, `${link} is a link, and the librarian follows none in .neo: put a plain file or folder in its place, then ask again`, { path: link });
}
