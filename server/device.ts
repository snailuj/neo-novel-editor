// What an op carries through everything it does: the device it was asked from, which its tree
// writes and a librarian edit's commit are credited to, and, inside an edit, a record of the
// versions the edit itself wrote, so the edit's commit holds its own words and nobody else's.
import { AsyncLocalStorage } from 'node:async_hooks';

const device = new AsyncLocalStorage<string>();

/** Runs `job` with `name` (the X-Neo-Device header, or the server's own work) as its device. */
export function asDevice<T>(name: string | undefined, job: () => Promise<T>): Promise<T> {
  return device.run(name ?? 'server', job);
}

/** The device of the op running now, or `server`. */
export const currentDevice = (): string => device.getStore() ?? 'server';

const edit = new AsyncLocalStorage<Map<string, string | null>>();

/** Runs `job` recording, in `writes`, the version each tree write it makes leaves (null: removed). */
export function recordingWrites<T>(writes: Map<string, string | null>, job: () => Promise<T>): Promise<T> {
  return edit.run(writes, job);
}

/** Called by the tree writer after each change; outside an edit it does nothing. */
export function noteWrite(p: string, version: string | null): void {
  edit.getStore()?.set(p, version);
}
