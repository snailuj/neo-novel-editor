// Puts the clone back when the step that writes the library's files stops part way: an error
// from git, a killed process, a locked file. While it runs, a marker in the state folder names
// the commit the library stands at and the one it is going to. If HEAD never reached the
// second, each file that differs between the two is put back, so the library is as it was.
//
// A person may have edited a file since a crash, so a file is put back only if it is missing
// or holds what git was moving: either commit's version, or the start of one, which is what
// git leaves when it is stopped while writing in place. Anything else is left, and logged.
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, rm, rmdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { makeSyncDir, whileLocked, writeFileDurable } from './durable.ts';
import { Discreet } from './errors.ts';
import { stoppedOperation } from './history/commit.ts';
import { linkAbove } from './history/links.ts';
import type { LibraryRepo } from './history/pathspec.ts';
import { GitError, type Git } from './history/runner.ts';
import type { Log } from './log.ts';
import { foldKey } from './paths.ts';

export type Recovery = ReturnType<typeof createRecovery>;
export interface RecoveryOptions { git: Git; repo: LibraryRepo; marker: string; log: Log }

interface Step { from: string; to: string }
/** A commit's files, through an index of its own: which it has, and which of them the disk does not match. */
interface Side { index: string; has: Set<string>; differs: Set<string> }

/** Nothing the step writes may have changed for this long before its lock is taken for a dead process's: a git can outlive the server that ran it. */
const QUIET_MS = 10_000;
/** A git still at work after this long is reported, and the library stays held. */
const PATIENCE_MS = 120_000;
/** What git calls a tree with nothing in it: where a clone with no commit yet stands. */
const NOTHING = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/** Paths in one command, so the command line stays inside what Windows takes. */
const BATCH = 60;

const split = (stdout: string) => stdout.split('\0').filter(Boolean);

