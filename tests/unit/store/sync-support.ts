// Devices for the sync tests: a local copy in a temp folder, its Sync, and a loopback server.
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSync, type Sync } from '../../../src/store/sync/engine.ts';
import { createRemote, SyncOffline, type Change, type Remote } from '../../../src/store/sync/remote.ts';

interface Cleanup { after(fn: () => void | Promise<void>): void }

export interface Device {
  root: string;
  sync: Sync;
  logs: string[];
  /** A local write through the sync, as the store makes one. */
  write(p: string, text: string): Promise<void>;
  remove(p: string): Promise<void>;
  read(p: string): string | null;
  /** Every synced file of the copy and its text. */
  files(): Record<string, string>;
}

export function device(t: Cleanup, url: string | null, options: { root?: string; remote?: Remote } = {}): Device {
  const root = options.root ?? fs.mkdtempSync(path.join(tmpdir(), 'neo-copy-'));
  const logs: string[] = [];
  const remote = options.remote ?? (url ? createRemote({ url, device: path.basename(root), timeoutMs: 5000 }) : null);
  const sync = createSync({ root, log: (s, d) => logs.push(`${s}: ${d instanceof Error ? d.message : String(d)}`), remote, saveDelayMs: 0, nudgeDelayMs: 60_000 });
  t.after(() => sync.stop());
  const at = (p: string) => path.join(root, ...p.split('/'));
  return {
    root, sync, logs,
    write: (p, text) => sync.write([''], () => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), text); }),
    remove: (p) => sync.write([''], () => { fs.rmSync(at(p)); }),
    read: (p) => { try { return fs.readFileSync(at(p), 'utf8'); } catch { return null; } },
    files() {
      const out: Record<string, string> = {};
      const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const f = path.join(d, e.name);
          const p = path.relative(root, f).split(path.sep).join('/');
          if (p === '.neo-sync') continue;
          if (e.isDirectory()) walk(f); else out[p] = fs.readFileSync(f, 'utf8');
        }
      };
      walk(root);
      return out;
    },
  };
}

/** `lost`: the call lands and its answer does not come back; `drop`: it never lands; `during`: `run` goes on while the answer is on its way. */
export interface Fault { kind: 'lost' | 'drop' | 'during'; run?: () => Promise<void>; call: 'put' | 'remove' | 'get' | 'changes'; path?: string; times?: number }
export interface Faulty extends Device {
  faults: Fault[];
  /** A new process on the same folder; what the last one had not saved of its index is gone, unless it was told to save it. */
  crash(): void;
  clashes(): [string, string, string | null][];
}

/** A device whose calls fail on command, whose index is saved only when told, and whose clock the test moves. */
export function faulty(t: Cleanup, url: string, { now, remote, root = fs.mkdtempSync(path.join(tmpdir(), 'neo-copy-')) }: { now?: () => number; remote?: Remote; root?: string } = {}): Faulty {
  const real = remote ?? createRemote({ url, device: path.basename(root), timeoutMs: 5000 });
  const faults: Fault[] = [];
  const strike = <A extends unknown[], R>(call: Fault['call'], fn: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    const i = faults.findIndex((f) => f.call === call && (f.path === undefined || f.path === a[0]));
    const f = i < 0 ? null : faults[i];
    if (f && (f.times = (f.times ?? 1) - 1) <= 0) faults.splice(i, 1);
    if (f?.kind === 'drop') throw new SyncOffline(`${call} ${a[0]} never left`);
    const out = await fn(...a);
    if (f?.kind === 'during') { await f.run!(); return out; }
    if (f) throw new SyncOffline(`${call} ${a[0]}: the answer was lost`);
    return out;
  };
  const failing: Remote = { ...real, put: strike('put', real.put), remove: strike('remove', real.remove), get: strike('get', real.get), changes: strike('changes', real.changes) };
  const base = device(t, url, { root, remote: failing });
  const open = () => { const s = createSync({ root, log: (w, d) => base.logs.push(`${w}: ${d instanceof Error ? d.message : String(d)}`), remote: failing, saveDelayMs: 3_600_000, nudgeDelayMs: 3_600_000, ...(now ? { now } : {}) }); t.after(() => s.stop()); return s; };
  const at = (p: string) => path.join(root, ...p.split('/'));
  // a note kept beside another is a file of the library, which can be deleted since
  const kept = (p: string) => (p.startsWith('.neo-sync/') || fs.existsSync(at(p)) ? fs.readFileSync(at(p), 'utf8') : null);
  const d: Faulty = {
    ...base, faults, sync: open(),
    write: (p, text) => d.sync.write([''], () => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), text); }),
    remove: (p) => d.sync.write([''], () => { fs.rmSync(at(p)); }),
    crash() { d.sync = open(); },
    clashes: () => d.sync.clashes().map((c) => [c.kind, c.path, c.kept ? kept(c.kept) : null]),
  };
  return d;
}

/** One server for some devices, that can serve only the folders it lists, as one started with --folders does. */
export interface Lister {
  remote(name: string): Remote;
  /**
   * The server starts again with another list (undefined: none): a new epoch, and an index with no deletes in it.
   * `as`: the epoch it had at that start, counted from 0, as one given an old --state folder has.
   */
  restart(folders: unknown, as?: number): Promise<void>;
  /** The server starts again without any device having asked in between, once that many more requests have come. */
  restartAfter(requests: number, folders: unknown): void;
  /** Every request about one file, as `PUT lore/a.html`, and those of them it turned away. */
  asked: string[];
  refused: string[];
  /** How often the server was asked for its state, and so for its list. */
  states: number;
  /** Listed paths that go through a link there: the server turns them away as it does one it does not list. */
  linked: Set<string>;
  /** Runs an op on a page it lists; without it the op is one this server does not have. */
  runs?: Remote['op'];
  /** Whether the list as it is now holds a path. */
  serves(p: string): boolean;
}

