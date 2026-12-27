// The books made from a page, for the window half: NEO's own channels have no use for madeFrom,
// so book.json is read here. A page that has been renamed is known by its old names too, since
// a book keeps the name its page had: the window writes an open book's book.json whole, so a
// rename that changed one there would be undone.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { validateHoardBookMadeFromV1 } from '../../generated/validators.cjs';
import { checked } from '../checked.ts';
import type { ChannelHost } from '../host.ts';
import type { PageStore } from '../pages/store.ts';

export interface MadeBook {
  id: string;
  title: string;
}

interface Meta { title?: unknown; madeFrom?: unknown; created?: unknown }

const missing = (err: unknown) => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException)?.code ?? '');

export function startBooks(host: ChannelHost, pages: Pick<PageStore, 'namesBefore'>): void {
  const metaOf = async (file: string): Promise<Meta | null> => {
    try {
      const text = await readFile(file, 'utf8');
      // most books were made from no page, and need no parsing
      return text.includes('"madeFrom"') ? JSON.parse(text) as Meta | null : null;
    } catch (err) {
      // a folder with no book.json is one that is still being made, or still to come from another device
      if (!missing(err)) host.log('warn', `book.made-from: ${file} does not read, so it is passed over`, String(err));
      return null;
    }
  };

  host.handle('book.made-from', async (payload): Promise<MadeBook[]> => {
    const { id } = checked('book.made-from', validateHoardBookMadeFromV1, payload);
    const names = new Set([id, ...pages.namesBefore(id)]);
    const library = host.paths.library();
    const folders = (await readdir(library).catch((err: unknown) => { if (missing(err)) return []; throw err; })).filter((name) => name.startsWith('book-'));
    const books = await Promise.all(folders.map(async (folder) => ({ folder, meta: await metaOf(path.join(library, folder, 'book.json')) })));
    const made = books.flatMap(({ folder, meta }) => (typeof meta?.madeFrom === 'string' && names.has(meta.madeFrom)
      // the folder is the book, whatever the book.json in a copy of it says
      ? [{ id: folder, title: typeof meta.title === 'string' ? meta.title : folder, created: typeof meta.created === 'string' ? meta.created : '' }] : []));
    return made.toSorted((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : 0)).map(({ id: book, title }) => ({ id: book, title }));
  });
}
