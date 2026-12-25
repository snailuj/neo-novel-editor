// Merges the remote's commit with the server's in git's object store, so no file is touched
// and no conflict marker is ever on disk. The caller moves the clone to the merge (sync.ts).
//
// In the clashing lines the server's version wins, as it does between two devices, and the
// rest of what the other machine changed is taken. Its whole version of each clashing file
// is saved under Conflicts/ in the library.
//
// A file the server does not serve may clash too, once someone commits it in the server's own
// clone. Nothing on a device would say so, so it must not hold the sync up: the server's version
// stays, whole, since such a file can be a script or a list that lines of both would break. The
// other version is saved whole in a folder that no list can name (ASIDE), so no device gets it.
// The one such clash a device can make itself is in a page another machine moved out of the served
// folders: there its words stay on the devices, in Conflicts/, and the moved file is as it was moved.
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { listedPath, refuseLinks } from './clone-files.ts';
import { identityEnv, type Identity } from './history/commit.ts';
import { blobPath, type LibraryRepo } from './history/pathspec.ts';
import { GitError, type Git } from './history/runner.ts';
import { checkPath } from './paths.ts';
import { renamesIn, settleRenames, withoutRenames, type Pair, type Renames } from './settle-renames.ts';

export interface SettleOptions {
  git: Git;
  repo: LibraryRepo;
  /** Who the merge commit is by; null takes the clone's git config. */
  author: Identity | null;
  timeoutMs: number;
  /** The two commits to merge; neither holds the other. */
  server: string; remote: string;
}

export interface Settled {
  server: string | null; remote: string; commit: string;
  /** Library paths that clashed, and the copies of the remote's versions. */
  paths: string[]; copies: string[];
  /** Files the server does not serve that clashed, and the copies, from the clone's top. */
  unserved: { paths: string[]; copies: string[] };
  /** Library paths of the copies of pages that clashed as the remote moved them to where the server serves nothing. */
  moved: string[];
  /** Files that both sides renamed, from the clone's top. */
  renames: Pair[];
}

/** A clash the server leaves to a person. `paths` are the clashing files as git named them, from the clone's top. */
export class Unsettled extends Error {
  readonly paths: string[];
  constructor(why: string, paths: string[] = []) { super(why); this.paths = paths; }
}

/** One file as one side of the merge holds it. */
export interface Blob { mode: string; oid: string }
/** A file to put in a tree, from the clone's top. */
export type Placed = Blob & { at: string };
export interface Clash { path: string; base?: Blob; ours?: Blob; theirs?: Blob }
export interface Merge { tree: string; clashes: Clash[]; kinds: { kind: string; paths: string[] }[] }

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
    if (stage === '1') clash.base = { mode, oid };
    if (stage === '2') clash.ours = { mode, oid };
    if (stage === '3') clash.theirs = { mode, oid };
    clashes.set(name, clash);
  }
  const kinds: Merge['kinds'] = [];
  for (i += 1; /^\d+$/.test(fields[i] ?? ''); i += Number(fields[i]) + 3) {
    const end = i + Number(fields[i]) + 1;
    kinds.push({ kind: fields[end], paths: fields.slice(i + 1, end) });
  }
  // Git ends with advice for a person when a repository inside the clone clashes.
  if (fields[i] && !fields[i].startsWith('Recursive merging with submodules')) throw new Unsettled('git merge-tree gave a record that names no files');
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

/** Where the remote's version of a file the server does not serve is saved, at the clone's top. A list takes no name that starts with `_`. */
export const ASIDE = '_conflicts';
export const ASIDE_EXT = '.clash';

/**
 * Where the remote's version of a file is saved. It depends on nothing but the path and the
 * commit, so the same clash settled twice makes one copy, and a later one of the same file
 * another. A name too long for a disk, or refused by checkPath, gives way to a short one with a
 * hash of the path in it, and the ending `short`. `base` is the folder on disk that the answer is relative to.
 */
function placeFor(base: string, folder: string, file: string, { dir, name, ext, short: end = ext }: { dir: string; name: string; ext: string; short?: string }, remote: string, what = 'from'): string {
  const from = `(${what} GitHub ${remote.slice(0, 7)})`;
  const full = path.posix.join(folder, dir, `${name} ${from}${ext}`);
  if (usable(base, full)) return full;
  const hash = createHash('sha256').update(file).digest('hex').slice(0, 8);
  const short = (start: string) => `${folder}/${start}${start && ' '}${hash} ${from}${end}`;
  const cut = short(startThatFits(name, (start) => usable(base, short(start))));
  if (!usable(base, cut)) throw new Unsettled(`${file} gives no name a disk would take`, [file]);
  return cut;
}

