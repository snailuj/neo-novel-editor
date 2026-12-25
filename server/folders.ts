// The list mode (--folders): the server serves the clone's top, but only the names listed.
// Everything else there (_meta/, .github/, a stray file) is never read, written or committed.

export interface Folders {
  /** Whether a path is one the server may touch: below a listed folder, or a listed file. Exact case. */
  serves(p: string): boolean;
  /** What is served, as /v1/state says it: sorted, folders ending in `/`. */
  names(): string[];
}

// The app's own names are served whatever the list says: in code, so no list can lose a book.
const OWN_FILES = ['library.json'];
const OWN_FOLDERS = ['.neo', 'Unsaved'];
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
