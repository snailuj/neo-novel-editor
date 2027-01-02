// The stores' LibraryWriter on the server: every change goes through the tree, which raises
// the seq, so the librarian code never writes a library file around it. A store that names
// the bytes it read gets their version as the precondition, so a device's write that lands
// between the store's read and its write is refused as StaleWrite rather than overwritten.
// A write with no base (the stores' own bookkeeping) takes the version the tree holds.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { StaleWrite, type LibraryWriter } from '../src/hoard/writer.ts';
import { ApiError } from './errors.ts';
import { beforePage, currentDevice, noteWrite } from './device.ts';
import type { Tree } from './tree.ts';

export { asDevice } from './device.ts';

/** `library` is the absolute library folder the stores name files under. */
export function treeWriter(library: string, tree: Tree): LibraryWriter {
  const rel = (file: string) => {
    const r = path.relative(library, file);
    if (r === '' || r.startsWith('..') || path.isAbsolute(r)) throw new Error(`${file} is not inside the library ${library}`);
    return r.split(path.sep).join('/');
  };
  const who = currentDevice;
  /** Whether the file still holds `base`. The tree refuses any other text but the one being written, which somebody else may have saved: that is not this edit's. */
  const stands = async (file: string, base: string | Uint8Array | null) => {
    const now = await readFile(file).catch((err: NodeJS.ErrnoException) => { if (err.code === 'ENOENT') return null; throw err; });
    return now === null || base === null ? now === base : now.equals(Buffer.from(base));
  };
  return {
    async write(file, bytes, base) {
      const p = rel(file);
      const expected = base === undefined ? tree.version(p) : base === null ? null : await tree.hash(Buffer.from(base));
      const put = (over: string | null) => tree.put(p, Buffer.from(bytes), { ...(over === null ? { ifNoneMatch: '*' } : { ifMatch: over }), device: who() });
      const undo = await beforePage(p, base, bytes);
      try {
        // the question can take seconds, and someone may have saved the file meanwhile
        if (undo && base !== undefined && !await stands(file, base)) throw new StaleWrite(file);
        const { version } = await put(expected).catch((err: unknown) => {
          // Deleted outside the server since the tree last looked: a write that names no base has nothing to write over.
          if (base === undefined && err instanceof ApiError && err.code === 'stale' && err.extra?.version === null) return put(null);
          throw err;
        });
        noteWrite(p, version);
      } catch (err) {
        await undo?.();
        if (err instanceof ApiError && err.code === 'stale') throw new StaleWrite(file);
        throw err;
      }
    },
    async remove(file, base) {
      const p = rel(file);
      const current = tree.version(p);
      if (current === null) return;
      try {
        await tree.remove(p, base === undefined ? current : await tree.hash(Buffer.from(base)), who());
      } catch (err) {
        if (err instanceof ApiError && err.code === 'stale') throw new StaleWrite(file);
        throw err;
      }
      noteWrite(p, null);
    },
    async move(from, to) {
      const p = rel(from);
      try {
        const { version } = await tree.move(p, rel(to), tree.version(p) ?? undefined, who());
        noteWrite(p, null);
        noteWrite(rel(to), version);
      } catch (err) {
        // precondition_required: the tree held no version to give, and met the file on the disk.
        if (err instanceof ApiError && ['stale', 'not_found', 'exists', 'precondition_required'].includes(err.code)) throw new StaleWrite(from);
        throw err;
      }
    },
  };
}
