// The list mode (--folders): the server serves the clone's top, but only the names listed.
// Everything else there (_meta/, .github/, a stray file) is never read, written or committed.
import { lstatSync } from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from './errors.ts';
import { checkPath } from './paths.ts';
import type { Disk, Tree } from './tree.ts';

export interface Folders {
  /** Whether a path is one the server may touch: below a listed folder, or a listed file. Exact case. */
  serves(p: string): boolean;
  /** What is served, as /v1/state says it: sorted, folders ending in `/`. */
  names(): string[];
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
  return {
    serves(p) {
      const slash = p.indexOf('/');
      if (slash === -1) return files.has(p);
      const top = p.slice(0, slash);
      return (folders.has(top) || top.startsWith(BOOK)) && p.length > slash + 1;
    },
    names: () => [...names],
  };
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

/**
 * The list as the librarian's stores ask it, which read the disk themselves: whether `p`
 * under `root` is served and reached by no link. Synchronous, for their walks.
 */
export function servedOnDisk(folders: Folders, root: string): (p: string) => boolean {
  const linked = (p: string) => {
    let at = root;
    for (const segment of p.split('/')) {
      at = path.join(at, segment);
      const found = lstatSync(at, { throwIfNoEntry: false });
      // nothing lies below a file or below nothing, and lstat would throw for the first
      if (!found?.isDirectory()) return found?.isSymbolicLink() ?? false;
    }
    return false;
  };
  return (p) => folders.serves(p) && !linked(p);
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
