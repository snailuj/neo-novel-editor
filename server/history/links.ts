// Whether a path is reached by a link, or is no file that can be read. Here, not in server/folders.ts, since the plugin's
// build takes server/history and nothing else of the server.
import { accessSync, constants, lstatSync } from 'node:fs';
import path from 'node:path';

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

/** The link that `p` under `root` lies beyond; null for none, for `p` being the link itself, and where a folder may not be looked into. */
export function linkAbove(root: string, p: string): string | null {
  const above = p.replace(/\/$/, '').split('/').slice(0, -1).join('/');
  try {
    return above === '' ? null : linkOn(root, above);
  } catch {
    return null; // `unreadable` tells of such a file
  }
}

/** Whether `p` under `root` is there and git could not add it: a pipe or the like, or a file that may not be read. One such stops a whole commit. */
export function unreadable(root: string, p: string): boolean {
  const file = path.join(root, p);
  try {
    const found = lstatSync(file);
    if (!found.isFile()) return !found.isDirectory() && !found.isSymbolicLink();
    accessSync(file, constants.R_OK);
    return false;
  } catch (err) {
    return !['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');
  }
}
