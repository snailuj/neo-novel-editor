// The remote of the server's clone: a bare repository, the clone another writer works in, and
// the few git commands a person runs by hand. Plain git throughout, none of the server's code.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Files } from './oracle.ts';

const BRANCH = 'main';

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

export interface Origin {
  /** The other writer's library folder, up to date with the remote. */
  pull(): string;
  /** Commits what the other writer changed in the library and pushes it; false when nothing changed. */
  push(): boolean;
  /** The library's files at the remote's branch. */
  files(): Files;
  /** A person in the server's clone: a pull that stops on its conflicts, and the abort. */
  pullByHand(): void;
  /** Aborts, first removing the untracked files git says are in the way; returns their names. */
  abortRebase(): string[];
  /** Runs `job` with a git on the PATH that cannot abort a rebase, as with a lock left behind. */
  whileAbortFails<T>(job: () => Promise<T>): Promise<T>;
}

export const rebaseStopped = (repo: string): boolean =>
  ['rebase-merge', 'rebase-apply'].some((name) => existsSync(path.join(repo, '.git', name)));

/** The files git names when an abort would overwrite what it does not track. */
function inTheWay(err: unknown): string[] {
  const said = String((err as { stderr?: unknown }).stderr ?? '');
  const list = /untracked working tree files would be overwritten by \w+:\n((?:\t.*\n)+)/.exec(said);
  return list ? list[1].split('\n').map((line) => line.trim()).filter(Boolean) : [];
}

function abort(repo: string): string[] {
  try {
    git(repo, 'rebase', '--abort');
    return [];
  } catch (err) {
    const files = inTheWay(err);
    if (!files.length) throw err;
    for (const file of files) rmSync(path.join(repo, file));
    git(repo, 'rebase', '--abort');
    return files;
  }
}

/** A `git` that refuses `rebase --abort` and hands everything else to the real one. */
function shim(dir: string): string {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'git'), `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = --abort ]; then echo "fatal: Unable to create index.lock: File exists." >&2; exit 128; fi
done
exec '${real}' "$@"
`);
  chmodSync(path.join(dir, 'git'), 0o755);
  return dir;
}

/** Gives `repo`, which has no commit yet, a remote under `root` that shares its first commit, with the library's `files` in it. */
export function setUpOrigin(repo: string, root: string, library: string, files: Record<string, string>): Origin {
  const bare = path.join(root, 'origin.git');
  const other = path.join(root, 'other');
  git(root, 'init', '-q', '--bare', '-b', BRANCH, bare);
  git(repo, 'symbolic-ref', 'HEAD', `refs/heads/${BRANCH}`);
  writeFileSync(path.join(repo, 'README'), 'a hoard\n');
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(path.join(repo, library, path.dirname(p)), { recursive: true });
    writeFileSync(path.join(repo, library, p), text);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', BRANCH);
  git(root, 'clone', '-q', bare, other);
  const bin = shim(path.join(root, 'bin'));
  const paths = () => git(bare, 'ls-tree', '-r', '-z', '--name-only', BRANCH, '--', library).split('\0').filter(Boolean);
  return {
    pull() {
      git(other, 'pull', '-q', '--rebase', 'origin', BRANCH);
      return path.join(other, library);
    },
    push() {
      // the whole library: a chapter that comes or goes changes its book.json too
      git(other, 'add', '-A', '--', library);
      if (git(other, 'status', '--porcelain') === '') return false;
      git(other, 'commit', '-q', '-m', 'their change');
      git(other, 'push', '-q', 'origin', BRANCH);
      return true;
    },
    files: () => new Map(paths().map((p) => [
      p.slice(library.length + 1), execFileSync('git', ['cat-file', 'blob', `${BRANCH}:${p}`], { cwd: bare }),
    ])),
    pullByHand() {
      try { git(repo, 'pull', '-q', '--rebase', 'origin', BRANCH); } catch (err) {
        if (!rebaseStopped(repo)) throw err;
      }
    },
    abortRebase: () => abort(repo),
    async whileAbortFails(job) {
      const before = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${before}`;
      try { return await job(); } finally { process.env.PATH = before; }
    },
  };
}
