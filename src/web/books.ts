// The calls about whole books, snapshots and covers.
import { checkDraft, draftMeta } from '../store/book-draft.ts';
import { StoreError, type BookDraft, type BookMeta } from '../store/types.ts';
import { libName } from '../store/names.ts';
import { DELETED_BOOKS } from '../store/own.ts';
import { blobId } from '../store/sync/blob.ts';
import { SyncOffline } from './files.ts';
import { askTwice, type Shelf } from './shared.ts';
import { encode, newBookId, toBase64 } from './text.ts';

/** How often a delete starts over because another device is changing the book. */
const DELETE_TRIES = 5;
/** Kept copies and temp files are not part of a book. */
const SPARE = /\.(tmp|bak\d*)$/;
const COVER = /^(cover|art)-\d+\.(png|jpe?g|webp)$/;
const MIME: Record<string, string> = { png: 'image/png', webp: 'image/webp' };

function snapshotDir(bookId: string, name: string): string {
  if (!/^[A-Za-z0-9-]+$/.test(libName(name))) throw new StoreError('bad_name', 'Invalid snapshot name');
  return `${libName(bookId)}/snapshots/${name}`;
}

async function bookList({ files, readText }: Shelf) {
  await files.refreshIfReachable();
  const paths = files.list('').filter((p) => /^book-[^/]*\/book\.json$/.test(p));
  await files.prefetch(paths);
  const out: { path: string; text: string }[] = [];
  for (const path of paths) {
    const text = await readText(path);
    if (text !== null) out.push({ path, text });
  }
  return out;
}

async function remove(shelf: Shelf, path: string, version: string): Promise<void> {
  const got = await shelf.files.remove(path, version);
  if (!got.ok) throw new Error(`${path}: the server would not delete it (${got.status} ${got.code})`);
}

/** Moves one file under Deleted Books, beside whatever is already there under its name. */
async function moveAside(shelf: Shelf, path: string, dest: string): Promise<void> {
  const { files } = shelf;
  for (let tries = 0, n = 1; tries < 100; tries++) {
    const version = files.version(path);
    if (version === null) return;
    const to = n === 1 ? dest : `${dest}.${n}`;
    const got = await askTwice(() => files.move(path, to, version));
    if (got.ok) return;
    if (got.status === 412 || got.code === 'not_found') await files.fetch(path);
    else if (got.code !== 'exists') throw new Error(`${path}: the server would not move it (${got.status} ${got.code})`);
    else if ((await files.fetch(to))?.version === version) { await remove(shelf, path, version); return; }
    else n += 1;
  }
  throw new Error(`${path}: no name is free for it under ${DELETED_BOOKS}`);
}

/** The folder a delete goes to: one with no book list is free, or is this delete cut short. */
function binFolder(shelf: Shelf, bookId: string): string {
  for (let n = 1; ; n++) {
    const folder = `${DELETED_BOOKS}/${bookId}${n === 1 ? '' : `-${n}`}`;
    if (shelf.files.version(`${folder}/book.json`) === null) return folder;
  }
}

/** Moves every file of a book but its list. */
async function moveRest(shelf: Shelf, bookId: string, folder: string, started = () => {}): Promise<void> {
  for (const path of shelf.files.list(`${bookId}/`).filter((p) => p !== `${bookId}/book.json`)) {
    started();
    await moveAside(shelf, path, folder + path.slice(bookId.length));
  }
}

/** What came in too late to be in the list. */
async function sweep(shelf: Shelf, bookId: string, folder: string): Promise<void> {
  await shelf.files.refresh();
  await moveRest(shelf, bookId, folder);
}

/**
 * The book list goes last, and only as it was when everything it names had been moved, so a delete
 * cut short is still on the shelf. `started`: from here on part of the book may have moved.
 */
async function moveList(shelf: Shelf, bookId: string, folder: string, started: () => void): Promise<void> {
  const { files } = shelf;
  const list = `${bookId}/book.json`;
  for (let tries = 1; ; tries++) {
    const at = files.version(list);
    await moveRest(shelf, bookId, folder, started);
    if (at === null) return;
    started();
    const got = await askTwice(() => files.move(list, `${folder}/book.json`, at));
    if (got.ok) return;
    if (got.status !== 412 && got.code !== 'not_found') throw new Error(`${list}: the server would not move it (${got.status} ${got.code})`);
    if (tries === DELETE_TRIES) throw new Error(`${list}: keeps changing on the server`);
    await files.refresh(); // another device has added to the book, or deleted it too
  }
}

