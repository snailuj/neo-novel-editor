// Shared by the checks in this folder: a server over HTTP on a throwaway clone with an origin,
// and what a client that follows /v1/changes would hold.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const WINDOWS = process.platform === 'win32';
export const NEW = { 'If-None-Match': '*' };

// A runner's temp folder may be named by a short 8.3 name, which git spells out in full.
const temp = realpathSync.native(tmpdir());
Object.assign(process.env, WINDOWS ? { TEMP: temp, TMP: temp } : { TMPDIR: temp });

if (!process.argv[2]) { console.error('give the root of the checkout as the first argument'); process.exit(2); }
const root = path.resolve(process.argv[2]);
const load = (rel: string) => import(pathToFileURL(path.join(root, rel)).href);
const support = await load('tests/unit/server/history-support.ts');
const { clientFor } = await load('tests/unit/server/support.ts');
const { createServer } = await load('server/http.ts');
export const { git, pushFrom } = support;

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The id git gives these bytes, which is what the server calls a file's version. */
export const versionOf = (bytes: Buffer | string): string => {
  const b = Buffer.from(bytes);
  return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
};
/** A file another program or a scanner has open: Windows refuses the operation for a while. */
export const inUse = (err: unknown): boolean =>
  /\b(EBUSY|EPERM|EACCES)\b|Permission denied|Device or resource busy|unable to (unlink|create|write)|being used by another process/i.test(String((err as Error)?.stack ?? err) + String((err as { stderr?: unknown })?.stderr ?? ''));

export interface Client { name: string; api: any; seen: Map<string, string | null>; cursor: number; epoch: string; mirror: Map<string, string> }

export class World {
  hoard: any;
  library: any;
  clients: Client[] = ['A', 'B'].map((name) => ({ name, api: null, seen: new Map(), cursor: 0, epoch: '', mirror: new Map() }));
  /** The errors behind the server's 500 answers. */
  errors: string[] = [];
  #server: any;
  #after: (() => unknown)[] = [];

  constructor() { this.hoard = support.syncHoard({ after: (fn: () => unknown) => this.#after.push(fn) }); }

  at(rel: string): string { return path.join(this.hoard.repo, 'library', ...rel.split('/')); }

  async open(): Promise<void> {
    // The period never comes round, so a cycle runs only when a check asks for it.
    this.library = await support.openWithHistory({ after() {} }, this.hoard, { syncSeconds: 1_000_000 });
    const log = (_level: string, message: string, data?: Record<string, unknown>) => { if (message === 'request.failed') this.errors.push(String(data?.stack)); };
    this.#server = createServer(this.library.tree, { log, gate: this.library.history.gate });
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    for (const c of this.clients) c.api = clientFor(this.#server, c.name);
  }

  /** Stops the server; `kill` leaves out the closing commit, as a crash does. */
  async stop(kill = false): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
    if (!kill) await this.library.close();
  }

  /** Removes the throwaway folders; false when something still has a file in them open. */
  async cleanUp(): Promise<boolean> {
    let clean = true;
    for (const fn of this.#after.reverse()) try { await fn(); } catch (err) { if (!inUse(err)) throw err; clean = false; }
    return clean;
  }

  /** What a file holds; null when there is none. */
  async disk(rel: string): Promise<Buffer | null> {
    for (let attempt = 1; ; attempt += 1) {
      try { return readFileSync(this.at(rel)); } catch (err) {
        if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return null;
        if (!inUse(err) || attempt === 20) throw err;
        await sleep(50);
      }
    }
  }

  /** Every file of the library as the disk spells it, with forward slashes. */
  files(rel = ''): string[] {
    let entries;
    try { entries = readdirSync(this.at(rel), { withFileTypes: true }); } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []; throw err; }
    return entries.flatMap((e) => { const p = rel ? `${rel}/${e.name}` : e.name; return e.isDirectory() ? this.files(p) : [p]; }).sort();
  }

  /** Reads /v1/changes from where the client left off, a small page at a time. */
  async follow(c: Client): Promise<void> {
    for (let more = true; more;) {
      const { json } = await c.api.changes(c.cursor, 3);
      if (json.epoch !== c.epoch) {
        // Another life of the server's index: start again from nothing.
        const again = c.cursor !== 0;
        c.epoch = json.epoch; c.cursor = 0; c.mirror.clear();
        if (again) continue;
      }
      for (const x of json.changes) if (x.version) c.mirror.set(x.path, x.version); else c.mirror.delete(x.path);
      c.cursor = json.seq;
      more = json.more;
    }
  }

  /** Where a client that has followed to the end differs from the disk; '' when nowhere. */
  async differs(c: Client): Promise<string> {
    const want = new Map<string, string>();
    for (const p of this.files()) want.set(p, versionOf((await this.disk(p)) ?? ''));
    return [...new Set([...want.keys(), ...c.mirror.keys()])].filter((p) => want.get(p) !== c.mirror.get(p))
      .map((p) => `${p}: client ${c.mirror.get(p)?.slice(0, 7) ?? 'none'}, disk ${want.get(p)?.slice(0, 7) ?? 'none'}`).join('; ');
  }
}
