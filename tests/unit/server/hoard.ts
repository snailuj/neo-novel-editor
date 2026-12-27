// A temporary hoard repo and state folder for the server's tests, and a log that keeps its lines.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from '../../../server/errors.ts';
import { openTree, type Disk, type Tree, type TreeOptions } from '../../../server/tree.ts';
import { isolateGitConfig, tempDir } from './history/git-support.ts';

interface Cleanup { after(fn: () => void): void }

export interface LogLine { level: string; msg: string; [key: string]: unknown }

export function captureLog(): { lines: LogLine[]; log: (level: string, msg: string, data?: Record<string, unknown>) => void } {
  const lines: LogLine[] = [];
  return { lines, log: (level, msg, data) => { lines.push({ level, msg, ...data }); } };
}

export interface Hoard { repo: string; state: string; library: string; root: string }

/** A git repo with no commits, a state folder beside it (never inside), and an isolated git config. */
export function tempHoard(t: Cleanup, library = 'library'): Hoard {
  isolateGitConfig(t, { name: 'Test', email: 'test@example.invalid' });
  const root = tempDir(t, 'neo-server-');
  const repo = path.join(root, 'repo');
  execFileSync('git', ['init', '-q', repo]);
  return { repo, state: path.join(root, 'state'), library, root };
}

export async function openTestTree(hoard: Hoard, log = captureLog(), extra: Partial<TreeOptions> = {}): Promise<{ tree: Tree; lines: LogLine[] }> {
  const tree = await openTree({ repo: hoard.repo, library: hoard.library, state: hoard.state, log: log.log, ...extra });
  return { tree, lines: log.lines };
}

/** Asserts that `p` rejects with an ApiError of this code and status, and returns it. */
export async function refused(p: Promise<unknown>, code: string, status: number): Promise<ApiError> {
  const e = await p.then(() => assert.fail('accepted'), (err: unknown) => err);
  assert.ok(e instanceof ApiError, String(e));
  assert.equal(e.code, code);
  assert.equal(e.status, status);
  return e;
}

/** The disk of a case-insensitive file system: a name in any case finds the entry, and a folder lists names as stored. */
export function foldingDisk(): Disk {
  const resolve = (file: string): string => {
    const parts = path.resolve(file).split(path.sep);
    let at = parts[0] + path.sep;
    for (const part of parts.slice(1)) {
      if (!part) continue;
      let names: string[] = [];
      try { names = readdirSync(at); } catch { /* left as written, so the real call fails */ }
      at = path.join(at, names.find((n) => n === part) ?? names.find((n) => n.toLowerCase() === part.toLowerCase()) ?? part);
    }
    return at;
  };
  return { stat: (file) => stat(resolve(file)), readdir: (dir) => readdir(resolve(dir)) };
}