async function moveBook(shelf: Shelf, bookId: string, started: () => void): Promise<void> {
  const { files, writes } = shelf;
  await writes.resend(`${bookId}/`); // words still waiting move with the book
  await files.refresh();
  const folder = binFolder(shelf, bookId);
  let moved = false;
  try {
    await writes.leaveBook(bookId, folder, async () => {
      await moveList(shelf, bookId, folder, started);
      moved = true;
      await sweep(shelf, bookId, folder);
    });
  } catch (err) {
    if (!moved) throw err;
    console.error('delete: a file that came in late is still to be moved', bookId, err); // by a resend
  }
}

/**
 * Undoes a copy that stopped part way. Its list goes first: a copy still on the shelf has all its
 * chapters, and without the list the folder is no book.
 */
async function clearCopy(shelf: Shelf, made: Map<string, string>): Promise<void> {
  for (const [path, version] of [...made].reverse()) {
    try {
      await askTwice(() => remove(shelf, path, version));
    } catch (err) {
      console.error('copy: what was made of it so far is left on the server', path, err);
      if (path.endsWith('/book.json')) return;
    }
  }
}

/** Fills a new book's folder, `fill` making its list last; a failure leaves nothing a shelf would show. */
async function makeWhole(shelf: Shelf, what: string, fill: (make: (path: string, bytes: Uint8Array) => Promise<void>) => Promise<BookMeta>): Promise<BookMeta> {
  const made = new Map<string, string>();
  try {
    return await fill(async (path, bytes) => {
      made.set(path, blobId(bytes)); // before it is sent: an answer that is lost may have been a yes
      await shelf.create(path, bytes);
    });
  } catch (err) {
    console.error('copy: failed', what, err);
    await clearCopy(shelf, made);
    throw err;
  }
}

async function saveDraft(shelf: Shelf, draft: BookDraft): Promise<BookMeta> {
  checkDraft(draft);
  const { chapters, stickies } = draft;
  const book = draftMeta(draft, newBookId(draft.meta.title), shelf.t('Anonymous'));
  const { id } = book;
  const text = JSON.stringify(book, null, 2);
  await makeWhole(shelf, id, async (make) => {
    for (const chId of book.chapterOrder) await make(`${id}/chapters/${chId}.html`, encode(chapters[chId]!));
    for (const [name, words] of [['notes.html', ''], ['outline.html', ''], ['darlings.json', '[]'], ['stickies.json', JSON.stringify(stickies, null, 2)]]) await make(`${id}/${name}`, encode(words!));
    await make(`${id}/book.json`, encode(text));
    return book;
  });
  shelf.remember(`${id}/book.json`, book, JSON.stringify(book));
  return book;
}

async function copyBook(shelf: Shelf, bookId: string, title?: string): Promise<BookMeta> {
  const { files, writes } = shelf;
  await writes.resend(`${bookId}/`);
  await files.refresh();
  const text = await shelf.readText(`${bookId}/book.json`);
  if (text === null) throw new StoreError('unreadable', 'That book could not be read');
  const meta = JSON.parse(text) as BookMeta;
  const id = newBookId(title);
  return makeWhole(shelf, bookId, async (make) => {
    for (const path of files.list(`${bookId}/`).filter((p) => p !== `${bookId}/book.json` && !SPARE.test(p))) {
      const got = await files.fetch(path);
      if (!got) continue;
      await make(id + path.slice(bookId.length), got.bytes);
    }
    const now = new Date().toISOString();
    const copy: BookMeta = { ...meta, id, title: title || (meta.title as string), created: now, modified: now };
    delete copy.uuid; // an ebook store sees a new book
    await make(`${id}/book.json`, encode(JSON.stringify(copy, null, 2)));
    return copy;
  });
}

function summaries(shelf: Shelf, lists: { path: string; text: string }[]) {
  const out: { id: string; title: string; author: string; modified: string; kind: string }[] = [];
  for (const { path, text } of lists) {
    try {
      const meta = JSON.parse(text);
      // the folder is the book, whatever id the list inside it gives
      if (meta?.id) out.push({ id: path.split('/')[0], title: meta.title || shelf.t('Untitled'), author: meta.author || '', modified: meta.modified || '', kind: meta.kind || '' });
    } catch (err) {
      console.error('a book list that cannot be read is left off the shelf', path, err);
    }
  }
  return out;
}

