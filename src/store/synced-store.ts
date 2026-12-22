import { libName } from './names.ts';
import type { Sync } from './sync/engine.ts';
import type { LibraryStore } from './types.ts';

// The store the app uses once a server is set: the folder store over the local copy, with every
// write run through the sync so what it changed is journalled before the write resolves.
// Each write scans the book folder it names and library.json (the catalog a book write may
// touch); creating or copying a book scans the whole copy. Reads go straight to the folder.
// Writes to device-only files (error log, exports, backups) are not synced at all.

export type SyncedStore = LibraryStore & { readonly root: string; readonly sync: Sync };

export function createSyncedStore(local: LibraryStore, sync: Sync): SyncedStore {
  const LIBRARY = 'library.json';
  const book = (bookId: string) => [libName(bookId), LIBRARY];
  const onBook = <T>(bookId: string, fn: () => Promise<T>) => sync.write(book(bookId), fn);
  const onLibrary = <T>(fn: () => Promise<T>) => sync.write([LIBRARY], fn);
  const everywhere = <T>(fn: () => Promise<T>) => sync.write([''], fn);

  return {
    root: sync.root,
    sync,
    open: () => everywhere(() => local.open()),
    appendErrorLog: (line) => local.appendErrorLog(line),
    // seeds or recovers library.json, and listing may rebuild it from the book folders
    readLibrary: () => onLibrary(() => local.readLibrary()),
    writeLibrary: (data) => onLibrary(() => local.writeLibrary(data)),
    peekLibrary: () => local.peekLibrary(),
    listBooks: () => onLibrary(() => local.listBooks()),

    createBook: (meta) => everywhere(() => local.createBook(meta)),
    duplicateBook: (bookId, title) => everywhere(() => local.duplicateBook(bookId, title)),
    // may rebuild a damaged book.json from its .bak or the chapters
    readBookMeta: (bookId) => onBook(bookId, () => local.readBookMeta(bookId)),
    writeBookMeta: (bookId, meta, known) => onBook(bookId, () => local.writeBookMeta(bookId, meta, known)),
    trashBook: (bookId, mover) => onBook(bookId, () => local.trashBook(bookId, mover)),

    chapterStamps: (bookId) => local.chapterStamps(bookId),
    readChapter: (bookId, chapterId) => local.readChapter(bookId, chapterId),
    writeChapter: (bookId, chapterId, html, expected) => onBook(bookId, () => local.writeChapter(bookId, chapterId, html, expected)),
    deleteChapter: (bookId, chapterId) => onBook(bookId, () => local.deleteChapter(bookId, chapterId)),

    readAux: (bookId, name) => local.readAux(bookId, name),
    writeAux: (bookId, name, html, expected) => onBook(bookId, () => local.writeAux(bookId, name, html, expected)),

    listSnapshots: (bookId) => local.listSnapshots(bookId),
    readSnapshotFile: (bookId, name, file) => local.readSnapshotFile(bookId, name, file),
    writeSnapshotFile: (bookId, name, file, text) => onBook(bookId, () => local.writeSnapshotFile(bookId, name, file, text)),
    removeSnapshot: (bookId, name) => onBook(bookId, () => local.removeSnapshot(bookId, name)),

    // a damaged sidecar is recovered and written back
    readJSON: (bookId, name, fallback) => onBook(bookId, () => local.readJSON(bookId, name, fallback)),
    writeJSON: (bookId, name, data) => onBook(bookId, () => local.writeJSON(bookId, name, data)),

    setCover: (bookId, sourcePath) => onBook(bookId, () => local.setCover(bookId, sourcePath)),
    removeCover: (bookId) => onBook(bookId, () => local.removeCover(bookId)),
    readCover: (bookId, name) => local.readCover(bookId, name),
    hasBook: (bookId) => local.hasBook(bookId),
    fetchFromICloud: () => local.fetchFromICloud(),
    writeExport: (name, data) => local.writeExport(name, data),
    backup: (fork, options) => local.backup(fork, options),
    writePainting: (bookId, painting) => onBook(bookId, () => local.writePainting(bookId, painting)),
  };
}
