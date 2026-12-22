// The stores' LibraryWriter on the server: every change goes through the tree, which raises
// the seq, so the librarian code never writes a library file around it. The writer sends the
// version the tree holds as its precondition; the stores have just read the file, and a
// client write that lands in between is refused as stale rather than lost.
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import type { LibraryWriter } from '../src/hoard/writer.ts';
import { currentDevice } from './device.ts';
import type { Tree } from './tree.ts';

export { asDevice } from './device.ts';

const recorder = new AsyncLocalStorage<Set<string>>();

/**
 * Runs `job`, adding to `paths` every library path a tree writer writes, removes or moves
 * inside it (library-relative). Writes from other requests, which run outside `job`, are
 * not recorded, so a commit of `paths` holds the job's own changes only.
 */
export function recordingWrites<T>(paths: Set<string>, job: () => Promise<T>): Promise<T> {
  return recorder.run(paths, job);
}

/** `library` is the absolute library folder the stores name files under. */
export function treeWriter(library: string, tree: Tree): LibraryWriter {
  const rel = (file: string) => {
    const r = path.relative(library, file);
    if (r === '' || r.startsWith('..') || path.isAbsolute(r)) throw new Error(`${file} is not inside the library ${library}`);
    return r.split(path.sep).join('/');
  };
  const who = currentDevice;
  return {
    async write(file, bytes) {
      const p = rel(file);
      recorder.getStore()?.add(p);
      const current = tree.version(p);
      await tree.put(p, Buffer.from(bytes), current === null ? { ifNoneMatch: '*', device: who() } : { ifMatch: current, device: who() });
    },
    async remove(file) {
      const p = rel(file);
      recorder.getStore()?.add(p);
      const current = tree.version(p);
      if (current === null) return;
      await tree.remove(p, current, who());
    },
    async move(from, to) {
      const p = rel(from);
      recorder.getStore()?.add(p).add(rel(to));
      await tree.move(p, rel(to), tree.version(p) ?? undefined, who());
    },
  };
}
