// The only git the server runs: hash a file's bytes into the repo's object store, and
// read HEAD. The version of a file is the blob id of its RAW bytes, so every hash uses
// `--no-filters`: `.gitattributes` and `core.autocrlf` must never change a version.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { GitError, LONG_PATHS } from './history/runner.ts';

export { GitError };

interface Done { stdout: string; stderr: string; code: number | null; raw: Buffer }

function run(cwd: string, args: readonly string[], input?: Buffer | string, timeoutMs = 120_000): Promise<Done> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...LONG_PATHS, ...args], {
      cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => err.push(c));
    // git may exit before reading all of stdin; the exit code says why, so EPIPE is not the story.
    child.stdin.on('error', () => {});
    child.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new GitError(e.code === 'ENOENT' ? 'missing' : 'spawn', args, { cause: e }));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const raw = Buffer.concat(out);
      const stdout = raw.toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (timedOut) reject(new GitError('timeout', args, { signal, stderr, stdout }));
      else resolve({ stdout, stderr, code, raw });
    });
    child.stdin.end(input);
  });
}

async function ok(cwd: string, args: readonly string[], input?: Buffer | string): Promise<string> {
  const done = await run(cwd, args, input);
  if (done.code !== 0) throw new GitError('exit', args, { exitCode: done.code, stderr: done.stderr, stdout: done.stdout });
  return done.stdout;
}

export interface RepoGit {
  /** Blob id of `bytes`, written to the object store. */
  hashBytes(bytes: Buffer): Promise<string>;
  /** Blob id of `bytes` without storing them: read-only routes must not grow the object store. */
  blobId(bytes: Buffer): Promise<string>;
  /** Blob ids of the files at `absolutePaths`, in order, from one git process. */
  hashPaths(absolutePaths: readonly string[]): Promise<string[]>;
  /** The commit HEAD names, or null while the repo has no commit. */
  head(): Promise<string | null>;
  /** The bytes of blob `id` from the object store, or null when the store has no such blob. */
  readBlob(id: string): Promise<Buffer | null>;
}

const BLOB_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export function createRepoGit(repo: string): RepoGit {
  let sha1: Promise<boolean> | undefined;
  /** Whether the repo names blobs by SHA-1. Asked once; a git too old to know the option gives no name, and counts as no. */
  const namesBySha1 = () => {
    sha1 ??= run(repo, ['rev-parse', '--show-object-format']).then((done) => done.stdout.trim() === 'sha1', () => { sha1 = undefined; return false; });
    return sha1;
  };
  return {
    async hashBytes(bytes) {
      return (await ok(repo, ['hash-object', '-w', '--no-filters', '--stdin'], bytes)).trim();
    },
    async blobId(bytes) {
      // In this process, since every read and write asks and starting git is slow on Windows.
      if (await namesBySha1()) return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      return (await ok(repo, ['hash-object', '--no-filters', '--stdin'], bytes)).trim();
    },
    async hashPaths(absolutePaths) {
      if (absolutePaths.length === 0) return [];
      const args = ['hash-object', '-w', '--no-filters', '--stdin-paths'];
      const ids = (await ok(repo, args, `${absolutePaths.join('\n')}\n`)).split('\n').filter(Boolean);
      if (ids.length !== absolutePaths.length) {
        throw new GitError('exit', args, { stdout: `${ids.length} ids for ${absolutePaths.length} paths` });
      }
      return ids;
    },
    async readBlob(id) {
      // Checked first: anything else could be read by git as an option or a revision expression.
      if (!BLOB_ID.test(id)) return null;
      const exists = await run(repo, ['cat-file', '-e', `${id}^{blob}`]);
      if (exists.code !== 0) return null;
      const done = await run(repo, ['cat-file', 'blob', id]);
      if (done.code !== 0) throw new GitError('exit', ['cat-file', 'blob', id], { exitCode: done.code, stderr: done.stderr });
      return done.raw;
    },
    async head() {
      const args = ['rev-parse', '--verify', '--quiet', 'HEAD'];
      const done = await run(repo, args);
      if (done.code === 0) return done.stdout.trim();
      // --quiet exits 1 with no message for a ref that does not resolve; anything else is a real failure.
      if (done.code === 1 && done.stderr.trim() === '') return null;
      throw new GitError('exit', args, { exitCode: done.code, stderr: done.stderr });
    },
  };
}

/** True when `dir` is inside a git work tree. */
export async function isWorkTree(dir: string): Promise<boolean> {
  try {
    const done = await run(dir, ['rev-parse', '--is-inside-work-tree']);
    return done.code === 0 && done.stdout.trim() === 'true';
  } catch (e) {
    if (e instanceof GitError && e.kind === 'spawn') return false;
    throw e;
  }
}

/** The top folder of the work tree `dir` is in. */
export async function topLevel(dir: string): Promise<string> {
  return (await ok(dir, ['rev-parse', '--show-toplevel'])).trim();
}
