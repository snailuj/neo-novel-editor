// What the parts of the browser's store work with.
import { StoreError } from '../store/types.ts';
import { libName } from '../store/names.ts';
import type { ServerFiles } from './files.ts';
import { decode, encode } from './text.ts';
import type { Notice, Writes } from './writes.ts';

export interface Shelf {
  files: ServerFiles;
  writes: Writes;
  t(text: string): string;
  notify(notice: Notice): void;
  /** Looks at the server again, unless that was just done. */
  fresh(): Promise<void>;
  /** The words of a file; null only when the server says it has none. */
  readText(path: string): Promise<string | null>;
  /** The page was given this list, or gave it: what its next save is measured against. */
  remember(path: string, value: unknown, text: string): void;
  create(path: string, text: string | Uint8Array): Promise<void>;
}

export const chapterPath = (bookId: string, chId: string) => `${libName(bookId)}/chapters/${libName(chId)}.html`;
export const auxPath = (bookId: string, name: string) => `${libName(bookId)}/${libName(name)}.html`;
export const listPath = (bookId: string, name: string) => `${libName(bookId)}/${libName(name)}.json`;

export async function readText(files: ServerFiles, path: string): Promise<string | null> {
  const unreadable = (cause?: unknown) => new StoreError('unreadable', `${path} cannot be read: the server does not answer`, { cause });
  let got;
  try { got = await files.read(path); } catch (err) { throw unreadable(err); }
  // what is missing from an index that cannot be brought up to date may be there
  if (!got && !files.online) throw unreadable();
  return got && decode(got.bytes);
}

export async function createFile(files: ServerFiles, path: string, text: string | Uint8Array): Promise<void> {
  const got = await files.write(path, typeof text === 'string' ? encode(text) : text, null);
  if (!got.ok) throw new Error(`${path}: the server would not make it (${got.status} ${got.code})`);
}
