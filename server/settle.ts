// Settles a pull whose rebase conflicted, with a merge made in git's object store, so no
// conflict marker is ever on disk. The work tree is only touched by the last step, a
// fast-forward to a commit that is already whole. That step can stop part way like any
// checkout; the caller makes it, and undoes it if it does (recovery.ts).
//
// In the clashing lines the server's version wins, as it does between two devices, and the
// rest of what the other machine changed is taken. Its whole version of each clashing file
// is saved under Conflicts/ in the library.
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { Identity } from './history/commit.ts';
import { blobPath, libraryNames, type LibraryRepo } from './history/pathspec.ts';
import { GitError, type Git } from './history/runner.ts';
import { checkPath } from './paths.ts';

export interface SettleOptions {
  git: Git;
  repo: LibraryRepo;
  /** Who the merge commit is by; null takes the clone's git config. */
  author: Identity | null;
  /** The server's state folder, for the scratch index the merged tree is put together in. */
  state: string;
  timeoutMs: number;
  /** Moves HEAD, index and work tree to a commit whose first parent is HEAD, or throws. */
  forward(commit: string): Promise<void>;
}

export interface Settled {
  /** HEAD before, the remote's commit, and the merge of the two (or HEAD again when it held the remote's already). */
  server: string; remote: string; commit: string;
  /** Library paths that clashed, and the copies of the remote's versions. */
  paths: string[]; copies: string[];
}

/** A clash the server leaves to a person. `paths` are the clashing files as git named them, from the clone's top. */
export class Unsettled extends Error {
  readonly paths: string[];
  constructor(why: string, paths: string[] = []) { super(why); this.paths = paths; }
}

/** One file as one side of the merge holds it. */
interface Blob { mode: string; oid: string }
interface Clash { path: string; ours?: Blob; theirs?: Blob }
interface Merge { tree: string; clashes: Clash[]; kinds: string[] }

/** What merge-tree calls the clashes that are settled; any other kind, a new one of a later git included, is not. */
const SETTLED_KINDS = new Set(['Auto-merging', 'CONFLICT (contents)', 'CONFLICT (binary)', 'CONFLICT (modify/delete)', 'CONFLICT (rename/delete)']);

/**
 * Reads `merge-tree --write-tree -z`: the tree, then `<mode> <oid> <stage>\t<path>` for each
 * side of each clashing file, an empty field, and records of a path count, that many paths,
 * the kind and a message for people. A clean merge gives the tree alone.
 */
function parseMerge(stdout: string): Merge {
  const fields = stdout.split('\0');
  const tree = fields[0].trim();
  if (!/^[0-9a-f]{40,64}$/.test(tree)) throw new Unsettled('git merge-tree named no tree');
  const clashes = new Map<string, Clash>();
  let i = 1;
  for (; fields[i]; i += 1) {
    const [, mode, oid, stage, name] = /^(\d+) ([0-9a-f]+) ([123])\t([^]+)$/.exec(fields[i]) ?? [];
    if (!name) throw new Unsettled(`git merge-tree gave a line that is not a file: ${fields[i]}`);
    const clash = clashes.get(name) ?? { path: name };
    if (stage === '2') clash.ours = { mode, oid };
    if (stage === '3') clash.theirs = { mode, oid };
    clashes.set(name, clash);
  }
  const kinds: string[] = [];
  for (i += 1; fields[i]; i += Number(fields[i]) + 3) kinds.push(fields[i + Number(fields[i]) + 1]);
  return { tree, clashes: [...clashes.values()], kinds };
}

/** The longest a part of a copy's name may be in UTF-8, and its whole path on disk in characters: ext4 stops at 255 bytes and Windows at 260 characters. */
const PART_BYTES = 200;
const PATH_CHARS = 250;

function usable(library: string, p: string): boolean {
  try { checkPath(p); } catch { return false; }
  return path.join(library, p).length <= PATH_CHARS && p.split('/').every((part) => Buffer.byteLength(part) <= PART_BYTES);
}

/** As much of the start of `text` as fits, cut between whole characters as a reader sees them. */
function startThatFits(text: string, fits: (start: string) => boolean): string {
  let start = '';
  for (const { segment } of new Intl.Segmenter('en').segment(text)) {
    if (!fits(start + segment)) break;
    start += segment;
  }
  return start.replace(/[. ]+$/, '');
}

/**
 * Where the remote's version of a library file is saved. It depends on nothing but the path
 * and the commit, so the same clash settled twice makes one copy. A name too long for a disk,
 * or refused by checkPath, gives way to a short one with a hash of the path in it.
 */
export function copyPath(library: string, rel: string, remote: string): string {
  const { dir, name, ext } = path.posix.parse(rel);
  const from = `(from GitHub ${remote.slice(0, 7)})`;
  const full = path.posix.join('Conflicts', dir, `${name} ${from}${ext}`);
  if (usable(library, full)) return full;
  const hash = createHash('sha256').update(rel).digest('hex').slice(0, 8);
  // What follows a dot in the middle of a long title is no file type.
  const type = ext.length <= 10 ? ext : '';
  const short = (start: string) => `Conflicts/${start}${start && ' '}${hash} ${from}${type}`;
  const cut = short(startThatFits(name, (start) => usable(library, short(start))));
  if (!usable(library, cut)) throw new Error(`${rel} gives no name a disk would take`);
  return cut;
}

