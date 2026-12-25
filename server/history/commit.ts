// One commit of everything that changed in the library, under the identity of whoever
// applied it. The author's identity comes from git config (or the plugin settings);
// user.useConfigOnly stops git guessing one from the machine's name when there is
// none. The librarian's is set through the environment, which outranks any config.
// Between staging and committing, the gate (gate.ts) judges what was staged: a librarian
// edit with a finding is refused, and any other commit goes ahead with its findings logged.
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { linkOn } from '../folders.ts';
import type { Gate } from './gate.ts';
import { commitSpecs, excludeSpec, IGNORED, ignoreSpecs, isPart, libraryNames, literalSpec, logLeftOut, toRepo, type LibraryRepo, type RepoLike } from './pathspec.ts';
import type { Git, GitLog } from './runner.ts';

export interface Identity {
  name: string;
  email: string;
}

export type Who = 'author' | 'librarian';

export type Reason =
  | 'start'
  | 'idle'
  | 'chapter-switch'
  | 'book-close'
  | 'close'
  | 'recovered'
  | 'sync'
  | 'librarian-before'
  | 'librarian-after'
  | 'import-author'
  | 'import'
  | 'page-before'
  | 'page-rename';

/** The librarian's subjects start `librarian:`, and no other does: hoard tells whose lines a commit wrote by it. */
export const SUBJECTS: Record<Reason, string> = {
  start: 'Library history starts',
  idle: 'Writing, after a pause',
  'chapter-switch': 'Writing, on moving to another chapter',
  'book-close': 'Writing, on closing the book',
  close: 'Writing, on quitting NEO',
  recovered: 'Writing found uncommitted at start',
  sync: 'Writing, before a sync with the remote',
  'librarian-before': 'Writing, before a librarian edit',
  'librarian-after': 'librarian: edit',
  'import-author': 'Pages imported to the wiki: quotations and code, as the author\'s',
  import: 'librarian: pages imported to the wiki',
  'page-before': 'Writing, before a page rename',
  'page-rename': 'Page renamed, and the links to it rewritten',
};

// Whose commit each reason is: the librarian's own changes are theirs, all else the author's.
const LIBRARIANS: ReadonlySet<Reason> = new Set(['librarian-after', 'import']);
export const whoFor = (reason: Reason): Who => (LIBRARIANS.has(reason) ? 'librarian' : 'author');

export interface CommitOptions {
  who: Who;
  reason: Reason;
  librarian: Identity;
  /** The author's identity from the plugin settings; git config's when absent. */
  author?: Identity | null;
  /** Only these paths, relative to the library; everything else waits for the next commit. */
  paths?: readonly string[];
  /** Judges the staged files; none, and nothing is judged. */
  gate?: Pick<Gate, 'held' | 'judge'>;
  /** Paths (library-relative) kept out of this commit, as the gate's held paths are. */
  exclude?: readonly string[];
  /** Trailer lines (`Neo-Device: tablet`) added under Neo-Checkpoint, in the order given. */
  trailers?: readonly string[];
  log?: GitLog;
}

export interface Committed {
  commit: string;
  files: number;
  /** Books holding a repository of their own, kept out of this commit. */
  leftOut: string[];
}

/**
 * Book folders with their own .git (upstream's per-book version history makes them).
 * Staged from the library they would become embedded repositories, and their words
 * would leave the library's history, so they are kept out.
 */
export function booksWithOwnRepo(library: string): string[] {
  return readdirSync(library, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('book-') && existsSync(path.join(library, d.name, '.git')))
    .map((d) => d.name)
    .sort();
}

function identityEnv(who: Who, options: CommitOptions): Record<string, string> {
  const id = who === 'librarian' ? options.librarian : options.author;
  if (!id) return {};
  return {
    GIT_AUTHOR_NAME: id.name,
    GIT_AUTHOR_EMAIL: id.email,
    GIT_COMMITTER_NAME: id.name,
    GIT_COMMITTER_EMAIL: id.email,
  };
}

