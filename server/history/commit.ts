// One commit of everything that changed in the library, under the identity of whoever
// applied it. The author's identity comes from git config (or the plugin settings);
// user.useConfigOnly stops git guessing one from the machine's name when there is
// none. The librarian's is set through the environment, which outranks any config.
// Between staging and committing, the gate (gate.ts) judges what was staged: a librarian
// edit with a finding is refused, and any other commit goes ahead with its findings logged.
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Finding, type Gate, GateRefused } from './gate.ts';
import { linkOn } from './links.ts';
import { withOwnIndex } from './own-index.ts';
import type { HoardCheck } from '../hoard-check.ts';
import { blobPath, commitSpecs, excludeSpec, IGNORED, ignoreSpecs, isPart, libraryNames, literalSpec, logLeftOut, specsHolding, toRepo, type LibraryRepo, type RepoLike } from './pathspec.ts';
import { GitError, type Git, type GitLog } from './runner.ts';
import { dropLines, keepsLog, newLine, stageLine, type LogEntry } from './vault-log.ts';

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
  | 'page-rename'
  | 'page-links';

/** An edit of the author's that has a commit to itself. */
export type AuthorsEdit = 'page-rename' | 'page-links';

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
  'page-before': 'Writing, before the links to a page change',
  'page-rename': 'Page renamed, and the links to it rewritten',
  'page-links': 'Links changed to lead to another page',
};

/** The two commits around an edit: what was waiting before it, and the edit. */
export const pairOf = (as: Who, authors: AuthorsEdit = 'page-rename'): [Reason, Reason] => (as === 'author' ? ['page-before', authors] : ['librarian-before', 'librarian-after']);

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
  gate?: Pick<Gate, 'held' | 'judge' | 'refuse'>;
  /** Paths (library-relative) kept out of this commit, as the gate's held paths are. */
  exclude?: readonly string[];
  /** Trailer lines (`Neo-Device: tablet`) added under Neo-Checkpoint, in the order given. */
  trailers?: readonly string[];
  /** What hoard's log says of a librarian commit; written where the clone keeps that log. */
  entry?: LogEntry;
  /** Hoard's own commit check, asked of a librarian commit before it is made. */
  check?: HoardCheck;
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

