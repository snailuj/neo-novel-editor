// The one way the page, marks and companion stores change a library file. In the plugin the
// writer is the disk (writeWhole, rename, rm); on the server it is the tree, which raises the
// seq for each change, so no store writes a library file around it. Paths are absolute and
// under the library, as the stores already compute them.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { writeWhole } from './files.ts';

/**
 * A write refused because the file no longer holds the bytes it was based on: someone wrote
 * it after the store read it. Nothing was written; the store reads again or refuses.
 */
export class StaleWrite extends Error {
  override name = 'StaleWrite';
  readonly file: string;
  constructor(file: string) {
    super(`${file} changed after it was read, so it was not written over`);
    this.file = file;
  }
}

export interface LibraryWriter {
  /**
   * Writes `file` whole, making its folders. With `base` (the bytes the store read, or null
   * for a file that was not there) the write lands only while the file still holds exactly
   * that, and throws StaleWrite otherwise. Without it the write lands over whatever is there.
   */
  write(file: string, bytes: string | Uint8Array, base?: string | Uint8Array | null): Promise<void>;
  /**
   * Removes `file`; a file that is not there is no error. With `base` (the bytes the store
   * read) it goes only while it still holds exactly that, and throws StaleWrite otherwise.
   */
  remove(file: string, base?: string | Uint8Array): Promise<void>;
  /**
   * Moves `from` to `to`, making the folders above `to`. Throws StaleWrite when `from` was changed
   * or went, or `to` was made, since the caller looked: look again.
   */
  move(from: string, to: string): Promise<void>;
}

/** The plugin's writer: straight to the disk, as the stores wrote before the server. */
export const diskWriter: LibraryWriter = {
  async write(file, bytes, base) {
    if (base !== undefined) {
      const now = existsSync(file) ? readFileSync(file) : null;
      if (now === null ? base !== null : base === null || !now.equals(Buffer.from(base))) throw new StaleWrite(file);
    }
    writeWhole(file, bytes);
  },
  async remove(file, base) {
    if (base !== undefined && existsSync(file) && !readFileSync(file).equals(Buffer.from(base))) throw new StaleWrite(file);
    rmSync(file, { force: true });
  },
  async move(from, to) {
    if (!existsSync(from)) throw new StaleWrite(from);
    mkdirSync(path.dirname(to), { recursive: true });
    renameSync(from, to);
  },
};
