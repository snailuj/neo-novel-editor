// Whether a path is reached by a link. Here, not in server/folders.ts, since the plugin's
// build takes server/history and nothing else of the server.
import { lstatSync } from 'node:fs';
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
