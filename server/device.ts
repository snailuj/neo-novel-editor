// What an op carries through everything it does: the device it was asked from, which its tree
// writes and a librarian edit's commit are credited to, and, inside an edit, a record of the
// versions the edit itself wrote, so the edit's commit holds its own words and nobody else's.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

interface Op { device: string; key?: string; channel?: string; made: Map<string, number> }
const op = new AsyncLocalStorage<Op>();

/** Runs `job` with `name` (the X-Neo-Device header, or the server's own work) as its device. */
export function asDevice<T>(name: string | undefined, job: () => Promise<T>): Promise<T> {
  return asOp(name, undefined, job);
}

/** asDevice for an op on `channel`, sent with an Idempotency-Key or none: the ids it makes come from the key (opId). */
export function asOp<T>(name: string | undefined, key: string | undefined, job: () => Promise<T>, channel?: string): Promise<T> {
  return op.run({ device: name ?? 'server', key, channel, made: new Map() }, job);
}

/** The device of the op running now, or `server`. */
export const currentDevice = (): string => op.getStore()?.device ?? 'server';

/** The channel of the op running now, if it is one. */
export const currentChannel = (): string | undefined => op.getStore()?.channel;

/**
 * The next id with `prefix` for the op running now, made from its key and how many such ids
 * it has made, so a re-run of the op (after a crash lost its answer) makes the same ids.
 * Undefined when the op has no key.
 */
export function opId(prefix: string): string | undefined {
  const now = op.getStore();
  if (!now?.key) return undefined;
  const n = now.made.get(prefix) ?? 0;
  now.made.set(prefix, n + 1);
  return `${prefix}-k${createHash('sha256').update(`${now.key}\0${prefix}\0${n}`).digest('hex').slice(0, 24)}`;
}

/**
 * Asked of each page an edit is about to write; it throws where the text may not be written.
 * What it returns is run if the write then fails. `was` is undefined where the writer did not say.
 */
export type BeforePage = (p: string, was: string | null | undefined, text: string) => Promise<() => Promise<void>>;

const edit = new AsyncLocalStorage<{ writes: Map<string, string | null>; before?: BeforePage }>();

/** Runs `job` recording, in `writes`, the version each tree write it makes leaves (null: removed). `before` is asked of each page first. */
export function recordingWrites<T>(writes: Map<string, string | null>, job: () => Promise<T>, before?: BeforePage): Promise<T> {
  return edit.run({ writes, before }, job);
}

/** Called by the tree writer before it writes a page's text. Undefined when nobody asked for it, as outside an edit. */
export async function beforePage(p: string, was: string | Uint8Array | null | undefined, after: string | Uint8Array): Promise<(() => Promise<void>) | undefined> {
  const before = edit.getStore()?.before;
  if (!before || !p.endsWith('.html')) return undefined;
  const text = (bytes: string | Uint8Array) => (typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8'));
  return before(p, was === null || was === undefined ? was : text(was), text(after));
}

/** Called by the tree writer after each change; outside an edit it does nothing. */
export function noteWrite(p: string, version: string | null): void {
  edit.getStore()?.writes.set(p, version);
}
