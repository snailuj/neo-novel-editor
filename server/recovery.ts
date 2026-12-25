// Puts the clone back when a pull or a settled merge stops part way: an error from git, a
// killed process, a locked file. While either runs, a marker in the state folder names the
// commit the library stands at and the one it is going to. If HEAD never reached the second,
// each file that differs between the two is put back, so the library is wholly as it was.
//
// A person may have edited a file since a crash, so a file is put back only if it is missing
// or holds what git was moving: either commit's version, or the start of one, which is what
// git leaves when it is stopped while writing in place. Anything else is left, and logged.
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, rm, rmdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { makeSyncDir, writeFileDurable } from './durable.ts';
import type { LibraryRepo } from './history/pathspec.ts';
import { GitError, type Git } from './history/runner.ts';
import type { Log } from './log.ts';

export interface Recovery {
  /** Writes the marker: HEAD now, and the commit the next step takes the library to. Call it before git touches a file. */
  mark(to: string): Promise<void>;
  /** The step is whole. */
  clear(): Promise<void>;
  /** A step was begun and is not known to be whole. */
  pending(): boolean;
  /**
   * Aborts a rebase the step left, puts the files and the index back unless HEAD already moved,
   * and removes the marker. `ended`: git gave its exit code, so none of the step's processes is
   * left. A throw leaves the marker, and the library may be half way: nothing may read or commit it.
   */
  recover(ended: boolean): Promise<{ aborted: boolean }>;
}

export interface RecoveryOptions { git: Git; repo: LibraryRepo; marker: string; log: Log }

interface Step { branch: string; from: string; to: string }
/** A commit's files, through an index of its own: which it has, and which of them the disk does not match. */
interface Side { index: string; has: Set<string>; differs: Set<string> }

/** Nothing the step writes may have changed for this long before its lock is taken for a dead process's: a git can outlive the server that ran it. */
const QUIET_MS = 10_000;
/** A git still at work after this long is reported, and the library stays held. */
const PATIENCE_MS = 120_000;
/** Paths in one command, so the command line stays inside what Windows takes. */
const BATCH = 60;

const split = (stdout: string) => stdout.split('\0').filter(Boolean);
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A rebase is stopped in the clone, so the work tree may hold conflict markers. */
export const rebaseInProgress = async (git: Git, top: string): Promise<boolean> => (await rebaseNotes(git, top)) !== null;

/** The folder where git keeps its notes on a rebase in progress. */
async function rebaseNotes(git: Git, top: string): Promise<string | null> {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    const dir = path.resolve(top, (await git.run(top, ['rev-parse', '--git-path', name])).stdout.trim());
    if (existsSync(dir)) return dir;
  }
  return null;
}