export function bookCalls(shelf: Shelf) {
  const { files, writes, t } = shelf;
  /** A new book the server gave no last answer about: asked for again, it is the same one. */
  let unanswered: { asked: string; book: BookMeta } | null = null;
  writes.sweeper((bookId, folder) => sweep(shelf, bookId, folder));

  function newBook(meta?: { title?: string; author?: string }): BookMeta {
    const now = new Date().toISOString();
    return {
      id: newBookId(meta?.title), title: meta?.title || t('Untitled'), subtitle: '', series: '', author: meta?.author || t('Anonymous'),
      wordGoal: 0, created: now, modified: now, chapterOrder: [], tabNames: { notes: 'Notes', outline: 'Outline' },
    };
  }

  return {
    listBooks: async () => summaries(shelf, await bookList(shelf)),

    async createBook(meta?: { title?: string; author?: string }): Promise<BookMeta> {
      const asked = JSON.stringify([meta?.title, meta?.author]);
      const book = unanswered?.asked === asked ? unanswered.book : newBook(meta);
      const { id } = book;
      unanswered = null;
      try {
        for (const [name, text] of [['notes.html', ''], ['outline.html', ''], ['darlings.json', '[]'], ['stickies.json', '[]']]) await shelf.create(`${id}/${name}`, text);
        // the list last: a half-made book is not on the shelf
        await shelf.create(`${id}/book.json`, JSON.stringify(book, null, 2));
      } catch (err) {
        if (err instanceof SyncOffline) unanswered = { asked, book };
        throw err;
      }
      shelf.remember(`${id}/book.json`, book, JSON.stringify(book));
      return book;
    },
    duplicateBook: async (bookId: string, title?: string) => copyBook(shelf, libName(bookId), title),
    makeBook: async (draft: BookDraft) => saveDraft(shelf, draft),

    async deleteBook(bookId: string, label?: string): Promise<boolean> {
      const id = libName(bookId);
      let started = false;
      try {
        await moveBook(shelf, id, () => { started = true; });
        return true;
      } catch (err) {
        console.error('delete: the book could not be moved', id, err);
        shelf.notify({ kind: started ? 'half-deleted' : 'undeleted', path: id, file: label || id });
        return false;
      }
    },

    async snapshotList(bookId: string): Promise<{ name: string; files: string[] }[]> {
      const prefix = `${libName(bookId)}/snapshots/`;
      await files.refresh();
      const found = new Map<string, string[]>();
      for (const path of files.list(prefix).sort()) {
        const [name, file] = path.slice(prefix.length).split('/');
        if (file && /^[A-Za-z0-9-]+$/.test(name) && /\.(html|json)$/.test(file)) found.set(name, [...(found.get(name) ?? []), file]);
      }
      return [...found].map(([name, held]) => ({ name, files: held }));
    },
    async snapshotRead(bookId: string, name: string, file: string): Promise<string> {
      const path = `${snapshotDir(bookId, name)}/${libName(file)}`;
      await shelf.fresh();
      const text = await shelf.readText(path);
      if (text === null) throw new StoreError('not_found', `${path} is not on the server`);
      return text;
    },
    async snapshotWrite(bookId: string, name: string, file: string, text: string): Promise<boolean> {
      const path = `${snapshotDir(bookId, name)}/${libName(file)}`;
      await shelf.fresh();
      if (files.version(path) !== null) return false; // written once
      // a book deleted elsewhere while it is open here gets no folder again
      if (files.version(`${libName(bookId)}/book.json`) === null) throw new StoreError('not_found', `${bookId} is not on the server`);
      const got = await files.write(path, new TextEncoder().encode(text), null);
      if (!got.ok && got.status !== 412) throw new Error(`${path}: the server would not keep it (${got.status} ${got.code})`);
      return got.ok;
    },
    async snapshotRemove(bookId: string, name: string): Promise<true> {
      const prefix = `${snapshotDir(bookId, name)}/`;
      await files.refresh();
      for (const path of files.list(prefix)) await remove(shelf, path, files.version(path)!);
      return true;
    },

    /** A cover is decoration: whatever stops it being read is no cover. */
    async readCover(bookId: string, name: string): Promise<{ base64: string; mime: string; ext: string } | null> {
      if (!COVER.test(name)) return null;
      try {
        const got = await files.read(`${libName(bookId)}/${name}`);
        const ext = name.slice(name.lastIndexOf('.') + 1);
        return got && { base64: toBase64(got.bytes), mime: MIME[ext] ?? 'image/jpeg', ext };
      } catch (err) {
        console.warn('cover: not read', bookId, name, err);
        return null;
      }
    },
  };
}
