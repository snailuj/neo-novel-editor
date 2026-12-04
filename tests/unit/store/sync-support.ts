// Devices for the sync tests: a local copy in a temp folder, its Sync, and a loopback server.
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSync, type Sync } from '../../../src/store/sync/engine.ts';
import { createRemote, type Remote } from '../../../src/store/sync/remote.ts';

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
