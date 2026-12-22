// A device's own disk under a fault: it is full, or while a file is locked, no write can be swapped in over it,
// as when a scanner or a backup has it open. The store and the sync swap files in with
// `fs.renameSync`, always through the `fs` object, so one wrapper reaches them both. Or it refuses
// one write of one file, once, as it opens the spare it writes to or as it swaps that in.
import fs from 'node:fs';

export type LockCode = 'EPERM' | 'EBUSY';
export interface Lock {
  /** How many writes it has stopped. */
  stopped(): number;
  release(): void;
}

const locked = new Map<string, { code: LockCode; stopped: number }>();

/** Everything asked of the disks is taken back: they are well again. */
export function healDisks(): void {
  once = null;
  locked.clear();
  unreadable.clear();
}

/** Files that another program holds, so the app's window cannot read them. The sync and the oracle can. */
export const unreadable = new Set<string>();

/** Whether the error is one a step asked the disk for. */
export const isInjected = (err: unknown): boolean => err instanceof Error && err.message.includes('harness: injected');

export type OnceCode = LockCode | 'ENOSPC';
export type OnceAt = 'open' | 'rename';
let once: { file: string; at: OnceAt; code: OnceCode; stopped: number } | null = null;
function strikeOnce(at: OnceAt, file: string): void {
  if (!once || once.stopped || once.at !== at || once.file !== file) return;
  once.stopped += 1;
  throw Object.assign(new Error(`${once.code}: harness: injected, ${at} '${file}'`), { code: once.code });
}
/** The next write of `file` fails at `at`, and none after it. */
export function failOnce(file: string, at: OnceAt, code: OnceCode): Lock {
  const mine = { file, at, code, stopped: 0 };
  once = mine;
  return { stopped: () => mine.stopped, release: () => { if (once === mine) once = null; } };
}

const real = fs.renameSync;
fs.renameSync = (from, to) => {
  strikeOnce('rename', String(to));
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
  if (once && String(file) === `${once.file}.tmp`) strikeOnce('open', once.file);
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
