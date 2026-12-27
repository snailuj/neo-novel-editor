import { libName } from './names.ts';
import type { Sync } from './sync/engine.ts';
import { mergeBook } from './sync/lists.ts';
import { mergeJson } from './sync/merge-json.ts';
import { StoreError, type BookMeta, type Json, type LibraryStore, type TakenMeta } from './types.ts';

// The store the app uses once a server is set: the folder store over the local copy, with every
// write run through the sync so what it changed is journalled before the write resolves.
// Each write scans the book folder it names and library.json (the catalog a book write may
// touch); creating or copying a book scans the whole copy. Reads go straight to the folder.
// Writes to device-only files (error log, exports, backups) are not synced at all.
//
// library.json, the sidecars and book.json are written whole from what the window last read. A
// pull can change them in between, so each write is merged with the file as it stands
// (merge-json.ts) against what the window last saw of it, kept here per file. A window with the
// book open also reads book.json without taking it in (a change of its own came first), so for
// book.json it says itself which copy it last took (`taken`).

export type SyncedStore = LibraryStore & { readonly root: string; readonly sync: Sync };

export function createSyncedStore(local: LibraryStore, sync: Sync): SyncedStore {
  const LIBRARY = 'library.json';
  const book = (bookId: string) => [libName(bookId), LIBRARY];
  const onBook = <T>(bookId: string, fn: () => Promise<T>) => sync.write(book(bookId), fn);
  const onLibrary = <T>(fn: () => Promise<T>) => sync.write([LIBRARY], fn);
  const everywhere = <T>(fn: () => Promise<T>) => sync.write([''], fn);

  // what the window last read or wrote of each whole-file JSON, as JSON text
  const seen = new Map<string, string>();
  const saw = <T>(key: string, value: T): T => { seen.set(key, JSON.stringify(value)); return value; };
  /** Writes `data`, merged with the disk copy when that changed since the window last saw the file. */
  async function againstDisk<T>(key: string, data: Json, disk: () => Promise<Json>, write: (merged: Json) => Promise<T>): Promise<T> {
    const text = JSON.stringify(data); // as it is now: the window may change it during the write
    const out = await write(await merged(key, data, disk));
    seen.set(key, text); // a write that failed leaves the old one, or its retry would take the new entries for ones removed elsewhere
    return out;
  }
  async function merged(key: string, data: Json, disk: () => Promise<Json>): Promise<Json> {
    const base = seen.get(key);
    if (base === undefined) return data;
    const now = await disk();
    if (now === null || now === undefined || JSON.stringify(now) === base) return data;
    const { value, conflicts } = mergeJson(JSON.parse(base), data, now);
    sync.trace('sync merge', `${key} changed since the window read it: kept both sides' changes`);
    keepLoser(key, conflicts);
    return value;
  }
  /** Where both sides changed one value the window's wins, so the disk copy is kept aside first. */
  function keepLoser(key: string, conflicts: string[]): void {
    if (conflicts.length) sync.keepAside(key, `both changed ${conflicts.slice(0, 5).join(', ')}${conflicts.length > 5 ? ` and ${conflicts.length - 5} more` : ''}`);
  }

  // for each open book, what its window last wrote since it took the copy named by `key`
  const wrote = new Map<string, TakenMeta>();
  async function writeBookMeta(bookId: string, meta: BookMeta, known?: string[], taken?: TakenMeta): Promise<string | { unseen: string[] }> {
    const key = `${libName(bookId)}/book.json`;
    const last = wrote.get(key);
    const base = taken ? (last?.key === taken.key ? last.text : taken.text) : seen.get(key);
    const now = await local.peekBookMeta(bookId);
    let out = meta;
    // a chapter the window has never heard of: the folder store writes nothing and hands it back
    const unseen = known && now && Array.isArray(now.chapterOrder) && now.chapterOrder.some((c) => !known.includes(c));
    if (base !== undefined && now && !unseen && JSON.stringify(now) !== base) {
      const ours = JSON.parse(JSON.stringify(meta)) as BookMeta;
      const { value, conflicts } = mergeBook(JSON.parse(base), ours, now);
      if (JSON.stringify(value) !== JSON.stringify(ours)) sync.trace('sync merge', `${key} changed since the window read it: kept both sides' changes`);
      keepLoser(key, conflicts);
      out = value as BookMeta;
    }
    out = await withoutUnarrived(bookId, out, now, last ? JSON.parse(last.text) : null);
    const stamp = await local.writeBookMeta(bookId, out, known);
    if (typeof stamp !== 'string') return stamp;
    const text = JSON.stringify({ ...meta, modified: stamp });
    if (taken) wrote.set(key, { key: taken.key, text });
    seen.set(key, text);
    return stamp;
  }
  /**
   * A chapter taken out here whose file never arrived (its fetch failed) was shown empty, so
   * nobody has judged its words: it is not named as taken out, and is listed again once here.
   * One this window named before (`last`, what it last wrote) had a file, which its delete took.
   */
  async function withoutUnarrived(bookId: string, meta: BookMeta, now: BookMeta | null, last: BookMeta | null): Promise<BookMeta> {
    const ids = (b: BookMeta | null) => (Array.isArray(b?.removedChapters) ? b.removedChapters as string[] : []);
    const fresh = now ? ids(meta).filter((c) => !ids(now).includes(c) && !ids(last).includes(c)) : [];
    if (!fresh.length) return meta;
    const files = await local.chapterStamps(bookId); // a chapter's file goes after the list that lets it go
    const left = ids(meta).filter((c) => !fresh.includes(c) || c in files);
    return { ...meta, removedChapters: left.length ? left : undefined };
  }
  /** A pull can bring words into a chapter that the window has not looked at since; the delete is of the chapter it saw. */
  async function keepUnseen(bookId: string, chapterId: string, seen: string[]): Promise<void> {
    let text: string;
    try { text = await local.readChapter(bookId, chapterId); } catch (err) {
      if (err instanceof StoreError && err.code === 'not_found') return;
      throw err; // not readable now, so nobody knows what the delete would take away
    }
    if (seen.includes(text) || !text.replace(/<[^>]*>|&nbsp;/g, ' ').trim()) return;
    sync.keepAside(`${libName(bookId)}/chapters/${libName(chapterId)}.html`, 'deleted here before the window had seen these words');
  }
  const chapterPath = (bookId: string, chapterId: string) => `${libName(bookId)}/chapters/${libName(chapterId)}.html`.normalize('NFC');
  // The library file that takes the words of each Unsaved/ copy this process made. The server keeps
  // a copy removed here until it has that file, since the words may be saved on this disk alone.
  const copyOf = new Map<string, string>();
  const keep = async (heldBy: string, fn: () => Promise<string | null>): Promise<string | null> => {
    const file = await sync.write(['Unsaved'], fn);
    if (file !== null) copyOf.set(file, heldBy);
    return file;
  };
  const sidecarKey = (bookId: string, name: string) => `${libName(bookId)}/${libName(name)}.json`;
  const sidecarPath = (bookId: string, name: string) => sidecarKey(bookId, name).normalize('NFC');

  return {
    root: sync.root,
    sync,
    open: () => everywhere(() => local.open()),
    appendErrorLog: (line) => local.appendErrorLog(line),
    // seeds or recovers library.json, and listing may rebuild it from the book folders
    readLibrary: () => onLibrary(async () => saw(LIBRARY, await local.readLibrary())),
    writeLibrary: (data) => onLibrary(() => againstDisk(LIBRARY, data, () => local.peekLibrary(), (out) => local.writeLibrary(out as typeof data))),
    peekLibrary: () => local.peekLibrary(),
    listBooks: () => onLibrary(() => local.listBooks()),

    createBook: (meta) => everywhere(() => local.createBook(meta)),
    duplicateBook: (bookId, title) => everywhere(() => local.duplicateBook(bookId, title)),
    makeBook: (draft) => everywhere(() => local.makeBook(draft)),
    // may rebuild a damaged book.json from its .bak or the chapters
    readBookMeta: (bookId) => onBook(bookId, async () => saw(`${libName(bookId)}/book.json`, await local.readBookMeta(bookId))),
    peekBookMeta: (bookId) => local.peekBookMeta(bookId),
    writeBookMeta: (bookId, meta, known, taken) => onBook(bookId, () => writeBookMeta(bookId, meta, known, taken)),
    trashBook: (bookId, mover) => onBook(bookId, () => local.trashBook(bookId, mover)),

    chapterStamps: (bookId) => local.chapterStamps(bookId),
    // a chapter whose list came first is not blank, and nobody may write in it as if it were
    readChapter: async (bookId, chapterId) => {
      try { return await local.readChapter(bookId, chapterId); } catch (err) {
        if (!(err instanceof StoreError) || err.code !== 'not_found') throw err;
        const at = chapterPath(bookId, chapterId);
        if (await sync.onItsWay(at)) throw new StoreError('not_here', `${at}: its file has not arrived yet`, { cause: err });
        return local.readChapter(bookId, chapterId); // it may have come since
      }
    },
    // a chapter's save removes the Unsaved/ copy of its words; the server keeps that copy until it has the chapter
    writeChapter: (bookId, chapterId, html, expected) => sync.write(book(bookId), () => local.writeChapter(bookId, chapterId, html, expected), { folder: 'Unsaved', heldBy: chapterPath(bookId, chapterId) }),
    // words a refused save left only in the window: they go up too, so they outlast this device
    keepUnsaved: (bookId, chapterId, html) => keep(chapterPath(bookId, chapterId), () => local.keepUnsaved(bookId, chapterId, html)),
    keepUnsavedList: (bookId, name, data) => keep(sidecarPath(bookId, name), () => local.keepUnsavedList(bookId, name, data)),
    dropUnsaved: async (file) => {
      const heldBy = copyOf.get(file);
      const gone = await sync.write(heldBy ? [] : ['Unsaved'], () => local.dropUnsaved(file), heldBy ? { folder: 'Unsaved', heldBy } : undefined);
      if (gone) copyOf.delete(file);
      return gone;
    },
    deleteChapter: (bookId, chapterId, seen) => onBook(bookId, async () => {
      if (seen) await keepUnseen(bookId, chapterId, seen);
      return local.deleteChapter(bookId, chapterId);
    }),

    readAux: (bookId, name) => local.readAux(bookId, name),
    writeAux: (bookId, name, html, expected) => onBook(bookId, () => local.writeAux(bookId, name, html, expected)),

    listSnapshots: (bookId) => local.listSnapshots(bookId),
    readSnapshotFile: (bookId, name, file) => local.readSnapshotFile(bookId, name, file),
    writeSnapshotFile: (bookId, name, file, text) => onBook(bookId, () => local.writeSnapshotFile(bookId, name, file, text)),
    removeSnapshot: (bookId, name) => onBook(bookId, () => local.removeSnapshot(bookId, name)),

    // a damaged sidecar is recovered and written back
    readJSON: (bookId, name, fallback) => onBook(bookId, async () => {
      const value = await local.readJSON(bookId, name, null);
      // no file yet: the window saw the fallback, so a file a pull brings in is merged with
      return saw(sidecarKey(bookId, name), value === null ? fallback : value);
    }),
    // (it removes the Unsaved/ copy of its words, as a chapter's does)
    writeJSON: (bookId, name, data) => sync.write(book(bookId), () => againstDisk(sidecarKey(bookId, name), data, () => local.readJSON(bookId, name, null), (out) => local.writeJSON(bookId, name, out)), { folder: 'Unsaved', heldBy: sidecarPath(bookId, name) }),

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