/** For a library file: a page like any other, in Conflicts/. `what` says how the commit comes into it. */
export function copyPath(library: string, rel: string, remote: string, what?: string): string {
  const { dir, name, ext } = path.posix.parse(rel);
  // What follows a dot in the middle of a long title is no file type.
  return placeFor(library, 'Conflicts', rel, { dir, name, ext, short: ext.length <= 10 ? ext : '' }, remote, what);
}

/** For a file the server does not serve, from the clone's top. Its ending keeps it from being read as a note, run as a script, or taken for a line of a log. */
function asidePath(top: string, file: string, remote: string): string {
  const { dir, base } = path.posix.parse(file);
  return placeFor(top, ASIDE, file, { dir, name: base, ext: ASIDE_EXT }, remote);
}

/**
 * Throws Unsettled unless every clash is one the rule covers: served files that are ordinary and
 * were changed or deleted, and unserved files of any kind but another repository. A copy of an
 * unserved file in Conflicts/ would give its words to every device, so the two are kept apart.
 */
function assertSettleable({ clashes, kinds }: Merge, repo: LibraryRepo, { pairs, taken }: Renames): void {
  const paths = clashes.map((c) => c.path);
  const served = (p: string) => listedPath(repo, p) !== undefined;
  const settled = new Set([...taken, ...pairs.map((pair) => pair.from)]);
  const other = kinds.find(({ kind, paths: about }) => !SETTLED_KINDS.has(kind) && !about.some((p) => settled.has(p)) && (!about.length || about.some(served)));
  if (other) throw new Unsettled(`git calls it ${other.kind}`, paths);
  const special = clashes.find((c) => [c.ours, c.theirs].some((side) => side && (served(c.path) ? !side.mode.startsWith('100') : side.mode === '160000')));
  if (special) throw new Unsettled(`${special.path} is not an ordinary file`, paths);
}

const bothChanged = (clash: Clash): clash is Required<Clash> => clash.ours !== undefined && clash.theirs !== undefined;

