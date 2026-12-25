// Durable file writes that behave the same on Linux and Windows: write a temp file in
// the target folder, fsync it, rename it over the target, then fsync the folder where
// the platform lets us.
import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Log } from './log.ts';
import { TEMP_PREFIX } from './paths.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Windows refuses a file for a moment while a scanner or another program lets go of it, so `act` is run again. */
export async function whileLocked<T>(act: () => Promise<T>, attempts = 8): Promise<T> {
  for (let i = 1; ; i += 1) {
    try {
      return await act();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if ((code !== 'EPERM' && code !== 'EBUSY') || i >= attempts) throw e;
      await sleep(15 * i);
    }
  }
}

export interface RenameOptions {
  /** Runs ahead of every try but the first, since the program that held the file may have saved it; it throws to give up. */
  again?: () => Promise<void>;
  /** Default: the disk's. A test refuses it, as Windows does. */
  rename?: (from: string, to: string) => Promise<void>;
}

export async function renameRetrying(from: string, to: string, options: RenameOptions = {}): Promise<void> {
  let first = true;
  await whileLocked(async () => {
    if (!first) await options.again?.();
    first = false;
    await (options.rename ?? rename)(from, to);
  });
}

export type SyncDir = (dir: string) => Promise<void>;

/**
 * Folder fsync, best effort. Windows cannot open a folder for fsync and some filesystems refuse
 * it, which is silent. Anything else is logged as a warning: the change it follows has already
 * happened, so the failure must not abort the operation.
 */
export function makeSyncDir(log: Log): SyncDir {
  return async (dir) => {
    try {
      const handle = await open(dir, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EISDIR' || code === 'EINVAL' || code === 'EACCES' || code === 'ENOTSUP') return;
      log('warn', 'syncdir.failed', { dir, code });
    }
  };
}

/**
 * Writes a whole file so that after a crash it holds either the old bytes or the new ones.
 * `options` say what happens while another program has the file open.
 */
export type WriteDurable = (file: string, bytes: Buffer | string, options?: RenameOptions) => Promise<void>;

export async function writeFileDurable(file: string, bytes: Buffer | string, sync: SyncDir, options?: RenameOptions): Promise<void> {
  const dir = path.dirname(file);
  const temp = path.join(dir, `${TEMP_PREFIX}${randomUUID()}`);
  try {
    const handle = await open(temp, 'wx');
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameRetrying(temp, file, options);
  } catch (e) {
    await unlink(temp).catch(() => {});
    throw e;
  }
  await sync(dir);
}
