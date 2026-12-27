// window.neo's storage calls over the server's API, as Pocket answers them over the phone's folder
// (src/store/types.ts has the contract of each).
import { StoreError, type BookMeta, type Json, type TakenMeta } from '../store/types.ts';
import { libName } from '../store/names.ts';
import { bookCalls } from './books.ts';
import { SyncOffline, type ServerFiles } from './files.ts';
import { auxPath, chapterPath, createFile, listPath, readText, type Shelf } from './shared.ts';
import type { Notice, Writes } from './writes.ts';

export interface WebStoreOptions {
  files: ServerFiles;
  writes: Writes;
  t(text: string): string;
  notify(notice: Notice): void;
  /** What the window says one of its lists held when it last read or wrote it (app/cards.js sidecarBase). */
  pageBase?(bookId: string, name: string): string | undefined;
  clock?: () => number;
  /** How long one look at the server answers for. */
  freshFor?: number;
}

const firstRun = () => ({
  authorName: '', penNames: [], firstRunDone: false, pageTheme: 'night',
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] as string[] }],
});

export function createWebStore(options: WebStoreOptions) {
  // `t` by itself, not `options.t(…)`: the translation scan looks for the bare call
  const { files, writes, t, clock = Date.now, freshFor = 1000 } = options;
  let asked = -Infinity;
  /** The text each list was last given to the page or taken from it, by object and by file. */
  const bases = new WeakMap<object, string>();
  const seen = new Map<string, string>();
  const wrote = new Map<string, TakenMeta>();
  const chapterLists = new Map<string, unknown[]>();
  const readAhead = new Set<string>();
  let started = false;

  const shelf: Shelf = {
    files,
    writes,
    t: options.t,
    notify: options.notify,
    async fresh() {
      if (clock() - asked < freshFor) return;
      await files.refreshIfReachable();
      asked = clock();
    },
    readText: (path) => readText(files, path),
    remember(path, value, text) {
      seen.set(path, text);
      const title = path.endsWith('/book.json') && (value as BookMeta | null)?.title;
      if (path.endsWith('/book.json')) writes.showedList(path, text);
      if (typeof title === 'string' && title) writes.titled(path.split('/')[0]!, title);
      if (value && typeof value === 'object') bases.set(value, text);
    },
    create: (path, text) => createFile(files, path, text),
  };

  /** Words of this file still waiting, sent first if the server will take them. */
  async function waiting(path: string): Promise<string | undefined> {
    await writes.resend(path);
    return writes.waiting(path)?.words;
  }

  /** A JSON file as the page is to have it; undefined when there is none. */
  async function readList(path: string): Promise<{ value: any } | undefined> {
    let text = await waiting(path);
    if (text === undefined) {
      await shelf.fresh();
      const held = await shelf.readText(path);
      if (held === null) return undefined;
      text = held;
    }
    let value: any;
    try { value = JSON.parse(text); } catch (err) { throw new StoreError('unreadable', `${path} does not parse`, { cause: err }); }
    shelf.remember(path, value, JSON.stringify(value));
    return { value };
  }

  /**
   * A list the server cannot be reached for is taken once this browser holds it. The window does
   * not expect these saves to fail, and the line at the top already says words are waiting.
   */
  async function sendList(path: string, text: string, base: string | null, known?: string[]): ReturnType<Writes['json']> {
    try {
      return await writes.json(path, text, base, known);
    } catch (err) {
      if (!(err instanceof SyncOffline) || !writes.holds(path)) throw err;
      console.debug('kept until the server answers', path, err);
      return { done: 'saved' };
    }
  }

  async function writeList(path: string, data: Json, base?: string): Promise<true> {
    const text = JSON.stringify(data); // as it is now: the window may change it during the write
    await sendList(path, text, base ?? bases.get(data as object) ?? seen.get(path) ?? null);
    shelf.remember(path, data, text);
    return true;
  }

  async function words(path: string): Promise<string | null> {
    const held = await waiting(path);
    if (held !== undefined) { writes.showed(path, held); return held; }
    await shelf.fresh();
    const text = await shelf.readText(path);
    if (text !== null) writes.saw(path, text);
    return text;
  }

  /** Opening a book reads its chapters one after another, so the first starts fetching the rest. */
  function prefetch(bookId: string): void {
    const key = `${bookId}@${files.version(`${bookId}/book.json`)}`;
    if (readAhead.has(key)) return;
    readAhead.add(key);
    const names = (chapterLists.get(bookId) ?? []).filter((c): c is string => typeof c === 'string' && !c.includes('/'));
    files.prefetch(names.map((c) => `${bookId}/chapters/${c}.html`)); // it reports its own failures
  }

  return {
    ...bookCalls(shelf),

    async readLibrary(): Promise<any> {
      if (!started) {
        // the first time, the server must answer: an index guessed at would hide every book
        await files.refresh();
        await writes.resend();
        started = true;
      }
      return (await readList('library.json'))?.value ?? firstRun();
    },
    writeLibrary: (data: Json) => writeList('library.json', data),
    libraryPath: async () => t('the library on the server'),

    async readBookMeta(bookId: string): Promise<BookMeta | null> {
      const id = libName(bookId);
      await writes.resend(`${id}/`);
      const got = await readList(`${id}/book.json`);
      if (!got) return null;
      got.value.id = id; // a copied folder answers to its own name
      chapterLists.set(id, Array.isArray(got.value.chapterOrder) ? got.value.chapterOrder : []);
      return got.value;
    },
    async writeBookMeta(bookId: string, meta: BookMeta, known?: string[], taken?: TakenMeta): Promise<string | { unseen: string[] }> {
      const path = `${libName(bookId)}/book.json`;
      const last = wrote.get(path);
      const base = taken ? (last?.key === taken.key ? last.text : taken.text) : seen.get(path) ?? null;
      const modified = new Date(clock()).toISOString();
      const text = JSON.stringify({ ...meta, modified });
      const sent = await sendList(path, text, base, Array.isArray(known) ? known : undefined);
      if (sent.done === 'unseen') return { unseen: sent.unseen };
      meta.modified = modified;
      if (taken) wrote.set(path, { key: taken.key, text });
      shelf.remember(path, meta, text);
      return modified;
    },
    async refreshBook(): Promise<true> {
      await files.refreshIfReachable();
      return true;
    },

    async chapterStamps(bookId: string): Promise<Record<string, string>> {
      const prefix = `${libName(bookId)}/chapters/`;
      await shelf.fresh();
      return Object.fromEntries(files.list(prefix).filter((p) => p.endsWith('.html')).map((p) => [p.slice(prefix.length, -5), files.version(p)!]));
    },
    async readChapter(bookId: string, chId: string): Promise<string> {
      const path = chapterPath(bookId, chId);
      let text = await words(path);
      if (text === null) {
        // another device may have made it since the last look
        await files.refreshIfReachable();
        text = await words(path);
      }
      if (text === null) throw new StoreError('not_found', `${path} is not on the server`);
      prefetch(bookId);
      return text;
    },
    writeChapter: async (bookId: string, chId: string, html: string, expected?: string) =>
      writes.chapter(libName(bookId), libName(chId), html, typeof expected === 'string' ? expected : undefined),
    deleteChapter: async (bookId: string, chId: string, known?: unknown[]) =>
      writes.discardChapter(libName(bookId), libName(chId), Array.isArray(known) ? known.filter((h): h is string => typeof h === 'string') : []),
    /** Synchronous: a closing page does not wait. */
    keepUnsaved: (bookId: string, chId: string, html: string) => writes.keep(libName(bookId), libName(chId), html),

    readAux: async (bookId: string, name: string) => words(auxPath(bookId, name)),
    writeAux: async (bookId: string, name: string, html: string, expected?: string) =>
      writes.aux(libName(bookId), libName(name), html, typeof expected === 'string' ? expected : undefined),

    async readJSON(bookId: string, name: string, fallback: Json): Promise<any> {
      const got = await readList(listPath(bookId, name));
      return got ? got.value : fallback;
    },
    writeJSON: async (bookId: string, name: string, data: Json) => writeList(listPath(bookId, name), data, options.pageBase?.(bookId, name)),
  };
}