export function createRecovery({ git, repo, marker, log }: RecoveryOptions) {
  const { top } = repo;
  const scratch = path.join(path.resolve(path.dirname(marker)), 'recover');
  const syncDir = makeSyncDir(log);
  const run = async (args: string[], env: Record<string, string> = {}) => (await git.run(top, args, { timeoutMs: 120_000, env: { GIT_LITERAL_PATHSPECS: '1', ...env } })).stdout;
  /** The command's output, or '' where git answers no with an exit code. */
  const ask = async (args: string[]) => (await run(args).catch((err: unknown) => { if (err instanceof GitError && err.kind === 'exit') return ''; throw err; })).trim();
  const onDisk = (p: string) => path.join(top, ...p.split('/'));

  const at = async () => await ask(['rev-parse', '--verify', '-q', 'HEAD']) || NOTHING;

  /** Waits until no process of the step can still be writing, then removes the locks it left. Only a lock taken after the marker was written can be the step's. */
  async function outlast(paths: string[], ended: boolean): Promise<void> {
    const names = ['index', 'HEAD', 'ORIG_HEAD', await ask(['symbolic-ref', '-q', 'HEAD'])].filter(Boolean);
    const inGit = (await run(['rev-parse', ...['.', ...names, ...names.map((name) => `${name}.lock`)].flatMap((name) => ['--git-path', name])])).trim().split('\n').map((p) => path.resolve(top, p));
    const locks = inGit.slice(-names.length);
    const watched = [...inGit, ...paths.map(onDisk)];
    const begun = (await stat(marker)).mtimeMs;
    const ours = async () => (await Promise.all(locks.map(async (file) => ((await changedAt(file)) >= begun ? file : '')))).filter(Boolean);
    const busy = async () => !ended || (await ours()).length > 0;
    const start = Date.now();
    while (await busy()) {
      // A date still to come is not the step's writing.
      const times = (await Promise.all(watched.map(changedAt))).filter((ms) => ms <= Date.now());
      if (Date.now() - Math.max(...times) >= QUIET_MS) break;
      if (Date.now() - start > PATIENCE_MS) throw new Error('a git process is still changing the clone');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    for (const file of await ours()) {
      await rm(file, { force: true });
      log('warn', 'recovery.lock_removed: git was stopped while it held the lock', { file });
    }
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
    if (!side.has.has(p) || !(await lstat(onDisk(p))).isFile()) return false;
    const found = await readFile(onDisk(p));
    await run(['checkout-index', '-f', '-q', `--prefix=${scratch.split(path.sep).join('/')}/whole/`, '--', p], { GIT_INDEX_FILE: side.index });
    const whole = await readFile(path.join(scratch, 'whole', ...p.split('/')));
    return found.length < whole.length && whole.subarray(0, found.length).equals(found);
  }

  /** What is at the path came from git, not from a person. */
  async function gitWrote(p: string, ...sides: Side[]): Promise<boolean> {
    if (sides.some((side) => side.has.has(p) && !side.differs.has(p))) return true;
    for (const side of sides) if (await startOf(side, p)) return true;
    return false;
  }

  /** Beyond a link that took a folder's place, nothing is git's: the file there is read, removed and put back by no one here. */
  const beyondLink = (p: string) => linkAbove(top, p) !== null;
  const fileHere = async (p: string) => !beyondLink(p) && await isFile(onDisk(p));
  const mayRestore = async (p: string, ...sides: Side[]) => !beyondLink(p) && (!await isFile(onDisk(p)) || await gitWrote(p, ...sides));

  async function removeFile(p: string): Promise<void> {
    await unlink(onDisk(p));
    for (let dir = path.dirname(onDisk(p)); dir !== top && dir !== repo.library; dir = path.dirname(dir)) {
      if (!await rmdir(dir).then(() => true, () => false)) return; // it holds something else
    }
  }

  async function putBack({ from, to }: Step, paths: string[]): Promise<void> {
    await mkdir(scratch, { recursive: true });
    let old = await compare(from);
    // Moved away for a minute, say. Made again with these files alone, it would read as every other page deleted.
    if (!existsSync(repo.library) && [...old.has].some((p) => p.startsWith(repo.prefix) && !paths.includes(p))) throw new Error('the library folder is not there');
    const next = await compare(to);
    const left: string[] = [];
    const removed: string[] = [];
    for (const p of paths.filter((name) => !old.has.has(name))) {
      if (!await fileHere(p)) continue;
      if (await gitWrote(p, next)) { await removeFile(p); removed.push(p); } else left.push(p);
    }
    // Looked at again, since on a disk that folds case a removed file may have been the old one's other spelling.
    if (removed.length) old = await compare(from);
    const restored: string[] = [];
    for (const p of paths.filter((name) => old.differs.has(name))) (await mayRestore(p, old, next) ? restored : left).push(p);
    for (let i = 0; i < restored.length; i += BATCH) await run(['checkout-index', '-f', '-q', '--', ...restored.slice(i, i + BATCH)], { GIT_INDEX_FILE: old.index });
    // Only the step's own files: a person may have staged others. An index that never moved is not written, so another git's lock does no harm.
    const step = new Set(paths);
    const staged = split(await run(['diff-index', '--cached', '--name-only', '-z', from])).filter((p) => step.has(p));
    for (let i = 0; i < staged.length; i += BATCH) await run(['reset', '-q', '--', ...staged.slice(i, i + BATCH)]);
    if (left.length) log('warn', 'recovery.left: files edited since the server stopped, or that a link now leads to, are left as they are', { paths: left });
    if (restored.length || removed.length) log('warn', 'recovery.put_back: a sync stopped part way, so the library is as it was before it', { from, restored: restored.length, removed: removed.length });
  }

  /** The step the marker names. Null when it is not this clone's, or an older server's: that one is empty, and only said that a rebase, no longer there, was its own. */
  async function begun(): Promise<Step | null> {
    const text = await readFile(marker, 'utf8');
    if (text.trim() === '') return null;
    const unclear = (cause?: unknown) => new Discreet('what the server wrote down of it cannot be read; its log names the file', `${path.resolve(marker)} does not say what was begun; if the clone is in order, delete that file`, { cause });
    let step: Partial<Step> | null;
    try { step = JSON.parse(text) as Partial<Step> | null; } catch (err) { throw unclear(err); }
    if (typeof step?.from !== 'string' || typeof step.to !== 'string') throw unclear();
    const { from, to } = step;
    const ours = await ask(['cat-file', '-t', from]);
    if (ours && await ask(['cat-file', '-t', to])) return { from, to };
    if (ours) throw unclear();
    log('warn', 'recovery.marker_dropped: it names commits this clone does not have, so it was written for another', { from, to });
    return null;
  }

  async function undo(step: Step, ended: boolean): Promise<boolean> {
    const paths = split(await run(['diff', '--no-renames', '--name-only', '-z', step.from, step.to]));
    if (!written) await outlast(paths, ended);
    // Git moves HEAD last, so once it holds the new commit every file is written. A HEAD that a
    // person moved elsewhere since says nothing of the files: they go back to what it holds.
    const head = await at();
    if (head !== step.from && !await run(['rev-list', '-n1', step.to, `^${head}`])) return true;
    await rm(scratch, { recursive: true, force: true });
    await putBack({ from: head, to: step.to }, paths);
    await rm(scratch, { recursive: true, force: true });
    return false;
  }

  /** The step under the marker wrote all it will, and only waits for a file to be let go of: a lock taken since is a person's. */
  let written = false;
  const clear = () => rm(marker, { force: true });

  /**
   * Ends a step whose commit HEAD holds. Git only warns of a deleted file it could not remove, as
   * on Windows while a program holds it open, and the next commit would bring it back: such a file
   * goes now, unless a person has written in it. Answers those still held, which keep the marker.
   */
  async function finish(): Promise<string[]> {
    const { from, to } = (await begun())!;
    const paths = split(await run(['diff', '--no-renames', '--diff-filter=D', '--name-only', '-z', from, to]));
    const dates = new Map(await Promise.all(paths.map(async (p) => [p, await changedAt(onDisk(p))] as const)));
    const held: string[] = [];
    if ([...dates.values()].some(Boolean)) {
      await mkdir(scratch, { recursive: true });
      const old = await compare(from);
      // On a disk that folds case the old name of a renamed file finds the new one.
      const kept = new Set(split(await run(['ls-tree', '-r', '-z', '--name-only', 'HEAD'])).map(foldKey));
      for (const p of paths.filter((name) => dates.get(name) && !old.differs.has(name) && !kept.has(foldKey(name)))) {
        await whileLocked(async () => { if (!beyondLink(p) && await changedAt(onDisk(p)) === dates.get(p)) await removeFile(p); }).catch(() => held.push(p));
      }
      await rm(scratch, { recursive: true, force: true });
    }
    written = held.length > 0;
    if (written) log('warn', 'recovery.held: files deleted by the sync cannot be removed yet', { paths: held });
    else await clear();
    return held;
  }

  return {
    /** Writes the marker. Call it before git touches a file, and `finish` once it has written them all. */
    mark: async (to: string) => { written = false; await writeFileDurable(marker, JSON.stringify({ from: await at(), to } satisfies Step), syncDir); },
    finish,
    /** A step was begun and is not known to be whole. */
    pending: () => existsSync(marker),
    /**
     * Puts the files and the index back and answers false, or true when HEAD already moved and `finish` is due. `ended`:
     * git gave its exit code, so no process of the step is left. A throw leaves the marker, and
     * the library may be half way: nothing may read or commit it.
     */
    async recover(ended: boolean): Promise<boolean> {
      if (!existsSync(marker)) return false;
      try {
        // What it left may be conflict markers, and a reset of the index would lose that it is stopped.
        const operation = stoppedOperation(top);
        if (operation) throw new Error(`a ${operation} is in progress; finish or abort it`);
        const step = await begun();
        const whole = step !== null && await undo(step, ended);
        if (!whole) await clear();
        return whole;
      } catch (err) {
        throw new Error(`a sync stopped part way in ${top} and could not be undone (${err instanceof Error ? err.message : String(err)}); the next cycle or start tries again`, { cause: err });
      }
    },
  };
}

/** When the file last changed, or 0 when there is none. */
const changedAt = (file: string): Promise<number> => stat(file).then((s) => s.mtimeMs, () => 0);
const isFile = (file: string): Promise<boolean> => lstat(file).then((s) => !s.isDirectory(), () => false);