export function lister(url: string, first?: unknown): Lister {
  const real = createRemote({ url, device: 'fixture', timeoutMs: 5000 });
  let folders = first;
  let starts = 0;
  let epoch = 0;
  // deletes from before the new index, which does not know of them, and where it began
  let gone = new Set<string>();
  let began = 0;
  let due: { left: number; folders: unknown } | null = null;
  const asked: string[] = [];
  const serves = (p: string) => !Array.isArray(folders) || (folders as string[]).some((f) => (f.endsWith('*/') ? p.includes('/') && p.startsWith(f.slice(0, -2)) : f.endsWith('/') ? p.startsWith(f) : p === f));
  const restart = async (next: unknown, as?: number) => {
    folders = next; starts += 1; epoch = as ?? starts; due = null;
    const page = await real.changes(0, 5000);
    gone = new Set(page.changes.filter((c) => c.version === null).map((c) => c.path));
    began = page.seq;
  };
  const refused: string[] = [];
  const arrive = async (method?: string, p = '') => {
    if (due && (due.left -= 1) < 0) await restart(due.folders);
    if (!method) return;
    asked.push(`${method} ${p}`);
    if (!serves(p)) refused.push(`${method} ${p}`);
  };
  const notServed = { ok: false as const, status: 403, code: 'not_served' };
  const it: Lister = {
    asked, refused, serves, restart, states: 0, linked: new Set(),
    restartAfter(left, next) { due = { left, folders: next }; },
    remote: () => ({
      url,
      async state() { it.states += 1; await arrive(); return { epoch: `${(await real.state()).epoch}.${epoch}`, seq: (await real.state()).seq, ...(folders === undefined ? {} : { folders }) }; },
      async changes(since, limit) {
        await arrive();
        const page = await real.changes(since, limit);
        const later = new Set((await real.changes(began, 5000)).changes.map((c) => c.path));
        const unknown = (c: Change) => c.version === null && gone.has(c.path) && !later.has(c.path);
        return { ...page, epoch: `${page.epoch}.${epoch}`, changes: page.changes.filter((c) => serves(c.path) && !unknown(c)) };
      },
      async get(p) { await arrive('GET', p); if (!serves(p) || it.linked.has(p)) throw new SyncOffline(`GET ${p}: 403`, { notServed: true }); return real.get(p); },
      async put(p, bytes, base, key) { await arrive('PUT', p); return serves(p) && !it.linked.has(p) ? real.put(p, bytes, base, key) : notServed; },
      async remove(p, base) { await arrive('DELETE', p); return serves(p) && !it.linked.has(p) ? real.remove(p, base) : notServed; },
      // the librarian there takes a page outside the list for one that is not there
      async op(channel, payload, key) {
        const q = payload as Partial<Record<'page' | 'id' | 'tree' | 'path' | 'bookId' | 'chId', string>>;
        const p = q.page ?? q.id ?? (q.tree ? `${q.tree}/${q.path}` : `${q.bookId}/chapters/${q.chId}.html`);
        await arrive('OP', p);
        if (serves(p)) return (it.runs ?? real.op)(channel, payload, key);
        if (channel === 'git.credit') return { ...notServed, message: `not served: ${p}` };
        return { ok: false, status: 409, code: 'refused', reason: 'missing', message: `${p} is not a page: the server does not serve it` };
      },
    }),
  };
  return it;
}

/** The folders whose paths are found whatever their case, and the file calls as they are without that. */
const folding = new Set<string>();
let patched = false;
const real = { ...fs };

/** Where `file` really is, in a folder that ignores case; `last`: its own name as well as its folders'. */
function spelt(file: unknown, last = true): unknown {
  const root = typeof file === 'string' ? [...folding].find((r) => file.startsWith(r + path.sep)) : undefined;
  if (root === undefined) return file;
  const parts = (file as string).slice(root.length + 1).split(path.sep);
  let at = root;
  for (const [i, part] of parts.entries()) {
    let name = part;
    if (last || i < parts.length - 1) {
      try { const names = real.readdirSync(at); if (!names.includes(part)) name = names.find((n) => n.toLowerCase() === part.toLowerCase()) ?? part; } catch { /* no such folder */ }
    }
    at = path.join(at, name);
  }
  return at;
}

/**
 * Has every path under `root` found whatever its case, as Windows and a Mac find it. A listing shows the
 * case a name was made in, and a rename leaves a file under the name given. To be called before the copy there is first used.
 */
export function foldCase(t: Cleanup, root: string): void {
  if (!patched) {
    patched = true;
    const calls = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const name of ['statSync', 'existsSync', 'readFileSync', 'writeFileSync', 'openSync', 'readdirSync', 'mkdirSync', 'rmSync', 'rmdirSync'] as const) {
      const plain = real[name] as (...a: unknown[]) => unknown;
      calls[name] = (file, ...rest) => plain(spelt(file), ...rest);
    }
    calls.renameSync = (from, to) => {
      const [source, old, dest] = [spelt(from), spelt(to), spelt(to, false)] as string[];
      if (source !== old && old !== dest && real.existsSync(old)) real.rmSync(old);
      real.renameSync(source, dest);
    };
  }
  folding.add(root);
  t.after(() => { folding.delete(root); });
}

/** Whether the disk `root` is on ignores case. */
export const ignoresCase = (root: string): boolean => fs.existsSync(path.join(path.dirname(root), path.basename(root).toUpperCase()));
