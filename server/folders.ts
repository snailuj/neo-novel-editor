// The list mode (--folders): the server serves the clone's top, but only the names listed.
// Everything else there (_meta/, .github/, a stray file) is never read, written or committed.
import { lstatSync, type Dirent } from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from './errors.ts';
import type { Log } from './log.ts';
import { checkPath, foldKey } from './paths.ts';
import type { Disk, Tree } from './tree.ts';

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

/**
 * Whether what exists of `p` under `root` goes through a link or a junction, or is one: a
 * name that is listed could then lead to one that is not.
 */
async function throughLink(root: string, p: string): Promise<boolean> {
  let at = root;
  for (const segment of p.split('/')) {
    at = path.join(at, segment);
    try {
      if ((await lstat(at)).isSymbolicLink()) return true;
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      throw e;
    }
  }
  return false;
}

/** The disk as the tree's rescan sees it: nothing reached by a link is a file, so it is never hashed and is told as gone. */
export function noLinks(root: string): Disk {
  return {
    async stat(file) {
      if (await throughLink(root, path.relative(root, file).split(path.sep).join('/'))) return { isFile: () => false };
      return stat(file);
    },
    readdir: (dir) => readdir(dir),
  };
}

/** The link that what exists of `p` under `root` goes through first, or is, relative to `root`; null for none. For a caller that cannot wait. */
export function linkOn(root: string, p: string): string | null {
  const segments = p.split('/');
  for (let n = 1; n <= segments.length; n += 1) {
    const at = segments.slice(0, n).join('/');
    const found = lstatSync(path.join(root, at), { throwIfNoEntry: false });
    // nothing lies below a file or below nothing, and lstat would throw for the first
    if (!found?.isDirectory()) return found?.isSymbolicLink() ? at : null;
  }
  return null;
}

/**
 * The list as the librarian's stores ask it, which read the disk themselves: whether `p`
 * under `root` is served and reached by no link.
 */
export const servedOnDisk = (folders: Folders, root: string) => (p: string): boolean => folders.serves(p) && linkOn(root, p) === null;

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
  const link = await throughLink(root, '.neo') ? '.neo' : await linkBelow(root, '.neo');
  if (link) throw new ApiError('linked', 409, `${link} is a link, and the librarian follows none in .neo: put a plain file or folder in its place, then ask again`, { path: link });
}

/** `tree`, whose library is `root`, refusing every path the list does not serve before the tree sees it. */
export function serveOnly(tree: Tree, folders: Folders, root: string): Tree {
  async function refuseUnserved(...paths: string[]): Promise<void> {
    for (const p of paths) {
      // first, as the tree would: `inbox/../_meta` begins with a listed name
      checkPath(p);
      if (!folders.serves(p) || await throughLink(root, p)) throw new ApiError('not_served', 403, `not served: ${p}`, { path: p });
    }
  }
  const served = (paths: readonly string[]) => paths.filter((p) => folders.serves(p));
  return {
    ...tree,
    async read(p) {
      await refuseUnserved(p);
      return tree.read(p);
    },
    async put(p, bytes, pre) {
      await refuseUnserved(p);
      return tree.put(p, bytes, pre);
    },
    async remove(p, ifMatch, device) {
      await refuseUnserved(p);
      return tree.remove(p, ifMatch, device);
    },
    async move(from, to, ifMatch, device) {
      await refuseUnserved(from, to);
      return tree.move(from, to, ifMatch, device);
    },
    version: (p) => (folders.serves(p) ? tree.version(p) : null),
    exclusive: (job) => tree.exclusive((held) => job({ rescan: (paths) => held.rescan(served(paths)) })),
    rescan: (paths) => tree.rescan(served(paths)),
  };
}
