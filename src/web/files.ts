// The server's files as the page knows them: an index of path to version from /v1/changes, and
// recent bodies by version. Unreachable throws SyncOffline; it is never an empty file.
import { blobId } from '../store/sync/blob.ts';
import { createRemote, SyncOffline, unlessSignedOut, type PutResult, type Refused, type RemoveResult } from '../store/sync/remote.ts';

export { SyncOffline };

/** The server will not take a write as it is, however often it is sent. */
export class Refusal extends Error {
  readonly status: number;
  readonly code: string;
  constructor(path: string, { status, code }: { status: number; code: string }) {
    super(`${path}: the server refused it (${status} ${code})`);
    this.name = 'Refusal';
    this.status = status;
    this.code = code;
  }
}

export interface FileData { bytes: Uint8Array; version: string }
export type MoveResult = { ok: true; version: string; seq: number } | Refused;

export interface FilesOptions {
  url: string;
  device: string;
  fetch?: typeof fetch;
  /** For a small request; a long body is given the time a slow line needs. */
  timeoutMs?: number;
  cacheBytes?: number;
  pageSize?: number;
  /** The server stopped or started answering. */
  onOnline?(online: boolean): void;
}

export interface ServerFiles {
  readonly online: boolean;
  /** A write was answered with a count that others have moved on: something changed since the last look. */
  readonly missed: boolean;
  /** Whether the server answers a small request now. */
  answers(): Promise<boolean>;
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
/** The server's files under one epoch. Its counts mean nothing beside those of another. */
interface Index { epoch: string; files: Map<string, Known>; cursor: number; top: number; restart: boolean }

const newIndex = (epoch = ''): Index => ({ epoch, files: new Map(), cursor: 0, top: 0, restart: false });

/** The slowest upload worth waiting for, in bytes a millisecond. */
const SLOWEST = 20;
/** A longer body than this may run out of time on a line that is slow and not gone. */
const SMALL = 16 * 1024;

const sizeOf = (init?: RequestInit) => (init?.body as Uint8Array | undefined)?.byteLength ?? 0;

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
      if (sizeOf(init) > SMALL) answers(); // it logs its own failure
      else setOnline(false);
      throw err;
    }
  };
  const remoteWith = (ms: number) => createRemote({ url: base, device, timeoutMs: ms, fetch: tracked });
  const remote = remoteWith(timeoutMs);
  const remoteFor = (bytes: Uint8Array) => (bytes.byteLength / SLOWEST > timeoutMs ? remoteWith(bytes.byteLength / SLOWEST) : remote);
  /** The request says for itself, through `tracked`, whether the server is there. */
  async function answers(): Promise<boolean> {
    try {
      await remoteWith(Math.min(timeoutMs, 10_000)).state();
      return true;
    } catch (err) {
      console.debug('the server does not answer', err);
      return false;
    }
  }
  const cache = createCache(cacheBytes);
  let index = newIndex();
  /** The server's new index while it is read from its start; the one before it stands until then. */
  let building: Index | null = null;
  let loaded = false;
  let missed = false;
  let refreshing: Promise<void> | null = null;
  const fetching = new Map<string, Promise<FileData | null>>();

  const hold = (into: Index, path: string, version: string | null, seq: number) => {
    const held = into.files.get(path);
    if (!held || seq >= held.seq) into.files.set(path, { version, seq });
  };
  /** The index a request is sent under, and the server's count by then. */
  const sentUnder = () => { const to = building ?? index; return { to, top: to.top }; };
  /** What a write was answered, unless the index has since seen the server later than that. */
  function settle(path: string, version: string | null, seq: number, { to, top }: ReturnType<typeof sentUnder>): void {
    for (const into of building ? [index, building] : [index]) {
      if (into === to && seq >= top) {
        if (seq > into.top + 1) missed = true;
        hold(into, path, version, seq);
        into.top = Math.max(into.top, seq);
      } else {
        // counted by another index than this one: it stands until this one is read again from its start
        into.files.set(path, { version, seq: 0 });
        into.restart = true;
      }
    }
  }
  /** What an answer with no seq says, unless the entry changed while it was on its way. */
  function noted(path: string, before: Known | undefined, version: string | null): void {
    if (index.files.get(path) === before) index.files.set(path, { version, seq: before?.seq ?? 0 });
  }

  /** One page of the server's changes into the index it belongs to; false when there are no more. */
  async function page(): Promise<boolean> {
    const into = building ?? index;
    if (into.restart) Object.assign(into, { cursor: 0, restart: false });
    const got = await remote.changes(into.cursor, pageSize);
    if (into.epoch && got.epoch !== into.epoch) {
      building = newIndex(got.epoch);
      return true;
    }
    into.epoch = got.epoch;
    // a page made before a write this page has had answered is older than the index
    for (const change of got.changes) hold(into, change.path, change.version, got.seq);
    into.top = Math.max(into.top, got.seq);
    into.cursor = got.seq;
    return got.more || into.restart;
  }
  async function readChanges(): Promise<void> {
    const had = missed;
    missed = false;
    try {
      while (await page());
      index = building ?? index;
      loaded = true;
    } catch (err) {
      missed ||= had;
      throw err;
    } finally {
      building = null;
    }
  }
  function refresh(): Promise<void> {
    refreshing ??= readChanges().finally(() => { refreshing = null; });
    return refreshing;
  }

  /** A file changed on the server's disk is not the version its index names until the server has looked. */
  async function getNamed(path: string): Promise<FileData | null> {
    try { return await remote.get(path); } catch (err) {
      if (!(err as Error).message.includes('not the bytes of the version')) throw err;
      await refresh();
      return remote.get(path);
    }
  }
  async function get(path: string): Promise<FileData | null> {
    const before = index.files.get(path);
    const got = await getNamed(path);
    noted(path, before, got?.version ?? null);
    if (got) cache.set(got.version, got.bytes);
    return got;
  }
  const version = (path: string) => index.files.get(nfc(path))?.version ?? null;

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
    const sent = sentUnder();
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
    await unlessSignedOut(res, 'POST /v1/moves');
    if (res.status >= 500 || res.status === 429) throw new SyncOffline(`POST /v1/moves: ${res.status}`);
    const body = await res.json().catch((err) => { throw new SyncOffline('POST /v1/moves: unreadable answer', { cause: err }); });
    if (!res.ok) return { ok: false, status: res.status, code: String(body.code ?? 'unknown') };
    settle(nfc(from), null, body.seq, sent);
    settle(nfc(to), body.version, body.seq, sent);
    return { ok: true, version: body.version, seq: body.seq };
  }

  return {
    get online() { return online; },
    get missed() { return missed; },
    answers,
    refresh,
    async refreshIfReachable() {
      try { await refresh(); } catch (err) {
        if (!loaded || !(err instanceof SyncOffline)) throw err;
        console.warn('server not reached; using what was last read', err);
      }
    },
    version,
    list: (prefix) => [...index.files].filter(([path, held]) => held.version !== null && path.startsWith(nfc(prefix))).map(([path]) => path),
    read,
    fetch: (path) => get(nfc(path)),
    prefetch,
    async write(path, bytes, at) {
      const name = nfc(path);
      const before = index.files.get(name);
      const sent = sentUnder();
      const got = await remoteFor(bytes).put(name, bytes, at);
      if (got.ok) {
        settle(name, got.version, got.seq, sent);
        // a merged save left other bytes there than the ones sent
        if (!got.merged && got.version === blobId(bytes)) cache.set(got.version, bytes);
      } else if (got.status === 412 && got.version !== undefined) noted(name, before, got.version);
      return got;
    },
    async remove(path, at) {
      const name = nfc(path);
      const sent = sentUnder();
      const got = await remote.remove(name, at);
      if (got.ok) settle(name, null, got.seq, sent);
      else if (got.status === 404 && got.code === 'not_found') {
        index.files.set(name, { version: null, seq: index.files.get(name)?.seq ?? 0 });
        return { ok: true, seq: index.cursor };
      }
      return got;
    },
    move,
  };
}
