// The one way the page, marks and companion stores change a library file. In the plugin the
// writer is the disk (writeWhole, rename, rm); on the server it is the tree, which raises the
// seq for each change, so no store writes a library file around it. Paths are absolute and
// under the library, as the stores already compute them.
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { writeWhole } from './files.ts';

export interface LibraryWriter {
  /** Writes `file` whole, making its folders. */
  write(file: string, bytes: string | Uint8Array): Promise<void>;
  /** Removes `file`; a file that is not there is no error. */
  remove(file: string): Promise<void>;
  /** Moves `from` to `to`, making the folders above `to`. */
  move(from: string, to: string): Promise<void>;
}

/** The plugin's writer: straight to the disk, as the stores wrote before the server. */
export const diskWriter: LibraryWriter = {
  async write(file, bytes) {
    writeWhole(file, bytes);
  },
  async remove(file) {
    rmSync(file, { force: true });
  },
  async move(from, to) {
    if (!existsSync(from)) throw Object.assign(new Error(`${from} is not there to move`), { code: 'ENOENT' });
    mkdirSync(path.dirname(to), { recursive: true });
    renameSync(from, to);
  },
};
