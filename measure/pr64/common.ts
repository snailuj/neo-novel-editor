// Shared by the checks in this folder: a server over HTTP on a throwaway clone with an origin,
// what a client that follows /v1/changes would hold, a second clone (the laptop), and a hold on
// a file by another program.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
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

  /** Without `hoard` it makes one: a bare remote, the server's clone `repo` and the laptop's clone `other`. */
  constructor(hoard?: any) { this.hoard = hoard ?? support.syncHoard({ after: (fn: () => unknown) => this.#after.push(fn) }); }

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

/** Runs git and gives what it printed; it throws when git fails. */
export const run = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });

/** The library's files at a commit: path in the library to the id of its bytes. */
export function filesAt(repo: string, ref: string): Map<string, string> {
  const all = new Map<string, string>();
  for (const entry of run(repo, 'ls-tree', '-r', '-z', ref, '--', 'library').split('\0').filter(Boolean)) {
    const [head, p] = entry.split('\t') as [string, string];
    all.set(p.slice('library/'.length), head.split(' ')[2]!);
  }
  return all;
}

/** What is wrong with a clone after a cycle that ended `ok`; empty when nothing is. */
export function wrongAfterOk(hoard: { repo: string; remote: string; state: string }): string[] {
  const wrong: string[] = [];
  if (run(hoard.repo, 'rev-parse', 'HEAD') !== run(hoard.remote, 'rev-parse', 'main')) wrong.push('the remote does not hold what the server holds');
  const dirty = run(hoard.repo, 'status', '--porcelain').trim();
  if (dirty) wrong.push(`git status is not clean: ${dirty.slice(0, 300)}`);
  const marks = grep(hoard.repo, '^(<{7}|[|]{7}|={7}|>{7})');
  if (marks) wrong.push(`conflict markers: ${marks.slice(0, 300)}`);
  if (readdirSync(hoard.state).includes('pull-in-progress')) wrong.push('the marker of a sync in progress is left');
  return wrong;
}

/** The lines of the library at HEAD that match; '' when none does. */
export function grep(repo: string, pattern: string, ref = 'HEAD', ...options: string[]): string {
  try { return run(repo, 'grep', '-E', ...options, pattern, ref, '--', 'library'); } catch (err) {
    if ((err as { status?: number }).status === 1) return '';
    throw err;
  }
}

/** The same numbers for the same seed, from 0 up to 1. */
export function random(seed: number): () => number {
  let a = Math.imul(seed + 1, 2654435761) >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Share = 'Read' | 'None';

/**
 * Another program holds `file` open for `ms` from the moment this resolves; `released` resolves
 * once it has let go, with the time it did (0 on Linux). With `text` it writes that in the file
 * just before. On Linux the file is made immutable instead, which needs root.
 */
export async function hold(file: string, share: Share, ms: number, text?: string): Promise<{ released: Promise<number> }> {
  if (!WINDOWS) {
    execFileSync('chattr', ['+i', file]);
    return { released: sleep(ms).then(() => { execFileSync('chattr', ['-i', file]); if (text !== undefined) writeFileSync(file, text); return 0; }) };
  }
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$f = [System.IO.File]::Open('${file.replaceAll("'", "''")}', 'Open', 'ReadWrite', '${share}')`,
    "[Console]::Out.WriteLine('held'); [Console]::Out.Flush()",
    `Start-Sleep -Milliseconds ${ms}`,
    ...(text === undefined ? [] : [`$b = [System.Text.Encoding]::UTF8.GetBytes('${text.replaceAll("'", "''")}')`, '$f.SetLength(0)', '$f.Write($b, 0, $b.Length)', '$f.Flush()']),
    '$f.Close()',
    "[Console]::Out.WriteLine('closed ' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()); [Console]::Out.Flush()",
  ].join('\n');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let said = '', complaint = '';
  child.stderr.on('data', (d) => { complaint += d; });
  const ended = new Promise<number | null>((resolve, reject) => { child.on('close', resolve); child.on('error', reject); });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (d) => { said += d; if (said.includes('held')) resolve(); });
    ended.then((code) => reject(new Error(`the holder ended with ${code} before it held the page: ${complaint}`)), reject);
  });
  return { released: ended.then((code) => { if (code !== 0) throw new Error(`the holder ended with ${code}: ${complaint}`); return Number(/closed (\d+)/.exec(said)?.[1] ?? 0); }) };
}

/** Whether a file can be opened: 'r' to read it, 'r+' to write it. */
export const opens = (file: string, flags: string): boolean => {
  try { closeSync(openSync(file, flags)); return true; } catch (err) { if (!inUse(err)) throw err; return false; }
};
