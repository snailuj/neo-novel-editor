// One scribe per store: `work/lock` holds the process id of the one that has it.
import { mkdir, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Log } from '../../server/log.ts';
import { discard } from './store.ts';

export class Locked extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Locked';
  }
}

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

async function create(file: string): Promise<boolean> {
  try {
    const handle = await open(file, 'wx');
    try {
      await handle.writeFile(String(process.pid));
    } finally {
      await handle.close();
    }
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
}

const textOf = (file: string) => readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
  if (e.code === 'ENOENT') return null;
  throw e;
});

/** The process named in the lock; one just made may not have its number yet, so an empty one is read again. */
async function holder(file: string): Promise<number | null> {
  let text = await textOf(file);
  if (text === '') {
    await new Promise((resolve) => setTimeout(resolve, 200));
    text = await textOf(file);
  }
  return text === null ? null : Number(text.trim()) || 0;
}

/** Returns the release. A lock left by a process that is gone is taken over. */
export async function takeLock(store: string, log: Log): Promise<() => Promise<void>> {
  const file = path.join(store, 'work', 'lock');
  await mkdir(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await create(file)) {
      return async () => {
        if (await holder(file) === process.pid) await discard(file);
      };
    }
    const pid = await holder(file);
    if (pid === null) continue;
    if (pid > 0 && running(pid)) throw new Locked(`another scribe, process ${pid}, is using this store; if none is, delete ${file}`);
    log('warn', 'lock.taken-over', { pid });
    await discard(file);
  }
  throw new Locked(`could not take ${file}`);
}