/** What git keeps in its folder while an operation that writes a commit is stopped, or made and not yet committed. */
const UNCOMMITTED = [['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']] as const;
/** A rebase comes first: it goes on after a cherry-pick made while it is stopped. */
const STOPPED = [['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ...UNCOMMITTED] as const;
type Operation = (typeof STOPPED)[number][1];

/** Read from disk, so it runs no git. A state that cannot be read throws: it never counts as none. */
function find(top: string, states: readonly (readonly [string, Operation])[]): Operation | undefined {
  const dotGit = path.join(top, '.git');
  // in a linked work tree .git is a file that names the folder
  const linked = statSync(dotGit, { throwIfNoEntry: false })?.isFile();
  const dir = linked ? path.resolve(top, readFileSync(dotGit, 'utf8').replace(/^gitdir:/, '').trim()) : dotGit;
  return states.find(([name]) => statSync(path.join(dir, name), { throwIfNoEntry: false }) !== undefined)?.[1];
}

/** The rebase, merge, cherry-pick or revert that is stopped in a work tree, whose files may hold conflict markers until it ends. */
export const stoppedOperation = (top: string): Operation | undefined => find(top, STOPPED);

/**
 * Whether the commit must take all that is staged: git commits a merge or a cherry-pick whole
 * or not at all. Throws where that would take in more than was asked for: files outside a
 * library that is a folder of a larger repository, or beside the paths named. It is asked
 * before anything is staged, because aborting the operation puts what is staged back to HEAD,
 * and the library's writes with it; so a revert is refused in a larger repository too. A
 * rebase is left out: git makes a partial commit during one, and history.ts refuses it.
 */
function commitsWhole(repo: LibraryRepo, paths: readonly string[] | undefined): boolean {
  const { top } = repo;
  const operation = find(top, UNCOMMITTED);
  if (!operation) return false;
  const whole = operation !== 'revert';
  if (isPart(repo) || (whole && paths)) throw new Error(`A ${operation} is in progress in ${top}, so nothing is staged or committed until it is finished or aborted.`);
  return whole;
}

/**
 * What a commit must leave out for something else having taken its place on disk: a file that
 * is a folder now, and a folder with committed files that is a link now. `git commit` with
 * pathspecs reads each staged name again from the disk. It takes the folder for a repository
 * of its own and fails whole, and it reads the files through the link, wherever that leads.
 */
function replaced(repo: LibraryRepo, staged: readonly string[], log?: GitLog): string[] {
  const names = staged.flatMap((rel) => {
    const link = linkOn(repo.library, rel);
    if (link !== null) return link === rel ? [] : [link];
    const file = path.join(repo.library, rel);
    // a submodule is a folder too, and git takes it; existsSync is false below a file, where lstat throws
    return existsSync(file) && lstatSync(file).isDirectory() && !existsSync(path.join(file, '.git')) ? [rel] : [];
  });
  const unique = [...new Set(names)].sort();
  logLeftOut(repo, 'git.replaced_left_out: a folder has taken the place of a committed file, or a link that of a folder, so neither is committed until one is renamed', unique, log);
  return unique;
}

/**
 * Stages and commits every change, or those of options.paths; null when nothing changed.
 * Add, diff and commit all carry the same pathspecs, rooted at the top of the work tree
 * under the library's prefix, so a file staged outside the library by anyone else is never
 * committed here, and the commit holds what was staged and judged, no more. The one
 * exception is a merge or a cherry-pick (commitsWhole): all that is staged is judged and
 * committed, or the commit is refused before it stages anything.
 */
export async function commitAll(git: Git, where: RepoLike, options: CommitOptions): Promise<Committed | null> {
  const repo = toRepo(where);
  const { library } = repo;
  const whole = commitsWhole(repo, options.paths);
  const leftOut = booksWithOwnRepo(library);
  const { gate } = options;
  // Only a librarian edit blocks; every other commit warns. A refused edit's files wait
  // outside every commit but a librarian edit's, so the writer is never credited with them.
  const blocking = options.reason === 'librarian-after';
  const held = gate && !blocking ? gate.held() : [];
  const out = [...ignoreSpecs(repo, IGNORED), ...[...leftOut, ...held, ...(options.exclude ?? [])].map((p) => excludeSpec(repo, p))];
  const { excludes, ...only } = await commitSpecs(git, repo, out, options.paths, options.log);
  if (!only.all.length) return null;
  const scope = [...excludes, ...only.all];
  for (const [flag, specs] of only.add) await git.run(library, ['add', flag, '--', ...excludes, ...specs]);
  const taken = whole ? [] : scope;
  // both names of a rename, since a place left out may be either
  const { stdout } = await git.run(library, ['diff', '--cached', '--name-only', '--no-renames', '-z', '--', ...taken]);
  const staged = libraryNames(repo, stdout.split('\0').filter(Boolean), options.log);
  const gone = whole ? [] : replaced(repo, staged, options.log);
  const names = staged.filter((rel) => !gone.some((place) => rel === place || rel.startsWith(`${place}/`)));
  if (!names.length) return null;
  if (gate) {
    try {
      gate.judge(names, blocking);
    } catch (err) {
      await git.run(library, ['reset', '-q', '--', ...names.map((p) => literalSpec(repo, p))]);
      throw err;
    }
  }
  await git.run(library, [
    '-c', 'user.useConfigOnly=true',
    'commit', '-q', '--no-verify',
    '-m', SUBJECTS[options.reason],
    '-m', [`Neo-Checkpoint: ${options.reason}`, ...(options.trailers ?? [])].join('\n'),
    // with the first alone, git 2.43's commit still took what lies below a place where file and folder had changed
    '--', ...gone.flatMap((place) => [excludeSpec(repo, place), excludeSpec(repo, `${place}/`)]), ...taken,
  ], { env: identityEnv(options.who, options) });
  const { stdout: head } = await git.run(library, ['rev-parse', 'HEAD']);
  return { commit: head.trim(), files: names.length, leftOut };
}
