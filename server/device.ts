// The device an op was asked from, carried through everything the op does: the tree writes it
// makes are credited to it, and so is a librarian edit's commit.
import { AsyncLocalStorage } from 'node:async_hooks';

const device = new AsyncLocalStorage<string>();

/** Runs `job` with `name` (the X-Neo-Device header, or the server's own work) as its device. */
export function asDevice<T>(name: string | undefined, job: () => Promise<T>): Promise<T> {
  return device.run(name ?? 'server', job);
}

/** The device of the op running now, or `server`. */
export const currentDevice = (): string => device.getStore() ?? 'server';
