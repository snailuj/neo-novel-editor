// One scribe per store. The operating system holds the lock, as a socket this process
// listens on, so it is let go the moment the process ends, however it ends. Nothing is
// written to the store.
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import type { Log } from '../../server/log.ts';
import { logText } from './failure.ts';

export class Locked extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Locked';
  }
}

/** A named pipe on Windows and an abstract socket on Linux: both vanish with their process, which a socket file would not. */
async function addressOf(store: string, log: Log): Promise<string> {
  let real = path.resolve(store);
  try {
    real = await realpath(store);
  } catch (e) {
    log('warn', 'store.no-real-path', { error: logText(e) });
  }
  const windows = process.platform === 'win32';
  if (!windows && process.platform !== 'linux') throw new Error(`scribe runs on Windows and Linux, not on ${process.platform}`);
  const name = `scribe-${createHash('sha256').update(windows ? real.toLowerCase() : real).digest('hex')}`;
  return windows ? `\\\\.\\pipe\\${name}` : `\0${name}`;
}

/** Returns the release. */
export async function takeLock(store: string, log: Log): Promise<() => Promise<void>> {
  const address = await addressOf(store, log);
  const server = net.createServer((caller) => { caller.destroy(); });
  await new Promise<void>((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => {
      reject(e.code === 'EADDRINUSE' ? new Locked('another scribe is using this store') : e);
    });
    server.listen(address, resolve);
  });
  // held already, so a fault with one caller changes nothing
  server.on('error', (e) => { log('warn', 'lock.fault', { error: logText(e) }); });
  return () => new Promise((resolve, reject) => { server.close((e) => { if (e) reject(e); else resolve(); }); });
}
