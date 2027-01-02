// Shared by the browser store's tests: the real server on a temp hoard, a network that can be
// cut or lose answers after the server has acted, and a browser's storage held in memory.
import { listFolders } from '../../../server/folders.ts';
import { createServerFiles } from '../../../src/web/files.ts';
import { createUnsent } from '../../../src/web/unsent.ts';
import { createWrites, type Notice, type PageState } from '../../../src/web/writes.ts';
import { spawn } from 'node:child_process';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { addedTo, clientFor, LIBRARIAN_ARGS, signInAt, startServer, tempHoard, type Client } from '../server/support.ts';

interface Cleanup { after(fn: () => void): void }

export interface TestServer {
  url: string;
  client: Client;
  /** A file as the server holds it; null when it has none. */
  text(p: string): Promise<string | null>;
  json(p: string): Promise<any>;
  /** Another device writes over whatever is there. */
  put(p: string, body: string): Promise<void>;
  /** Another device deletes a file. */
  remove(p: string): Promise<void>;
  /** Every live path, sorted. */
  paths(): Promise<string[]>;
}

/** `apart` runs the server in a process of its own, so a test of many requests has a second core. */
export async function testServer(t: Cleanup, { apart = false, bodyLimit = undefined as number | undefined, folders = undefined as string[] | undefined } = {}): Promise<TestServer> {
  // `folders`: a vault, as --folders serves one, the library being the clone's top
  const listed = folders && { folders: listFolders(folders) };
  const client = apart ? await otherProcess(t) : (await startServer(t, tempHoard(t, listed ? '' : undefined), { bodyLimit, ...listed })).client;
  const version = async (p: string) => {
    const got = await client.get(p);
    return got.status === 200 ? String(got.headers.etag).replace(/"/g, '') : null;
  };
  const text = async (p: string) => { const got = await client.get(p); return got.status === 200 ? got.body.toString('utf8') : null; };
  return {
    url: client.url,
    client,
    text,
    async json(p) { const found = await text(p); return found === null ? null : JSON.parse(found); },
    async put(p, body) {
      const at = await version(p);
      const got = await client.put(p, body, at === null ? { 'If-None-Match': '*' } : { 'If-Match': `"${at}"` });
      if (got.status !== 200) throw new Error(`test put ${p}: ${got.status}`);
    },
    async remove(p) {
      const at = await version(p);
      if (at !== null) await client.del(p, at);
    },
    async paths() {
      const got = await client.changes(0, 5000);
      return got.json.changes.filter((c: { version: string | null }) => c.version !== null).map((c: { path: string }) => c.path).sort();
    },
  };
}

const MAIN = fileURLToPath(new URL('../../../server/main.ts', import.meta.url));

/** Not support.ts's `launch`, which keeps and rereads every line the server ever logs. */
async function otherProcess(t: Cleanup): Promise<Client> {
  const { repo, state, library } = tempHoard(t);
  const listening = await addedTo(['--state', state]);
  const child = spawn(process.execPath, [MAIN, '--port', '0', '--repo', repo, '--state', state, '--library', library, ...LIBRARIAN_ARGS], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { child.kill('SIGKILL'); });
  const port = await new Promise<number>((resolve, reject) => {
    let said = '';
    const read = (chunk: Buffer) => {
      said += chunk.toString('utf8');
      const line = said.split('\n').find((l) => l.includes('"listening"') && l.endsWith('}'));
      if (!line) return;
      child.stdout.off('data', read).resume(); // the rest of the log is not wanted
      resolve(listening(JSON.parse(line).address.port));
    };
    child.stdout.on('data', read);
    child.once('exit', (code) => reject(new Error(`the server stopped with ${code}: ${said}`)));
  });
  return clientFor({ address: () => ({ port }) } as unknown as Server);
}

export interface Net {
  fetch: typeof fetch;
  /** Nothing gets through from now on. */
  down(): void;
  up(): void;
  /** The next request that matches reaches the server, and its answer is lost. */
  loseAnswer(match: (method: string, path: string) => boolean): void;
  /** Runs before the next request that matches is sent: something happens in between. */
  before(match: (method: string, path: string) => boolean, act: () => Promise<void>): void;
  /** `METHOD /path` of every request that was tried. */
  seen: string[];
}

export function net(): Net {
  let cut = false;
  const lost: ((method: string, path: string) => boolean)[] = [];
  const hooks: { match: (method: string, path: string) => boolean; act: () => Promise<void> }[] = [];
  const take = <T>(list: T[], fits: (item: T) => boolean): T | undefined => {
    const i = list.findIndex(fits);
    return i < 0 ? undefined : list.splice(i, 1)[0];
  };
  const seen: string[] = [];
  return {
    seen,
    down() { cut = true; },
    up() { cut = false; },
    loseAnswer(match) { lost.push(match); },
    before(match, act) { hooks.push({ match, act }); },
    fetch: async (input, init) => {
      const method = init?.method ?? 'GET';
      const url = new URL(String(input));
      const path = decodeURIComponent(url.pathname);
      seen.push(`${method} ${path}`);
      if (cut) throw new TypeError('fetch failed');
      await take(hooks, (h) => h.match(method, path))?.act();
      // a server started apart has sign-in on, and the pages under test carry nothing of their own
      const res = await fetch(input, { ...init, headers: { ...signInAt(Number(url.port)), ...init?.headers as Record<string, string> | undefined } });
      if (take(lost, (match) => match(method, path)) === undefined) return res;
      await res.arrayBuffer();
      throw new TypeError('the answer was lost');
    },
  };
}

export interface MemoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(i: number): string | null;
  readonly length: number;
  /** Every set is refused from now on, as a full or blocked storage does. */
  full: boolean;
  /** How many characters fit, keys and all. */
  room: number;
  dump(): Record<string, string>;
}

export function memoryStorage(): MemoryStorage {
  const map = new Map<string, string>();
  const used = (but: string) => [...map].reduce((n, [key, value]) => n + (key === but ? 0 : key.length + value.length), 0);
  return {
    full: false,
    room: Infinity,
    getItem: (key) => map.get(key) ?? null,
    setItem(key, value) {
      if (this.full || used(key) + key.length + value.length > this.room) throw new Error('QuotaExceededError');
      map.set(key, value);
    },
    removeItem: (key) => { map.delete(key); },
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
    dump: () => Object.fromEntries(map),
  };
}

/** One load of the page: its own index and cache, over the storage a browser keeps between loads. */
export function load(server: TestServer, { storage = memoryStorage(), network = net(), session = 'one', page, putBack, clock }: { storage?: MemoryStorage; network?: Net; session?: string; page?: PageState; putBack?: (path: string) => boolean; clock?: () => number } = {}) {
  const files = createServerFiles({ url: server.url, device: `browser-${session}`, fetch: network.fetch });
  const unsent = createUnsent(storage, { session, clock });
  const notices: Notice[] = [];
  const writes = createWrites({ files, unsent, session, notify: (notice) => notices.push(notice), page, putBack, clock });
  return { files, unsent, writes, notices, net: network, storage };
}
