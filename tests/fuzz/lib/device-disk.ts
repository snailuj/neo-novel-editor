// A device's own disk under a fault: while a file is locked, no write can be swapped in over it,
// as when a scanner or a backup has it open. The store and the sync swap files in with
// `fs.renameSync`, always through the `fs` object, so one wrapper reaches them both.
import fs from 'node:fs';

export type LockCode = 'EPERM' | 'EBUSY';
export interface Lock {
  /** How many writes it has stopped. */
  stopped(): number;
  release(): void;
}

const locked = new Map<string, { code: LockCode; stopped: number }>();

const real = fs.renameSync;
fs.renameSync = (from, to) => {
  const lock = locked.get(String(to));
  if (!lock) { real(from, to); return; }
  lock.stopped += 1;
  throw Object.assign(new Error(`${lock.code}: harness: injected, rename '${String(to)}'`), { code: lock.code });
};

export function lockFile(file: string, code: LockCode): Lock {
  const lock = { code, stopped: 0 };
  locked.set(file, lock);
  return { stopped: () => lock.stopped, release: () => { locked.delete(file); } };
}
