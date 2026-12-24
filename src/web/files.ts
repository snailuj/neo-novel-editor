// The server's files as the page knows them: an index of path to version from /v1/changes, and
// recent bodies by version. Unreachable throws SyncOffline; it is never an empty file.
import { blobId } from '../store/sync/blob.ts';
import { createRemote, SyncOffline, type PutResult, type Refused, type RemoveResult } from '../store/sync/remote.ts';

export { SyncOffline };

export interface FileData { bytes: Uint8Array; version: string }
export type MoveResult = { ok: true; version: string; seq: number } | Refused;

export interface FilesOptions {
  url: string;
  device: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  cacheBytes?: number;
  pageSize?: number;
  /** The server stopped or started answering. */
  onOnline?(online: boolean): void;
}

export interface ServerFiles {
  readonly online: boolean;
  /** Brings the index up to date; callers at the same moment share one. */
  refresh(): Promise<void>;
  /** As refresh, but an index already held stands when the server cannot be reached. */
  refreshIfReachable(): Promise<void>;
  version(path: string): string | null;
  list(prefix: string): string[];
  /** The file at the version the index names; null when the index names none. */
  read(path: string): Promise<FileData | null>;
  /** The file as the server has it now. */
  fetch(path: string): Promise<FileData | null>;
  /** Fetches into the cache what a later read will ask for. */
  prefetch(paths: string[], width?: number): Promise<void>;
  /** `base` null creates. */
  write(path: string, bytes: Uint8Array, base: string | null): Promise<PutResult>;
  remove(path: string, base: string): Promise<RemoveResult>;
  move(from: string, to: string, base: string): Promise<MoveResult>;
}

/** `seq`: the server state this entry is known to be no older than. */
interface Known { version: string | null; seq: number }

const nfc = (path: string) => path.normalize('NFC');

/** Bodies by version, oldest used first out. A version names its bytes, so none goes stale. */
function createCache(limit: number) {
  const bodies = new Map<string, Uint8Array>();
  let total = 0;
  const drop = (version: string) => {
    total -= bodies.get(version)?.byteLength ?? 0;
    bodies.delete(version);
  };
  return {
    get(version: string): Uint8Array | undefined {
      const bytes = bodies.get(version);
      if (bytes) { bodies.delete(version); bodies.set(version, bytes); }
      return bytes;
    },
    set(version: string, bytes: Uint8Array): void {
      drop(version);
      if (bytes.byteLength > limit) return;
      bodies.set(version, bytes);
      total += bytes.byteLength;
      for (const oldest of bodies.keys()) {
        if (total <= limit) break;
        drop(oldest);
      }
    },
  };
}

