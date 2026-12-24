// The calls about whole books, snapshots and covers.
import { StoreError, type BookMeta } from '../store/types.ts';
import { libName } from '../store/names.ts';
import type { Shelf } from './shared.ts';
import { newBookId, toBase64 } from './text.ts';

const BIN = 'Deleted Books';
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
    const got = await files.move(path, to, version);
    if (got.ok) return;
    if (got.status === 412) await files.fetch(path);
    else if (got.code !== 'exists') throw new Error(`${path}: the server would not move it (${got.status} ${got.code})`);
    else if ((await files.fetch(to))?.version === version) { await remove(shelf, path, version); return; }
    else n += 1;
  }
  throw new Error(`${path}: no name is free for it under ${BIN}`);
}

/** The folder a delete goes to: one with no book list is free, or is this delete cut short. */
function binFolder(shelf: Shelf, bookId: string): string {
  for (let n = 1; ; n++) {
    const folder = `${BIN}/${bookId}${n === 1 ? '' : `-${n}`}`;
    if (shelf.files.version(`${folder}/book.json`) === null) return folder;
  }
}

async function moveBook(shelf: Shelf, bookId: string): Promise<void> {
  const { files, writes } = shelf;
  await writes.resend(`${bookId}/`); // words still waiting move with the book
  await files.refresh();
  const folder = binFolder(shelf, bookId);
  const list = `${bookId}/book.json`;
  const move = async (which: (path: string) => boolean) => {
    for (const path of files.list(`${bookId}/`).filter(which)) await moveAside(shelf, path, folder + path.slice(bookId.length));
  };
  await move((path) => path !== list);
  await files.refresh(); // another device may have added to the book meanwhile
  await move((path) => path !== list);
  await move(() => true); // the list last, so a delete cut short is still on the shelf
}

/** Undoes a copy that stopped part way. Without its book list the folder is no book anyway. */
async function clearCopy(shelf: Shelf, made: string[]): Promise<void> {
  for (const path of made) {
    try {
      await remove(shelf, path, shelf.files.version(path)!);
    } catch (err) {
      console.error('copy: a file of the unfinished copy is left on the server', path, err);
    }
  }
}

async function copyBook(shelf: Shelf, bookId: string, title?: string): Promise<BookMeta> {
  const { files, writes, create } = shelf;
  await writes.resend(`${bookId}/`);
  await files.refresh();
  const text = await shelf.readText(`${bookId}/book.json`);
  if (text === null) throw new StoreError('unreadable', 'That book could not be read');
  const meta = JSON.parse(text) as BookMeta;
  const id = newBookId(title);
  const made: string[] = [];
  try {
    for (const path of files.list(`${bookId}/`).filter((p) => p !== `${bookId}/book.json` && !SPARE.test(p))) {
      const got = await files.fetch(path);
      if (!got) continue;
      const to = id + path.slice(bookId.length);
      await create(to, got.bytes);
      made.push(to);
    }
    const now = new Date().toISOString();
    const copy: BookMeta = { ...meta, id, title: title || (meta.title as string), created: now, modified: now };
    delete copy.uuid; // an ebook store sees a new book
    await create(`${id}/book.json`, JSON.stringify(copy, null, 2));
    return copy;
  } catch (err) {
    console.error('copy: failed', bookId, err);
    await clearCopy(shelf, made);
    throw err;
  }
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
  const { files, t } = shelf;
  return {
    listBooks: async () => summaries(shelf, await bookList(shelf)),

    async createBook(meta?: { title?: string; author?: string }): Promise<BookMeta> {
      const id = newBookId(meta?.title);
      const now = new Date().toISOString();
      const book: BookMeta = {
        id, title: meta?.title || t('Untitled'), subtitle: '', series: '', author: meta?.author || t('Anonymous'),
        wordGoal: 0, created: now, modified: now, chapterOrder: [], tabNames: { notes: 'Notes', outline: 'Outline' },
      };
      for (const [name, text] of [['notes.html', ''], ['outline.html', ''], ['darlings.json', '[]'], ['stickies.json', '[]']]) await shelf.create(`${id}/${name}`, text);
      // the list last: a half-made book is not on the shelf
      await shelf.create(`${id}/book.json`, JSON.stringify(book, null, 2));
      shelf.remember(`${id}/book.json`, book, JSON.stringify(book));
      return book;
    },
    duplicateBook: async (bookId: string, title?: string) => copyBook(shelf, libName(bookId), title),

    async deleteBook(bookId: string, label?: string): Promise<boolean> {
      const id = libName(bookId);
      try {
        await moveBook(shelf, id);
        return true;
      } catch (err) {
        console.error('delete: the book could not be moved', id, err);
        shelf.notify({ kind: 'undeleted', path: id, file: label || id });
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