/** Makes git commit as `id`; null leaves it to the clone's config. */
export function identityEnv(who: Who, options: Partial<Pick<CommitOptions, 'author' | 'librarian'>>): Record<string, string> {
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

/** The commit message, a paragraph each. */
const messageOf = (options: Pick<CommitOptions, 'reason' | 'trailers'>): string[] => [SUBJECTS[options.reason], [`Neo-Checkpoint: ${options.reason}`, ...(options.trailers ?? [])].join('\n')];

const gitCommit = (git: Git, repo: LibraryRepo, options: CommitOptions, env: Record<string, string>, pathspecs: readonly string[] = []) => git.run(repo.library, [
  '-c', 'user.useConfigOnly=true',
  'commit', '-q', '--no-verify', ...messageOf(options).flatMap((part) => ['-m', part]),
  ...pathspecs,
], { env });

/**
 * What hoard's check says of the commit `env` would make of the index it names: its refusal,
 * or null. What the check cannot judge is refused like what it finds: a commit that changes
 * the author's lines is found out by nothing else.
 */
async function askHoard(repo: LibraryRepo, names: readonly string[], options: Pick<CommitOptions, 'check' | 'reason' | 'trailers'>, env: Record<string, string>): Promise<GateRefused | null> {
  if (!options.check) return null;
  const finding = (line: string): Finding => ({ path: names.find((n) => line.includes(blobPath(repo, n))) ?? names[0]!, rule: 'Hoard-Check-Passes', message: line });
  try {
    const lines = await options.check({ message: `${messageOf(options).join('\n\n')}\n`, env });
    return lines.length ? new GateRefused(lines.map(finding)) : null;
  } catch (err) {
    return new GateRefused([finding(`hoard's commit check could not run, so nothing of the librarian's is committed: ${err instanceof Error ? err.message : String(err)}`)], true);
  }
}

/**
 * The librarian's commit of the staged `names`, with its line of hoard's log, made only once
 * hoard's check has passed it. `given` names, from the clone's top, the blobs to commit in
 * place of what is staged.
 */
async function commitChecked(git: Git, repo: LibraryRepo, names: readonly string[], options: CommitOptions, given?: ReadonlyMap<string, string>): Promise<void> {
  const paths = names.map((n) => blobPath(repo, n));
  const lines: string[] = [];
  try {
    if (options.entry && keepsLog(repo.top)) lines.push(await stageLine(git, repo.top, options.entry, paths));
    await withOwnIndex(git, repo.top, [...paths, ...lines], async (index) => {
      const env = { ...identityEnv(options.who, options), ...index };
      const refused = await askHoard(repo, names, options, env);
      if (refused) {
        options.gate?.refuse(names, refused.findings, refused.unrun);
        throw refused;
      }
      await gitCommit(git, repo, options, env);
    }, given);
  } catch (err) {
    await dropLines(git, repo.top, lines).catch((late: unknown) => {
      options.log?.('error', 'git.log_line: the commit failed, and its log line could not be taken back; the next start does', { lines, message: String(late) });
    });
    throw err;
  }
}

/** Whether a commit of the whole library would take the page at `rel`: not one the list does not serve, one git ignores, or one below a folder with a repository of its own. */
export async function canCommit(git: Git, repo: LibraryRepo, rel: string): Promise<boolean> {
  const { all } = await commitSpecs(git, repo, ignoreSpecs(repo, IGNORED), [rel]);
  return all.length > 0;
}

/** A page renamed, or a file kept for it: where it was and where it is, relative to the library. */
export interface Moved { from: string; to: string }

/**
 * Stages each of a rename's files, the page and its sidecar and marks, under its new name
 * where git tracked the old one and the clone's ignore file names the new. The commit takes
 * no file that is ignored and not tracked, so it would hold the file's deletion alone, and
 * every other clone would lose it. A name the history leaves out by a rule of its own stays
 * out. Once staged the file is tracked, so the next commit takes it if this rename's fails.
 */
export async function keepTracked(git: Git, repo: LibraryRepo, moved: readonly Moved[] = [], log: GitLog): Promise<void> {
  const list = async (...args: string[]) => (await git.run(repo.top, ['ls-files', '-z', '--full-name', ...args])).stdout;
  for (const { from, to } of moved) {
    const spec = literalSpec(repo, to);
    try {
      if (await list('--deleted', '--', literalSpec(repo, from)) === '') continue;
      if (await list('--others', '--ignored', '--exclude-standard', '--', ...ignoreSpecs(repo, IGNORED), spec) !== `${blobPath(repo, to)}\0`) continue;
      await git.run(repo.top, ['add', '-f', '--', spec]);
      log('info', 'git.rename_kept: the ignore file names the new place of a renamed page, or of a file kept for it, and it stays in the history', { from, to });
    } catch (err) {
      log('error', 'git.rename_kept: a renamed page, or a file kept for it, could not be staged under its new name; where the ignore file names it, the history holds only its deletion', { from, to, message: String(err) });
    }
  }
}

/** Stores `text` as git would for an add of `name` (from the clone's top), and returns its blob. */
async function blobOf(git: Git, top: string, name: string, text: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'neo-text-'));
  try {
    const file = path.join(dir, 'text');
    await writeFile(file, text);
    // --path: git's line ending rules for that name
    return (await git.run(top, ['hash-object', '-w', '--path', name, '--', file])).stdout.trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Asks the gate and hoard's check of a librarian commit that would hold `text` as the page at `rel`, before
 * that text is written anywhere. Throws GateRefused when it may not be committed: a refused
 * edit is then never on the page, where a device could read it, or a stop of the server leave
 * it for the author's next commit.
 */
export async function checkText(git: Git, where: RepoLike, rel: string, text: string, { gate, ...options }: Omit<CommitOptions, 'gate'> & { gate?: Pick<Gate, 'check'> }): Promise<void> {
  const found = gate?.check([{ path: rel, text }]) ?? [];
  if (found.length) throw new GateRefused(found);
  if (!options.check) return;
  const repo = toRepo(where);
  const name = blobPath(repo, rel);
  const given = new Map([[name, await blobOf(git, repo.top, name, text)]]);
  if (options.entry && keepsLog(repo.top)) {
    const line = newLine(options.entry, [name]);
    given.set(line.rel, await blobOf(git, repo.top, line.rel, line.text));
  }
  await withOwnIndex(git, repo.top, [...given.keys()], async (index) => {
    const refused = await askHoard(repo, [rel], options, { ...identityEnv(options.who, options), ...index });
    if (refused) throw refused;
  }, given);
}

/**
 * What a commit must leave out for something else having taken its place on disk: a file that
 * is a folder now, and a folder with committed files that is a link now. `git commit` with
 * pathspecs reads each staged name again from the disk. It takes the folder for a repository
 * of its own and fails whole, and it reads the files through the link, wherever that leads.
 * `linked` are the links nothing was staged beyond.
 */
function replaced(repo: LibraryRepo, staged: readonly string[], linked: readonly string[], log?: GitLog): string[] {
  const names = [...linked, ...staged.flatMap((rel) => {
    const link = linkOn(repo.library, rel);
    if (link !== null) return link === rel ? [] : [link];
    const file = path.join(repo.library, rel);
    // a submodule is a folder too, and git takes it; existsSync is false below a file, where lstat throws
    return existsSync(file) && lstatSync(file).isDirectory() && !existsSync(path.join(file, '.git')) ? [rel] : [];
  })];
  const unique = [...new Set(names)].sort();
  logLeftOut(repo, 'git.replaced_left_out: a folder has taken the place of a committed file, or git finds files beyond a link, so neither is committed until one is renamed', unique, log);
  return unique;
}

/** Takes back what a commit of a whole repository staged beyond the links in `gone`: its add names no file, and Git for Windows takes a junction for the folder it leads to. */
async function unstageLinked(git: Git, repo: LibraryRepo, gone: readonly string[], paths: readonly string[] | undefined): Promise<void> {
  if (isPart(repo) || paths) return;
  const links = gone.filter((place) => linkOn(repo.library, place) === place);
  if (links.length) await git.run(repo.library, ['reset', '-q', '--', ...links.map((place) => literalSpec(repo, place))]);
}

/**
 * Stages and commits every change, or those of options.paths; null when nothing changed.
 * Add, diff and commit all carry the same pathspecs, rooted at the top of the work tree
 * under the library's prefix, so a file staged outside the library by anyone else is never
 * committed here, and the commit holds what was staged and judged, no more. The one
 * exception is a merge or a cherry-pick (commitsWhole): all that is staged is judged and
 * committed, or the commit is refused before it stages anything. A librarian's commit is made
 * from an index of its own, which hoard's check is shown (commitChecked).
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
  const { excludes, linked, ...only } = await commitSpecs(git, repo, out, options.paths, options.log);
  if (!only.all.length) return null;
  const scope = [...excludes, ...only.all];
  for (const { args, input } of only.add) await git.run(repo.top, args, { input });
  const taken = whole ? [] : scope;
  // both names of a rename, since a place left out may be either
  const { stdout } = await git.run(library, ['diff', '--cached', '--name-only', '--no-renames', '-z', '--', ...taken]);
  const staged = libraryNames(repo, stdout.split('\0').filter(Boolean), options.log);
  const gone = whole ? [] : replaced(repo, staged, linked, options.log);
  await unstageLinked(git, repo, gone, options.paths);
  const names = staged.filter((rel) => !gone.some((place) => rel === place || rel.startsWith(`${place}/`)));
  if (!names.length) return null;
  // A failure here must not take the place of the refusal: whoever asked puts the page back on that.
  const unstage = () => git.run(library, ['reset', '-q', '--', ...names.map((p) => literalSpec(repo, p))]).catch((err: unknown) => {
    options.log?.('error', 'git.unstage: a refused edit is still staged; the next commit of its files stages them afresh', { names, message: String(err) });
  });
  if (gate) {
    try {
      gate.judge(names, blocking);
    } catch (err) {
      await unstage();
      throw err;
    }
  }
  if (options.who === 'librarian' && !whole) {
    try {
      await commitChecked(git, repo, names, options);
    } catch (err) {
      if (err instanceof GateRefused) await unstage();
      throw err;
    }
  } else {
    // with the first exclude alone, git 2.43's commit still took what lies below a place where file and folder had changed
    const besides = gone.flatMap((place) => [excludeSpec(repo, place), excludeSpec(repo, `${place}/`)]);
    await gitCommit(git, repo, options, identityEnv(options.who, options), ['--', ...besides, ...specsHolding(repo, taken, staged)]);
  }
  const { stdout: head } = await git.run(library, ['rev-parse', 'HEAD']);
  return { commit: head.trim(), files: names.length, leftOut };
}

/**
 * Commits `text` as the page at `rel`, whatever the work tree holds: one hand's part of a page
 * that holds more. A librarian's throws GateRefused, holding nothing, when a check refuses it.
 * Null when HEAD holds that text already.
 */
export async function commitText(git: Git, where: RepoLike, rel: string, text: string, options: Omit<CommitOptions, 'gate'> & { gate?: Pick<Gate, 'check'> }): Promise<string | null> {
  const repo = toRepo(where);
  const name = blobPath(repo, rel);
  const { gate, ...rest } = options;
  if (options.who === 'librarian') {
    const found = gate?.check([{ path: rel, text }]) ?? [];
    if (found.length) throw new GateRefused(found);
  }
  const id = await blobOf(git, repo.top, name, text);
  const held = await git.run(repo.top, ['rev-parse', '--verify', '-q', `HEAD:${name}`]).then(({ stdout }) => stdout.trim(), (err: unknown) => {
    if (err instanceof GitError && err.kind === 'exit') return ''; // a page HEAD lacks
    throw err;
  });
  if (held === id) return null;
  await commitChecked(git, repo, [rel], options.who === 'librarian' ? rest : { ...rest, entry: undefined, check: undefined }, new Map([[name, id]]));
  return (await git.run(repo.top, ['rev-parse', 'HEAD'])).stdout.trim();
}