/** A path from the clone's top as a library path, or undefined when it is outside the library: the only place that tells. */
const inLibrary = (repo: LibraryRepo, name: string): string | undefined => libraryNames(repo, [name])[0];

/** Throws Unsettled unless every clash is one the rule covers: ordinary files of the library, changed or deleted. */
function assertSettleable({ clashes, kinds }: Merge, repo: LibraryRepo): void {
  const paths = clashes.map((c) => c.path);
  const other = kinds.find((kind) => !SETTLED_KINDS.has(kind));
  if (other !== undefined) throw new Unsettled(`git calls it ${other}`, paths);
  const outside = paths.find((p) => inLibrary(repo, p) === undefined);
  if (outside !== undefined) throw new Unsettled(`${outside} is outside the library`, paths);
  const special = clashes.find((c) => [c.ours, c.theirs].some((side) => side && !side.mode.startsWith('100')));
  if (special) throw new Unsettled(`${special.path} is not an ordinary file`, paths);
}

const bothChanged = (clash: Clash): clash is Required<Clash> => clash.ours !== undefined && clash.theirs !== undefined;

/** Merges the commit the last fetch brought into HEAD, and moves HEAD, index and work tree to the result. Call it inside the tree's hold. */
export async function settle({ git, repo, author, state, timeoutMs, forward }: SettleOptions): Promise<Settled> {
  const run = async (args: string[], env: Record<string, string> = {}) => (await git.run(repo.top, args, { timeoutMs, env })).stdout;
  const [server, remote] = (await run(['rev-parse', 'HEAD^{commit}', 'FETCH_HEAD^{commit}'])).trim().split('\n');
  // A merge finished by hand holds the remote's commits already, so it only has to be pushed.
  if ((await run(['rev-list', '-n1', remote, `^${server}`])).trim() === '') return { server, remote, commit: server, paths: [], copies: [] };

  const merge = async (options: string[]): Promise<Merge> => {
    try {
      // Git would ask whether a note added to a folder the other side renamed should move too; it stays where it was made.
      return parseMerge(await run(['-c', 'merge.directoryRenames=false', 'merge-tree', '--write-tree', '-z', ...options, server, remote]));
    } catch (err) {
      if (!(err instanceof GitError && err.kind === 'exit')) throw err;
      // 1 is a merge with clashes. Anything else is no merge: git before 2.38 has no --write-tree, and before 2.43 no -X.
      if (err.exitCode !== 1) throw new Unsettled(err.message);
      return parseMerge(err.stdout);
    }
  };
  const plain = await merge([]);
  assertSettleable(plain, repo);
  let { tree } = plain;
  const clashes = plain.clashes.filter(bothChanged);
  const copies: string[] = [];
  if (clashes.length) {
    const merged = await merge(['-X', 'ours']);
    // Text put together hunk by hunk may not parse as JSON, and a merge driver knows nothing
    // of -X and leaves its markers: such a file is the server's, whole.
    const marked = new Set(merged.clashes.filter(bothChanged).map((c) => c.path));
    const files = clashes.filter((c) => marked.has(c.path) || /\.json$/i.test(c.path)).map((c) => ({ ...c.ours, at: c.path }));
    for (const c of clashes) {
      try {
        copies.push(copyPath(repo.library, inLibrary(repo, c.path)!, remote));
      } catch (err) {
        throw new Unsettled(`its copy has no usable name: ${err instanceof Error ? err.message : String(err)}`, clashes.map((x) => x.path));
      }
      files.push({ ...c.theirs, at: blobPath(repo, copies.at(-1)!) });
    }
    tree = await withFiles(run, merged.tree, files, path.resolve(state, 'settle-index'));
  }
  const paths = plain.clashes.map((c) => inLibrary(repo, c.path)!);
  const subject = paths.length ? `Merge with the remote: ${paths.length} ${paths.length === 1 ? 'file' : 'files'} clashed` : 'Merge with the remote';
  const by: Record<string, string> = author ? {
    GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email,
  } : {};
  const commit = (await run(['-c', 'user.useConfigOnly=true', 'commit-tree', tree, '-p', server, '-p', remote, '-m', subject], by)).trim();
  await forward(commit);
  return { server, remote, commit, paths, copies };
}

/** `tree` with `files` put into it, through an index of its own: the clone's index is never touched. */
async function withFiles(run: (args: string[], env: Record<string, string>) => Promise<string>, tree: string, files: (Blob & { at: string })[], index: string): Promise<string> {
  // A crash while git wrote it may have left a lock, which would stop every later settling.
  const clear = async () => { for (const file of [index, `${index}.lock`]) await rm(file, { force: true }); };
  const env = { GIT_INDEX_FILE: index };
  await clear();
  try {
    await run(['read-tree', tree], env);
    for (const { mode, oid, at } of files) await run(['update-index', '--add', '--cacheinfo', `${mode},${oid},${at}`], env);
    return (await run(['write-tree'], env)).trim();
  } finally {
    await clear();
  }
}