/** Makes the commit that merges `remote` into `server`, which must be HEAD, and moves nothing. */
export async function settle({ git, repo, author, timeoutMs, server, remote }: SettleOptions): Promise<Settled> {
  const run = async (args: string[], env: Record<string, string> = {}) => (await git.run(repo.top, args, { timeoutMs, env })).stdout;
  const merge = async (options: string[]): Promise<Merge> => {
    try {
      // Git would ask whether a note added to a folder the other side renamed should move too; it stays where it was made.
      return parseMerge(await run(['-c', 'merge.directoryRenames=false', 'merge-tree', '--write-tree', '-z', ...options, server, remote]));
    } catch (err) {
      if (!(err instanceof GitError && err.kind === 'exit')) throw err;
      // 1 is a merge with clashes. Anything else is no merge: the two histories share no commit, for one.
      if (err.exitCode !== 1) throw new Unsettled(err.message);
      return parseMerge(err.stdout);
    }
  };
  /** The files at `paths` in a commit, or all of them for none. What merge-tree gives for a file that both renamed is its own mix of the two. */
  const heldBy = async (commit: string, paths: string[]) => new Map((await run(['ls-tree', '-z', ...(paths.length ? [] : ['-r']), commit, '--', ...paths], { GIT_LITERAL_PATHSPECS: '1' })).split('\0').filter(Boolean).map((entry) => {
    const [about, name] = [entry.slice(0, entry.indexOf('\t')), entry.slice(entry.indexOf('\t') + 1)];
    const [mode, type, oid] = about.split(' ');
    return [name, type === 'blob' ? { mode, oid } : undefined] as const;
  }));
  /** The served page whose words the server has in a file that the remote moved: git names only where it went. */
  const pageMoved = async ({ ours }: Clash): Promise<string | undefined> => {
    const names = [...await heldBy(server, [])].filter(([name, blob]) => blob?.oid === ours?.oid && listedPath(repo, name) !== undefined).map(([name]) => name);
    const still = names.length ? await heldBy(remote, names) : undefined;
    return names.find((name) => !still!.has(name));
  };
  /** Unserved clashes with each side's version whole, and the served page that the remote moved there, if it is one. */
  const whole = async (clashes: Clash[]) => {
    if (!clashes.length) return [];
    const names = clashes.map((c) => c.path);
    const [here, there] = [await heldBy(server, names), await heldBy(remote, names)];
    return Promise.all(clashes.map(async (clash) => {
      const { path: at, ours, theirs } = clash;
      const page = ours && !here.has(at) ? await pageMoved(clash) : undefined;
      return { at, page, mine: ours && (here.get(at) ?? ours), other: theirs && (there.get(at) ?? theirs) };
    }));
  };
  /** copyPath for the page that git calls `name`, which is how a clash left to a person names it. */
  const copyOf = (name: string, what?: string): string => {
    try {
      return copyPath(repo.library, listedPath(repo, name)!, remote, what);
    } catch (err) {
      throw err instanceof Unsettled ? new Unsettled(err.message, [name]) : err;
    }
  };
  /** Settles them: the server's version in its place, or the remote's where the server has none or its words are a page's. */
  const setAside = async (clashes: Clash[]) => {
    const files: Placed[] = [];
    const copies: string[] = [];
    const moved: string[] = [];
    for (const { at, page, mine, other } of await whole(clashes)) {
      const stays = page ? other ?? mine : mine ?? other;
      if (stays) files.push({ ...stays, at });
      if (mine && page) {
        moved.push(copyOf(page, 'moved on'));
        files.push({ ...mine, at: blobPath(repo, moved.at(-1)!) });
      } else if (mine && other) {
        copies.push(asidePath(repo.top, at, remote));
        // Never a link or a program, whatever the file is.
        files.push({ oid: other.oid, mode: '100644', at: copies.at(-1)! });
      }
    }
    return { files, copies, moved };
  };
  const plain = await merge([]);
  const isServed = (name: string) => listedPath(repo, name) !== undefined;
  const renames = renamesIn(plain, isServed);
  assertSettleable(plain, repo, renames);
  const names = [...renames.taken, ...renames.pairs.flatMap((pair) => [pair.here, pair.there])];
  const [here, there] = names.length ? [await heldBy(server, names), await heldBy(remote, names)] : [new Map(), new Map()];
  const renamed = await settleRenames(renames, plain.clashes, {
    run, served: isServed, here, there,
    copyOf: (name) => (isServed(name) ? blobPath(repo, copyOf(name)) : asidePath(repo.top, name, remote)),
    movedOf: (name) => blobPath(repo, copyOf(name, 'moved on')),
  });
  let { tree } = plain;
  const rest = withoutRenames(plain.clashes, renames, here, there);
  const served = rest.filter((c) => isServed(c.path));
  const others = rest.filter((c) => !served.includes(c));
  const clashes = served.filter(bothChanged);
  const copies: string[] = [];
  const aside = await setAside(others);
  if (clashes.length || others.length || names.length) {
    const merged = await merge(['-X', 'ours']);
    // Text put together hunk by hunk may not parse as JSON, and a merge driver knows nothing
    // of -X and leaves its markers: such a file is the server's, whole.
    const marked = new Set(merged.clashes.filter(bothChanged).map((c) => c.path));
    const files: Placed[] = clashes.filter((c) => marked.has(c.path) || /\.json$/i.test(c.path)).map((c) => ({ ...c.ours, at: c.path }));
    for (const c of clashes) {
      copies.push(copyOf(c.path));
      files.push({ ...c.theirs, at: blobPath(repo, copies.at(-1)!) });
    }
    // No link is excused here: one that git keeps has the place in the tree too.
    refuseLinks(repo, [...[...copies, ...aside.moved].map((p) => blobPath(repo, p)), ...aside.copies, ...renamed.copies, ...renamed.moved]);
    tree = await withFiles(run, merged.tree, [...files, ...aside.files, ...renamed.files], renamed.gone);
  }
  /** The library paths of the listed ones among `more`, after `first`, each once; and the rest, from the clone's top. */
  const listed = (first: string[], more: string[]) => [...new Set([...first, ...more.filter(isServed).map((p) => listedPath(repo, p)!)])];
  const unlisted = (first: string[], more: string[]) => [...new Set([...first, ...more.filter((p) => !isServed(p))])];
  const paths = listed(served.map((c) => listedPath(repo, c.path)!), renamed.clashed);
  const unserved = { paths: unlisted(others.map((c) => c.path), renamed.clashed), copies: unlisted(aside.copies, renamed.copies) };
  const count = paths.length + unserved.paths.length;
  const subject = count ? `Merge with the remote: ${count} ${count === 1 ? 'file' : 'files'} clashed` : 'Merge with the remote';
  const commit = (await run(['-c', 'user.useConfigOnly=true', 'commit-tree', tree, '-p', server, '-p', remote, '-m', subject], identityEnv('author', { author }))).trim();
  return { server, remote, commit, paths, copies: listed(copies, renamed.copies), unserved, moved: listed(aside.moved, renamed.moved), renames: renames.pairs };
}

/** `tree` with `files` put into it, the last of two at one place, and `gone` taken out, through an index of its own: the clone's index is never touched. */
async function withFiles(run: (args: string[], env: Record<string, string>) => Promise<string>, tree: string, files: Placed[], gone: string[]): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'neo-index-'));
  const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
  try {
    await run(['read-tree', tree], env);
    for (const name of gone) await run(['update-index', '--force-remove', '--', name], env);
    for (const { mode, oid, at } of files) await run(['update-index', '--add', '--cacheinfo', `${mode},${oid},${at}`], env);
    return (await run(['write-tree'], env)).trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