export function createServerFiles(options: FilesOptions): ServerFiles {
  const { device, cacheBytes = 32 * 1024 * 1024, pageSize = 1000, timeoutMs = 30_000 } = options;
  const base = options.url.replace(/\/+$/, '');
  const send: typeof fetch = options.fetch ?? ((input, init) => fetch(input, init));
  let online = true;
  const setOnline = (now: boolean) => {
    if (now === online) return;
    online = now;
    options.onOnline?.(now);
  };
  const tracked: typeof fetch = async (input, init) => {
    try {
      const res = await send(input, init);
      setOnline(res.status < 500 && res.status !== 429);
      return res;
    } catch (err) {
      setOnline(false);
      throw err;
    }
  };
  const remote = createRemote({ url: base, device, timeoutMs, fetch: tracked });
  const cache = createCache(cacheBytes);
  const index = new Map<string, Known>();
  let epoch = '';
  let cursor = 0;
  let loaded = false;
  let refreshing: Promise<void> | null = null;
  const fetching = new Map<string, Promise<FileData | null>>();

  /** What a write was answered, unless the index has since seen the server later than that. */
  function settle(path: string, version: string | null, seq: number): void {
    const held = index.get(path);
    if (!held || seq > held.seq) index.set(path, { version, seq });
  }
  /** What an answer with no seq says, unless the entry changed while it was on its way. */
  function noted(path: string, before: Known | undefined, version: string | null): void {
    if (index.get(path) === before) index.set(path, { version, seq: before?.seq ?? 0 });
  }

  async function page(): Promise<boolean> {
    const got = await remote.changes(cursor, pageSize);
    if (epoch && got.epoch !== epoch) {
      // the server's index was rebuilt: what was seen of the old one means nothing
      index.clear();
      cursor = 0;
      epoch = got.epoch;
      return true;
    }
    epoch = got.epoch;
    for (const change of got.changes) {
      const held = index.get(change.path);
      // a page made before a write this page has had answered is older than the index
      if (!held || got.seq >= held.seq) index.set(change.path, { version: change.version, seq: got.seq });
    }
    cursor = got.seq;
    return got.more;
  }
  async function readChanges(): Promise<void> {
    while (await page());
    loaded = true;
  }
  function refresh(): Promise<void> {
    refreshing ??= readChanges().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function get(path: string): Promise<FileData | null> {
    const before = index.get(path);
    const got = await remote.get(path);
    noted(path, before, got?.version ?? null);
    if (got) cache.set(got.version, got.bytes);
    return got;
  }
  const version = (path: string) => index.get(nfc(path))?.version ?? null;

  async function read(path: string): Promise<FileData | null> {
    if (!loaded) await refresh();
    const at = version(path);
    if (at === null) return null;
    const held = cache.get(at);
    if (held) return { bytes: held, version: at };
    const name = nfc(path);
    let pending = fetching.get(name);
    if (!pending) {
      pending = get(name).finally(() => fetching.delete(name));
      fetching.set(name, pending);
    }
    return pending;
  }

  async function prefetch(paths: string[], width = 6): Promise<void> {
    const left = [...paths];
    const worker = async () => {
      for (let path = left.shift(); path !== undefined; path = left.shift()) {
        try { await read(path); } catch (err) { console.debug('prefetch: left for the read itself', path, err); }
      }
    };
    await Promise.all(Array.from({ length: width }, worker));
  }

  async function move(from: string, to: string, at: string): Promise<MoveResult> {
    let res: Response;
    try {
      res = await tracked(base + '/v1/moves', {
        method: 'POST',
        headers: { 'X-Neo-Device': device, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: nfc(from), to: nfc(to), ifMatch: at }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new SyncOffline(`POST /v1/moves: ${(err as Error).message}`, { cause: err });
    }
    if (res.status >= 500 || res.status === 429) throw new SyncOffline(`POST /v1/moves: ${res.status}`);
    const body = await res.json().catch((err) => { throw new SyncOffline('POST /v1/moves: unreadable answer', { cause: err }); });
    if (!res.ok) return { ok: false, status: res.status, code: String(body.code ?? 'unknown') };
    settle(nfc(from), null, body.seq);
    settle(nfc(to), body.version, body.seq);
    return { ok: true, version: body.version, seq: body.seq };
  }

  return {
    get online() { return online; },
    refresh,
    async refreshIfReachable() {
      try { await refresh(); } catch (err) {
        if (!loaded || !(err instanceof SyncOffline)) throw err;
        console.warn('server not reached; using what was last read', err);
      }
    },
    version,
    list: (prefix) => [...index].filter(([path, held]) => held.version !== null && path.startsWith(nfc(prefix))).map(([path]) => path),
    read,
    fetch: (path) => get(nfc(path)),
    prefetch,
    async write(path, bytes, at) {
      const name = nfc(path);
      const before = index.get(name);
      const got = await remote.put(name, bytes, at);
      if (got.ok) {
        settle(name, got.version, got.seq);
        // a merged save left other bytes there than the ones sent
        if (!got.merged && got.version === blobId(bytes)) cache.set(got.version, bytes);
      } else if (got.status === 412 && got.version !== undefined) noted(name, before, got.version);
      return got;
    },
    async remove(path, at) {
      const name = nfc(path);
      const got = await remote.remove(name, at);
      if (got.ok) settle(name, null, got.seq);
      else if (got.status === 404 && got.code === 'not_found') {
        index.set(name, { version: null, seq: index.get(name)?.seq ?? 0 });
        return { ok: true, seq: cursor };
      }
      return got;
    },
    move,
  };
}
