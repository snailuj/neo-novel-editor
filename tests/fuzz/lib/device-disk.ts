// A device's own disk under a fault: it is full, or while a file is locked, no write can be swapped in over it,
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

export interface FullDisk { stopped(): number; release(): void }

let full: { file: string; left: number; stopped: number } | null = null;
const opened = new Map<number, string>();
const realOpen = fs.openSync;
fs.openSync = (file, ...rest) => {
  const fd = realOpen(file, ...rest);
  opened.set(fd, String(file));
  return fd;
};
const realWrite = fs.writeSync as (fd: number, data: string | NodeJS.ArrayBufferView, ...rest: unknown[]) => number;
/** On a disk with little room a write puts down what fits and says how much; the next finds no room at all. */
fs.writeSync = ((fd: number, data: string | NodeJS.ArrayBufferView, ...rest: unknown[]) => {
  if (!full || opened.get(fd) !== full.file) return realWrite(fd, data, ...rest);
  full.stopped += 1;
  const bytes = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (full.left === 0) throw Object.assign(new Error(`ENOSPC: harness: injected, write '${full.file}'`), { code: 'ENOSPC' });
  const fits = Math.min(full.left, bytes.length - 1);
  full.left = 0;
  return realWrite(fd, bytes.subarray(0, fits));
}) as typeof fs.writeSync;

/** The disk has room for `left` more bytes of `file`, until it is released. */
export function fillDisk(file: string, left: number): FullDisk {
  const mine = { file, left, stopped: 0 };
  full = mine;
  return { stopped: () => mine.stopped, release: () => { full = null; } };
}
