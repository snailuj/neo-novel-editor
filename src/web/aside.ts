// Words with nowhere to go: their book or chapter was deleted while they were typed, or another
// device's words stand in their place. They are kept in Unsaved/ on the server, and a notice says so.
import type { Json } from '../store/types.ts';
import { DELETED_BOOKS, UNSAVED } from '../store/own.ts';
import { blobId } from '../store/sync/blob.ts';
import { Refusal, type FileData, type ServerFiles } from './files.ts';
import { decode, encode, hasWords, stamp } from './text.ts';
import type { Entry } from './unsent.ts';
import type { Notice } from './writes.ts';

/** `unlisted`: the book does not name the chapter, and nothing says that it ever did. */
export type Fate = 'book' | 'chapter' | 'unlisted';

export interface AsideOptions {
  files: ServerFiles;
  session: string;
  notify(notice: Notice): void;
}

const BIN = `${DELETED_BOOKS}/`;
/** Changed by every save of a book list, and no loss: as in src/store/sync/lists.ts. */
const VOLATILE = ['modified', 'lastPosition', 'wordCount', 'dailyCounts'];

export const bookOf = (path: string): string => path.split('/')[0]!;
export const listOf = (path: string) => `${bookOf(path)}/book.json`;
const fileOf = (path: string, id: string) => `${bookOf(path)}/chapters/${id}.html`;
const idOf = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.html$/, '');
const stemOf = (path: string) => path.replace(/\.(json|html)$/, '').replace('/chapters/', '/').replaceAll('/', '-');
const text = (entry: Entry) => (entry.kind === 'json' ? JSON.stringify(JSON.parse(entry.words), null, 2) : entry.words);

function idsIn(list: string): { listed: string[]; removed: string[] } {
  const { chapterOrder, removedChapters } = JSON.parse(list) ?? {};
  return { listed: Array.isArray(chapterOrder) ? chapterOrder : [], removed: Array.isArray(removedChapters) ? removedChapters : [] };
}

/** The chapter files that a book's list lets go of, against the one it was made from. */
export function letGo(path: string, words: string, base: string | null): string[] {
  const was = idsIn(base ?? '{}').removed;
  return idsIn(words).removed.filter((id) => !was.includes(id)).map((id) => fileOf(path, id));
}

/** Whether `ours` holds nothing that `theirs` lacks. */
function within(entry: Entry, theirs: string): boolean {
  if (entry.kind !== 'json') return entry.words === theirs;
  let held: Json;
  try { held = JSON.parse(theirs); } catch (err) { console.warn('a deleted list that cannot be read holds nothing', entry.path, err); return false; }
  const ours = JSON.parse(entry.words) as Json;
  if (Array.isArray(ours)) {
    const there = new Set(Array.isArray(held) ? held.map((item) => JSON.stringify(item)) : []);
    return ours.every((item) => there.has(JSON.stringify(item)));
  }
  const at = (held ?? {}) as Record<string, Json>;
  return Object.entries(ours ?? {}).every(([key, value]) => VOLATILE.includes(key) || JSON.stringify(value) === JSON.stringify(at[key]));
}
const empty = (entry: Entry) => (entry.kind === 'json' ? within(entry, '{}') : !hasWords(entry.words));