export function createRecovery({ git, repo, marker, log }: RecoveryOptions): Recovery {
  const { top } = repo;
  const scratch = path.join(path.resolve(path.dirname(marker)), 'recover');
  const syncDir = makeSyncDir(log);
  const run = async (args: string[], env: Record<string, string> = {}) => (await git.run(top, args, { timeoutMs: 120_000, env: { GIT_LITERAL_PATHSPECS: '1', ...env } })).stdout;
  /** The command's output, or '' where git answers no with an exit code. */
  const ask = async (args: string[]) => (await run(args).catch((err: unknown) => { if (err instanceof GitError && err.kind === 'exit') return ''; throw err; })).trim();
  const inBatches = async (paths: string[], job: (batch: string[]) => Promise<unknown>) => {
    for (let i = 0; i < paths.length; i += BATCH) await job(paths.slice(i, i + BATCH));
  };
  const onDisk = (p: string) => path.join(top, ...p.split('/'));

  /** The step in the marker; null for the empty one an older server wrote, which only says a rebase is ours. */
  async function read(): Promise<Step | null> {
    const text = await readFile(marker, 'utf8');
    return text.trim() === '' ? null : JSON.parse(text) as Step;
  }

  async function gitPaths(names: string[]): Promise<string[]> {
    return (await run(['rev-parse', ...names.flatMap((name) => ['--git-path', name])])).trim().split('\n').map((p) => path.resolve(top, p));
  }

  /** Waits until no process of the step can still be writing, then removes the locks it left. Only a lock taken after the marker was written can be the step's. */
  async function outlast(step: Step, paths: string[], ended: boolean): Promise<void> {
    const locks = await gitPaths(['index.lock', 'HEAD.lock', `refs/heads/${step.branch}.lock`]);
    const watched = [...locks, ...await gitPaths(['.', 'index', 'HEAD', 'rebase-merge']), ...paths.map(onDisk)];
    const begun = (await stat(marker)).mtimeMs;
    const ours = async () => (await Promise.all(locks.map(async (file) => ((await changedAt(file)) >= begun ? file : '')))).filter(Boolean);
    const start = Date.now();
    let [seen, since] = ['', start];
    while (!ended || (await ours()).length) {
      const times = await Promise.all(watched.map(changedAt));
      if (Date.now() - Math.max(...times) >= QUIET_MS) break;
      if (times.join() !== seen) [seen, since] = [times.join(), Date.now()];
      else if (Date.now() - since >= QUIET_MS) break;
      if (Date.now() - start > PATIENCE_MS) throw new Error('a git process is still changing the clone');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    for (const file of await ours()) {
      await rm(file, { force: true });
      log('warn', 'recovery.lock_removed: git was stopped while it held the lock', { file });
    }
  }

  /** Whether the library should be at `from`: HEAD never moved, or a rebase was stopped after it left the branch and before it noted that it had begun. */
  async function neverArrived({ branch, from }: Step, targets: string[]): Promise<boolean> {
    const head = await ask(['rev-parse', '--verify', '-q', 'HEAD']);
    const detached = await ask(['symbolic-ref', '-q', 'HEAD']) === '';
    if (detached && targets.includes(head) && await ask(['rev-parse', '--verify', '-q', `refs/heads/${branch}`]) === from) {
      await run(['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
      return true;
    }
    return head === from;
  }

  /** Git's own comparison of the disk with a commit, line-ending rules included. */
  async function compare(commit: string): Promise<Side> {
    const index = path.join(scratch, commit);
    const env = { GIT_INDEX_FILE: index };
    await run(['read-tree', commit], env);
    // It exits 1 when a file differs, which is the question.
    await run(['update-index', '-q', '--refresh'], env).catch((err: unknown) => { if (!(err instanceof GitError && err.exitCode === 1)) throw err; });
    return { index, has: new Set(split(await run(['ls-files', '-z'], env))), differs: new Set(split(await run(['diff-files', '--name-only', '-z'], env))) };
  }

  /** The file is cut off part way through what git would write for this commit. */
  async function startOf(side: Side, p: string): Promise<boolean> {
    if (!side.has.has(p)) return false;
    const found = await readFile(onDisk(p));
    await run(['checkout-index', '-f', '-q', `--prefix=${scratch.split(path.sep).join('/')}/whole/`, '--', p], { GIT_INDEX_FILE: side.index });
    const whole = await readFile(path.join(scratch, 'whole', ...p.split('/')));
    return found.length < whole.length && whole.subarray(0, found.length).equals(found);
  }

  /** What is at the path came from git, not from a person. */
  async function gitWrote(sides: Side[], p: string): Promise<boolean> {
    if (sides.some((side) => side.has.has(p) && !side.differs.has(p))) return true;
    for (const side of sides) if (await startOf(side, p)) return true;
    return false;
  }

  async function removeFile(p: string): Promise<void> {
    await unlink(onDisk(p));
    for (let dir = path.dirname(onDisk(p)); dir !== top && dir !== repo.library; dir = path.dirname(dir)) {
      if (!await rmdir(dir).then(() => true, () => false)) return; // it holds something else
    }
  }

  async function putBack(from: string, targets: string[], paths: string[]): Promise<void> {
    let old = await compare(from);
    const others: Side[] = [];
    for (const target of targets) others.push(await compare(target));
    const left: string[] = [];
    const removed: string[] = [];
    for (const p of paths.filter((name) => !old.has.has(name))) {
      if (!await isFile(onDisk(p))) continue;
      if (await gitWrote(others, p)) { await removeFile(p); removed.push(p); } else left.push(p);
    }
    // Looked at again, since on a disk that folds case a removed file may have been the old one's other spelling.
    if (removed.length) old = await compare(from);
    const restored: string[] = [];
    for (const p of paths.filter((name) => old.differs.has(name))) (!await isFile(onDisk(p)) || await gitWrote([old, ...others], p) ? restored : left).push(p);
    await inBatches(restored, (batch) => run(['checkout-index', '-f', '-q', '--', ...batch], { GIT_INDEX_FILE: old.index }));
    const { differs } = await compare(from);
    const stuck = restored.filter((p) => differs.has(p));
    if (stuck.length) throw new Error(`these files could not be put back: ${stuck.slice(0, 10).join(', ')}`);
    const staged = new Set(split(await run(['diff-index', '--cached', '--name-only', '--no-renames', '-z', from])));
    await inBatches(paths.filter((p) => staged.has(p)), (batch) => run(['reset', '-q', '--', ...batch]));
    if (left.length) log('warn', 'recovery.left: files edited since the server stopped are left as they are', { paths: left });
    if (restored.length || removed.length) log('warn', 'recovery.put_back: a pull stopped part way, so the library is as it was before it', { from, restored: restored.length, removed: removed.length });
  }

  async function undo(step: Step, ended: boolean): Promise<boolean> {
    // The pull fetches again after the marker is written, and may have brought a newer commit.
    const targets = [...new Set([step.to, await ask(['rev-parse', '--verify', '-q', 'FETCH_HEAD^{commit}'])])].filter((c) => c !== '' && c !== step.from);
    const paths = new Set<string>();
    for (const target of targets) for (const p of split(await run(['diff', '--no-renames', '--name-only', '-z', step.from, target]))) paths.add(p);
    await outlast(step, [...paths], ended);
    const aborted = await abort(() => makeWay([step.from, ...targets], [...paths]));
    if (await neverArrived(step, targets) && paths.size) {
      await emptyScratch();
      await putBack(step.from, targets, [...paths]);
      await rm(scratch, { recursive: true, force: true });
    }
    return aborted;
  }

  const emptyScratch = async () => { await rm(scratch, { recursive: true, force: true }); await mkdir(scratch, { recursive: true }); };

  /** An abort stopped part way has written back files the index does not know yet, and git will not write over those a second time. */
  async function makeWay(commits: string[], paths: string[]): Promise<void> {
    await emptyScratch();
    const sides: Side[] = [];
    for (const commit of commits) sides.push(await compare(commit));
    const known = new Set(split(await run(['ls-files', '-z'])));
    for (const p of paths) {
      if (known.has(p) || !await isFile(onDisk(p))) continue;
      if (!await gitWrote(sides, p)) throw new Error(`${p} was edited since and is in the way`);
      await removeFile(p);
    }
  }

  async function abort(makeWayFor?: () => Promise<void>): Promise<boolean> {
    const notes = await rebaseNotes(git, top);
    if (notes === null) return false;
    try {
      await run(['rebase', '--abort']).catch(async (err: unknown) => {
        const has = (name: string) => existsSync(path.join(notes, name));
        // Git writes its notes before it touches a file and removes them after the last one, so half of them hold nothing to undo.
        if (!['head-name', 'onto', 'orig-head'].every(has) && !has('autostash')) return rm(notes, { recursive: true });
        if (!makeWayFor) throw err;
        await makeWayFor();
        return run(['rebase', '--abort']);
      });
    } catch (err) {
      throw new Error(`a rebase is in progress and \`git rebase --abort\` failed (${messageOf(err)})`, { cause: err });
    }
    return true;
  }

  const clear = () => rm(marker, { force: true });
  return {
    async mark(to) {
      const branch = await ask(['symbolic-ref', '-q', '--short', 'HEAD']);
      const from = await ask(['rev-parse', '--verify', '-q', 'HEAD']);
      // With no commit yet there is no version to go back to, only a rebase to abort.
      await writeFileDurable(marker, from === '' ? '' : JSON.stringify({ branch, from, to } satisfies Step), syncDir);
    },
    clear,
    pending: () => existsSync(marker),
    async recover(ended) {
      if (!existsSync(marker)) return { aborted: false };
      const step = await read();
      const aborted = step ? await undo(step, ended) : await abort();
      await clear();
      return { aborted };
    },
  };
}

/** When the file last changed, or 0 when there is none. */
const changedAt = (file: string): Promise<number> => stat(file).then((s) => s.mtimeMs, () => 0);
const isFile = (file: string): Promise<boolean> => lstat(file).then((s) => !s.isDirectory(), () => false);
