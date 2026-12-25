// The server's inbox as this phone last knew it: which pages there are, newest change first, and
// the words of the newest ones, kept so a list opens with no reception.
import { SyncOffline, type Remote } from '../store/sync/remote.ts';
import { PAGE, type Store } from './capture-store.ts';

/** `exact`: the bytes are UTF-8, so the text can be written back unchanged. `from`: the id the capture had on this phone before the server had it. */
export interface Kept { version: string; html: string; exact: boolean; from?: string }

export interface Inbox {
  page(path: string): Kept | null;
  /** The version the server was last known to have, or undefined when it had no such page. */
  version(path: string): string | undefined;
  /** At most 20 pages, the last changed first. */
  newest(): string[];
  /** Where a capture made on this phone went. */
  landedAs(id: string): string | null;
  /** This phone's own save is in: the words it sent, and the version the server gave it. */
  landed(path: string, page: Kept, version: string): void;
  /** The page as the server has it now; null when it has none. */
  fetch(path: string): Promise<Kept | null>;
  /** A page the server cannot give is passed over, and stays as it was last known. */
  refresh(step: () => void): Promise<void>;
}

const SHOWN = 20;
const AT_ONCE = 4;
/** A page longer than this, say a saved web page, is not kept for later. */
const LONGEST_KEPT = 100_000;
const CAPTURE = /^inbox\/[^/]+\.html$/;

/** Whether a request that failed did so on its own, with the server there for the others. Any other error is thrown on. */
export async function answersOthers(remote: Remote, failed: unknown): Promise<boolean> {
  if (!(failed instanceof SyncOffline)) throw failed;
  if (failed.whole) return false;
  try { await remote.state(); return true; } catch (err) {
    if (!(err instanceof SyncOffline)) throw err;
    return false;
  }
}

interface Index { epoch: string; seq: number; files: [string, string][] }

function decode(bytes: Uint8Array): { html: string; exact: boolean } {
  try { return { html: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), exact: true }; } catch {
    return { html: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), exact: false };
  }
}

export function createInbox({ remote, store, log }: { remote: Remote; store: Store; log(message: string): void }): Inbox {
  let { epoch, seq, files: listed } = store.get<Index>('index') ?? { epoch: '', seq: 0, files: [] };
  /** Path to version, in the order the pages last changed. */
  const files = new Map(listed);
  const pages = new Map<string, Kept>();
  /** How many of this phone's saves of a page have landed, to tell when an answer is older than one. */
  const saves = new Map<string, number>();

  /** Path to the version that could not be had, so each is logged once. */
  const passed = new Map<string, string | undefined>();

  const saveIndex = () => { store.spare('index', { epoch, seq, files: [...files] } satisfies Index); };

  function page(path: string): Kept | null {
    const known = pages.get(path) ?? store.get<Kept>(PAGE + path);
    if (known) pages.set(path, known);
    return known;
  }

  function keep(path: string, kept: Kept): void {
    pages.set(path, kept);
    if (kept.html.length > LONGEST_KEPT || !store.spare(PAGE + path, kept)) store.remove(PAGE + path);
  }

  function forget(path: string): void {
    pages.delete(path);
    store.remove(PAGE + path);
  }

  const newest = () => [...files.keys()].reverse().slice(0, SHOWN);

  async function fetchPage(path: string): Promise<Kept | null> {
    const before = saves.get(path);
    const got = await remote.get(path);
    if (saves.get(path) !== before) return page(path);
    if (got === null) {
      files.delete(path);
      forget(path);
      return null;
    }
    const from = page(path)?.from;
    const kept: Kept = { version: got.version, ...decode(got.bytes), ...(from === undefined ? {} : { from }) };
    keep(path, kept);
    if (files.has(path)) files.set(path, got.version);
    return kept;
  }

  async function fetchOrPass(path: string): Promise<void> {
    const version = files.get(path);
    try { await fetchPage(path); } catch (err) {
      if (!(await answersOthers(remote, err))) throw err;
      if (passed.has(path) && passed.get(path) === version) return;
      passed.set(path, version);
      log(`passed over ${path}: ${(err as Error).message}`);
    }
  }

  /** One page of the change feed; whether there is more to read. */
  async function readChanges(): Promise<boolean> {
    const since = seq;
    const got = await remote.changes(since, 5000);
    if (got.epoch !== epoch) {
      // a new index on the server: its numbers mean nothing beside the old ones
      ({ epoch } = got);
      files.clear();
      seq = 0;
      if (since !== 0) return true;
    }
    for (const { path, version } of got.changes) {
      if (!CAPTURE.test(path)) continue;
      files.delete(path);
      if (version === null) forget(path); else files.set(path, version);
    }
    seq = got.seq;
    return got.more && got.seq > since;
  }

  return {
    page, newest,
    version: (path) => files.get(path),
    landedAs: (id) => [...files.keys()].reverse().find((path) => page(path)?.from === id) ?? null,
    landed(path, kept, version) {
      saves.set(path, (saves.get(path) ?? 0) + 1);
      files.delete(path);
      files.set(path, version);
      keep(path, kept);
      saveIndex();
    },
    fetch: fetchPage,
    async refresh(step) {
      while (await readChanges());
      saveIndex();
      step();
      const wanted = newest().filter((path) => page(path)?.version !== files.get(path));
      const take = async () => {
        for (let path = wanted.shift(); path !== undefined; path = wanted.shift()) {
          await fetchOrPass(path);
          step();
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, take));
      saveIndex();
      const shown = new Set(newest());
      for (const name of store.names(PAGE)) if (!shown.has(name.slice(PAGE.length))) store.remove(name);
    },
  };
}