export function createAside({ files, session, notify }: AsideOptions) {
  const titles = new Map<string, string>();
  /** This page's own last copy of each file with nowhere to go, and the versions it has sent for it. */
  const copies = new Map<string, { file: string; at: string; sent: string[] }>();
  const told = new Set<string>();
  /** What each book's list held as the page was last given it or gave it. */
  const shown = new Map<string, ReturnType<typeof idsIn>>();
  /**
   * Chapters this page took off a list itself, or puts back on one that let go of them. A chapter put
   * back is written before the list that names it, so until the server has that list its own word on it is old.
   */
  const mine = new Set<string>();
  /** Those of them that are being put back. */
  const returning = new Set<string>();

  const settle = (path: string): void => { for (const set of [mine, returning]) set.delete(path); };

  /** Writes `words` to the first of these names that is free, or already holds them. */
  async function createNew(name: (n: number) => string, words: string): Promise<string> {
    for (let n = 1; n < 1000; n++) {
      const path = name(n);
      const got = await files.write(path, encode(words), null);
      if (got.ok) return path;
      if (got.status !== 412 && got.status !== 409) throw new Refusal(path, got);
      const there = await files.fetch(path);
      if (there && decode(there.bytes) === words) return path;
    }
    throw new Error(`no free name for ${name(1)}`);
  }

  const park = (path: string, at: number, words: string): Promise<string> => {
    const ext = path.endsWith('.json') ? '.json' : '.html';
    return createNew((n) => `${UNSAVED}/${stemOf(path)}-${stamp(at)}${n === 1 ? '' : `-${n}`}${ext}`, words);
  };

  /** Puts newer words over this page's last copy; false when that copy is no longer as it was left. */
  async function replace(copy: { file: string; at: string; sent: string[] }, words: string): Promise<boolean> {
    const bytes = encode(words);
    copy.sent.push(blobId(bytes)); // an answer may be lost: any of these there is this page's own
    for (let tries = 0; tries < 2; tries++) {
      const got = await files.write(copy.file, bytes, copy.at);
      if (got.ok) { copy.at = blobId(bytes); return true; }
      if (got.status !== 412) throw new Refusal(copy.file, got);
      if (!got.version || !copy.sent.includes(got.version)) return false;
      copy.at = got.version;
    }
    return false;
  }

  /**
   * A page that goes on typing into what is gone keeps one copy up to date, not one for each save. Words
   * made from others, as an old snapshot is, would take away what the writer was told is kept there.
   */
  async function keepCopy(entry: Entry): Promise<string> {
    const words = text(entry);
    const last = entry.by === session ? copies.get(entry.path) : undefined;
    const goesOn = entry.kind === 'json' || (entry.base !== null && last?.sent.includes(blobId(encode(entry.base))));
    if (last && goesOn && await replace(last, words)) return last.file;
    const file = await park(entry.path, entry.at, words);
    const at = blobId(encode(words));
    if (entry.by === session) copies.set(entry.path, { file, at, sent: [at] });
    return file;
  }

  /** What Deleted Books holds of this file, from every deleted book of the name. */
  async function deleted(path: string): Promise<string[]> {
    await files.refresh();
    const [book, rest] = [bookOf(path), path.slice(bookOf(path).length)];
    const found = files.list(BIN + book).filter((p) => p.endsWith(rest) && /^(-\d+)?$/.test(p.slice((BIN + book).length, -rest.length)));
    return (await Promise.all(found.map((p) => files.read(p)))).filter((got): got is FileData => got !== null).map((got) => decode(got.bytes));
  }

  async function titleOf(path: string): Promise<string> {
    const known = titles.get(bookOf(path));
    if (known !== undefined) return known;
    const live = await files.fetch(listOf(path));
    for (const list of [...(live ? [decode(live.bytes)] : []), ...await deleted(listOf(path))]) {
      try {
        const { title } = JSON.parse(list);
        if (typeof title === 'string' && title) return title;
      } catch (err) { console.warn('a book list that cannot be read gives no title', path, err); }
    }
    return bookOf(path);
  }

  async function tell(entry: Entry, fate: Fate, file: string): Promise<void> {
    if (fate === 'unlisted') { notify({ kind: 'parked', path: entry.path, file }); return; }
    // one notice for a book, whatever of it is kept
    const where = fate === 'book' ? `${UNSAVED}/${bookOf(entry.path)}-` : file;
    if (told.has(where)) return;
    told.add(where);
    notify({ kind: fate === 'book' ? 'book-gone' : 'chapter-gone', path: entry.path, file: where, name: await titleOf(entry.path) });
  }

  async function bookGone(path: string, there: boolean): Promise<boolean> {
    if (path === 'library.json') return false;
    // a file that is there is only asked about when the list beside it is not known to be
    if (there && files.version(listOf(path)) !== null) return false;
    return await files.fetch(listOf(path)) === null;
  }

  /** What the book's list says of a chapter: words in a file nobody lists are not seen. */
  function listing(path: string, got: FileData | null): 'listed' | 'removed' | null {
    try {
      const { listed, removed } = idsIn(got ? decode(got.bytes) : '{}');
      if (listed.includes(idOf(path))) return 'listed';
      return removed.includes(idOf(path)) ? 'removed' : null;
    } catch (err) {
      console.error('a book.json that cannot be read lists nothing', path, err);
      return null;
    }
  }

  return {
    createNew,
    park,
    bookGone,
    /**
     * What became of the place a chapter or page of notes was written for; null while it has one.
     * `live`: the page is saving it now, so a chapter the server never held is only new.
     */
    async fate(entry: Entry, there: boolean, live: boolean): Promise<Fate | null> {
      if (await bookGone(entry.path, there)) return 'book';
      if (entry.kind !== 'chapter') return null;
      if (entry.by === session && mine.has(entry.path)) return null;
      const vanished = !there && hasWords(entry.base ?? '');
      // the list as last read costs a save nothing
      if (live && !vanished) return listing(entry.path, await files.read(listOf(entry.path))) === 'removed' ? 'chapter' : null;
      const said = listing(entry.path, await files.fetch(listOf(entry.path)));
      if (said === 'listed') return null;
      return vanished || said === 'removed' ? 'chapter' : 'unlisted';
    },
    /**
     * Keeps what would be lost with the place, once, and tells the writer where. Text is kept though
     * it holds nothing new: the save is answered with a yes, and its place is gone with what it held.
     */
    async setAside(entry: Entry, fate: Fate): Promise<void> {
      if (empty(entry)) return;
      if (fate === 'book' && entry.kind === 'json' && entry.base !== null && within(entry, entry.base)) return;
      if (fate === 'book' && (await deleted(entry.path)).some((theirs) => within(entry, theirs))) return;
      await tell(entry, fate, await keepCopy(entry));
    },
    listing,
    /** The page was given or gave a book's list; `held`: the server has it so. */
    showedList(path: string, words: string, held: boolean): void {
      const ids = idsIn(words);
      shown.set(bookOf(path), ids);
      if (held) for (const id of ids.listed) settle(fileOf(path, id));
    },
    /**
     * The page saves this chapter: whether it puts back one that its list, as it was last given or gave
     * it, had let go of. `own`: the page itself has let go of the chapter, or never had it.
     */
    putsBack(path: string, own: boolean): boolean {
      const { listed, removed } = shown.get(bookOf(path)) ?? { listed: [], removed: [] };
      const back = !listed.includes(idOf(path)) && removed.includes(idOf(path)) && (own || mine.has(path));
      if (back) for (const set of [mine, returning]) set.add(path);
      return back;
    },
    returning: (path: string): boolean => returning.has(path),
    /** The page deletes this chapter, put back before or not. */
    leaves: (path: string): void => { returning.delete(path); },
    /** The server has this list: the chapters it names that this page was putting back. */
    landed(path: string, words: string): string[] {
      const back = idsIn(words).listed.map((id) => fileOf(path, id)).filter((chapter) => mine.has(chapter));
      back.forEach(settle);
      return back;
    },
    /** The page saves its book list as `words`, made from `base`: the chapter files it takes out, those it names, and those of them it puts back. */
    relisted(path: string, words: string, base: string | null): { out: string[]; named: string[]; back: string[] } {
      const [now, was] = [idsIn(words), idsIn(base ?? '{}')];
      const files = (ids: string[]) => ids.map((id) => fileOf(path, id));
      const out = letGo(path, words, base);
      const back = files(now.listed.filter((id) => was.removed.includes(id) && !was.listed.includes(id)));
      for (const chapter of out) { mine.add(chapter); returning.delete(chapter); }
      for (const chapter of back) for (const set of [mine, returning]) set.add(chapter);
      return { out, named: files(now.listed), back };
    },
    /** The page was given or gave this title. */
    titled: (bookId: string, title: string): void => { titles.set(bookId, title); },
    title: (path: string): string => titles.get(bookOf(path)) ?? bookOf(path),
  };
}

export type Aside = ReturnType<typeof createAside>;
