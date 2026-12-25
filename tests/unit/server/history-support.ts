// Shared by the server history and sync tests: a library opened with its history on a fake
// clock, and small readers of the clone's git state.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PULL_MARKER } from '../../../server/history.ts';
import { openLibrary, type LibraryOptions, type OpenLibrary } from '../../../server/library.ts';
import { fakeClock } from './clock.ts';
import { captureLog, type Hoard, type LogLine } from './hoard.ts';
import { isolateGitConfig, tempDir } from './history/git-support.ts';

interface Cleanup { after(fn: () => void): void }

/** The librarian the test servers commit as. */
export const LIBRARIAN = { name: 'Shelf Hand', email: 'shelf@example.invalid' } as const;

export const NEW = { ifNoneMatch: '*' } as const;

/** The test's own git, which takes paths as long as the server's does: a setting of its own, since one in the shared config would hide that the server set none. */
export const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'core.longpaths=true', ...args], { cwd, encoding: 'utf8' });

export async function openWithHistory(t: Cleanup, hoard: Hoard, extra: Partial<LibraryOptions> = {}): Promise<OpenLibrary & { time: ReturnType<typeof fakeClock>; lines: LogLine[] }> {
  const time = fakeClock();
  const captured = captureLog();
  const lib = await openLibrary({
    repo: hoard.repo, library: hoard.library, state: hoard.state, log: captured.log,
    author: null, librarian: LIBRARIAN, idleSeconds: 60, syncSeconds: 0, uv: { command: 'uv' }, clock: time.clock, ...extra,
  });
  t.after(async () => { await lib.close(); });
  return { ...lib, time, lines: captured.lines };
}

const hasHead = (repo: string): boolean => {
  try { git(repo, 'rev-parse', '--verify', '-q', 'HEAD'); return true; } catch { return false; }
};

/** The commits of the clone, newest first, each with its files and trailers. */
export function commits(repo: string): { sha: string; subject: string; files: string[]; devices: string[]; checkpoint: string }[] {
  if (!hasHead(repo)) return [];
  const out = git(repo, 'log', '--format=%x01%H%x02%s%x02%(trailers:key=Neo-Device,valueonly,separator=%x03)%x02%(trailers:key=Neo-Checkpoint,valueonly)', '--name-only').split('\x01').filter(Boolean);
  return out.map((block) => {
    const [head, ...files] = block.split('\n');
    const [sha, subject, devices, checkpoint] = head.split('\x02');
    return { sha, subject, files: files.filter(Boolean).sort(), devices: devices.split('\x03').filter(Boolean), checkpoint: checkpoint.trim() };
  });
}

/** Remotes already built in this process, each with its two clones, by what they hold. Each test gets a copy: git is slow to start on Windows, and to build one takes some fifteen of it. */
const built = new Map<string, string>();
process.on('exit', () => { for (const dir of built.values()) rmSync(dir, { recursive: true, force: true }); });

function build(files: Record<string, string>, config: readonly string[]): string {
  const key = JSON.stringify([files, config]);
  const known = built.get(key);
  if (known) return known;
  const root = mkdtempSync(path.join(tmpdir(), 'neo-sync-built-'));
  built.set(key, root);
  const seed = path.join(root, 'seed');
  git(root, 'init', '-q', '--bare', '-b', 'main', 'remote.git');
  git(root, 'init', '-q', '-b', 'main', 'seed');
  writeAll(seed, { 'library/wiki/shared.html': 'shared v1', 'README.md': 'a hoard', ...files });
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'seed');
  git(seed, 'push', '-q', path.join(root, 'remote.git'), 'main');
  git(root, 'clone', '-q', ...config.flatMap((c) => ['-c', c]), 'remote.git', 'repo');
  git(root, 'clone', '-q', 'remote.git', 'other');
  rmSync(seed, { recursive: true, maxRetries: 10, retryDelay: 100 });
  return root;
}

/** Not `cpSync`: in some releases of Node it fails on Windows for names outside ASCII, which some of these hoards have. */
function copyInto(to: string, from: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) copyInto(target, source);
    else copyFileSync(source, target);
  }
}

/** A bare remote seeded with one library file and `files`, the server's clone of it with `config`, and a second clone for another writer. */
export function syncHoard(t: Cleanup, files: Record<string, string> = {}, config: readonly string[] = []): Hoard & { remote: string; other: string } {
  isolateGitConfig(t, { name: 'Test', email: 'test@example.invalid' });
  const root = tempDir(t, 'neo-sync-');
  copyInto(root, build(files, config));
  const remote = path.join(root, 'remote.git');
  const repo = path.join(root, 'repo');
  const other = path.join(root, 'other');
  for (const clone of [repo, other]) {
    const file = path.join(clone, '.git', 'config');
    const [before, after] = readFileSync(file, 'utf8').split(/^\s*url = .*$/m);
    assert.ok(after, 'the clone names its remote');
    writeFileSync(file, `${before}\turl = ${JSON.stringify(remote)}${after}`);
  }
  return { repo, state: path.join(root, 'state'), library: 'library', root, remote, other };
}

/**
 * Dates the marker, the clone's files and git's own among them an hour back, so nothing looks as if
 * it were still being written: the server then undoes a step at once, where it would wait ten seconds.
 */
export function longAgo(h: Hoard, ...locks: string[]): void {
  const then = Date.now() / 1000 - 3600;
  const marker = path.join(h.state, PULL_MARKER);
  if (existsSync(marker)) utimesSync(marker, then, then);
  const files = readdirSync(h.repo, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name)).filter((f) => !f.startsWith(path.join(h.repo, '.git') + path.sep));
  const inGit = ['index', 'HEAD', path.join('refs', 'heads', 'main'), ''].map((f) => path.join(h.repo, '.git', f)).filter((f) => existsSync(f));
  for (const f of [...locks, ...files, ...inGit]) utimesSync(f, then + 1, then + 1);
}

function writeAll(top: string, files: Record<string, string | null>): void {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(top, rel);
    if (text === null) { rmSync(file); continue; }
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

/** The commit `main` is at in a git folder, or the folder's own name where it has no file for it, which equals no other's. */
const main = (gitDir: string): string => { try { return readFileSync(path.join(gitDir, 'refs', 'heads', 'main'), 'utf8'); } catch { return gitDir; } };

/** Another writer's push: files (paths from the repo top) committed on top of the remote's main. */
export function pushFrom(other: string, files: Record<string, string | null>, message = 'from another clone'): void {
  // Read from the files, since most pushes find nothing new and a pull is several processes.
  if (main(path.join(other, '.git')) !== main(path.join(other, '..', 'remote.git'))) git(other, 'pull', '-q', '--rebase', 'origin', 'main');
  writeAll(other, files);
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', message);
  git(other, 'push', '-q', 'origin', 'main');
}
