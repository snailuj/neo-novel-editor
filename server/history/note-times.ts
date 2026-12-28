// When each note last changed, by the writer and by the librarian, as the library's history
// tells it. A file's own date cannot: a sync gives every file it writes a new one.
//
// The first read takes the newest commits, and goes further back only while it knows of too
// few notes of the writer's, as after a long run of the librarian's. A later one reads only
// what was committed since. git reads in a process of its own, and with a time limit.
//
// A note is followed by the names it had, as a .md file too. Turned into HTML, or moved by the
// librarian, it is not changed. A commit made on another branch may still have an older name, and
// the change is the note's as it is called now.
//
// The oldest commit of a shallow copy seems to have made every file. It tells only that none of them
// changed later, unless a newer commit says so.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ConvertedPages } from '../../src/librarian/blame-text.ts';
import { TREES } from '../../src/hoard/pages/identity.ts';
import { SUBJECTS } from './commit.ts';
import { pagesOf, RECORD } from './converted.ts';
import { libraryNames, literalSpec, type LibraryRepo } from './pathspec.ts';
import { GitError, type Git, type GitLog } from './runner.ts';

/** The newest change of each, in milliseconds since the epoch. `cut`: what is known of a note from the oldest commit of a shallow copy, that it was changed no later, by somebody. */
export interface Times { writer?: number; librarian?: number; cut?: number }

export interface NoteTimes {
  /** By page id; a note last changed further back than was read is not in it. */
  times: Map<string, Times>;
  /** Notes with changes in no commit yet. */
  open: ReadonlySet<string>;
}

export interface NoteTimesOptions {
  git: Git;
  repo: LibraryRepo;
  /** The librarian's email. */
  librarian: string;
  log?: GitLog;
  /** How many of the writer's notes are enough, and how many commits are read first and at most. */
  enough?: number;
  near?: number;
  far?: number;
}

const LIMIT = { timeoutMs: 10_000 };

interface Change { status: string; name: string; to?: string }
interface Commit { hash: string; by: 'writer' | 'librarian' | 'cut'; when: number; moving: boolean; recorded: boolean; changes: Change[] }

/** Whether a note given another name was not changed as well, but for what goes with that. */
const onlyMoved = ({ status, name, to }: Change, { by, moving }: Commit) => status === 'R100' || moving || by === 'librarian' || (name.endsWith('.md') && !!to?.endsWith('.html'));

/** What the commits read so far tell, oldest first. */
class Told {
  /** By name, .md names too. */
  readonly times: Map<string, Times>;
  /** What a name was changed to. One in use again is not in it, so no trail of names comes round. */
  readonly #names: Map<string, string>;

  constructor(from?: Told) {
    this.times = new Map(from?.times);
    this.#names = new Map(from ? from.#names : []);
  }

  #now(name: string): string {
    let now = name;
    for (let next = this.#names.get(now); next; next = this.#names.get(now)) now = next;
    return now;
  }

  #move(from: string, to: string) {
    const was = this.times.get(from) ?? this.times.get(this.#now(from));
    this.times.delete(from);
    this.#names.delete(to);
    if (from) this.#names.set(from, to);
    if (was && to) this.times.set(to, was);
  }

  #touch(name: string, { by, when }: Commit) {
    if (name) this.times.set(name, { ...this.times.get(name), [by]: Math.max(when, this.times.get(name)?.[by] ?? 0) });
  }

  /** `gone`: the names the commit took away. */
  #made(name: string, gone: ReadonlySet<string>, commit: Commit) {
    const before = name.replace(/\.html$/, '.md');
    if (before !== name && gone.has(before)) { this.#move(before, name); return; }
    this.#names.delete(name);
    this.#touch(name, commit);
  }

  add(commit: Commit, converted: ConvertedPages) {
    const gone = new Set(commit.changes.filter(({ status }) => status === 'D').map(({ name }) => name));
    for (const [name, { from }] of converted) this.#move(from, name);
    for (const change of commit.changes) {
      const { status, name, to } = change;
      if (converted.has(to ?? name)) continue;
      if (status === 'D') this.times.delete(name);
      else if (status === 'A') this.#made(name, gone, commit);
      else if (to !== undefined) {
        this.#move(name, to);
        if (!name || !onlyMoved(change, commit)) this.#touch(to, commit);
      } else if (!commit.moving) this.#touch(this.#now(name), commit);
    }
  }

  /** How many notes of the writer's are known. */
  writers(): number { return this.notes().filter(([, { writer }]) => writer).length; }
  notes(): [string, Times][] { return [...this.times].filter(([name]) => name.endsWith('.html')); }
}

export function noteTimes({ git, repo, librarian, log, enough = 20, near = 1000, far = 20_000 }: NoteTimesOptions): () => Promise<NoteTimes> {
  const specs = TREES.filter((tree) => repo.folders?.serves(`${tree}/a.html`) ?? true).map((tree) => literalSpec(repo, `${tree}/`));
  let told = new Told();
  let read: string | null = null;
  let shallow = '';
  let shallowFile = '';

  /** The library's own name for a note, or '' for any other file. */
  const id = (name = ''): string => (/\.(?:html|md)$/.test(name) ? libraryNames(repo, [name], log)[0] ?? '' : '');

  function commitsOf(printed: string, cut: ReadonlySet<string>): Commit[] {
    const words = printed.split('\0');
    const commits: Commit[] = [];
    for (let i = 0; i < words.length;) {
      const word = words[i++]!.replace(/^\n/, '');
      if (word.startsWith('\x01')) {
        const [hash, email, seconds, subject] = word.slice(1).split('\x02') as [string, string, string, string];
        const by = cut.has(hash) ? 'cut' : email.toLowerCase() === librarian.toLowerCase() ? 'librarian' : 'writer';
        // NEO's own rename changes no words but the links that name the note
        commits.push({ hash, by, when: Number(seconds) * 1000, moving: subject === SUBJECTS['page-rename'], recorded: false, changes: [] });
      } else if (word) {
        const name = words[i++]!;
        const commit = commits.at(-1)!;
        if (name === RECORD) commit.recorded = true;
        else commit.changes.push({ status: word, name: id(name), ...(word.startsWith('R') && { to: id(words[i++]) }) });
      }
    }
    return commits;
  }

  /** The notes a commit turned into HTML and recorded, by the library's names. */
  async function convertedIn({ hash, by, recorded }: Commit): Promise<ConvertedPages> {
    if (!recorded || by === 'cut') return new Map();
    try {
      return new Map([...await pagesOf(git, repo.top, hash)].flatMap(([name, page]) => (id(name) ? [[id(name), { ...page, from: id(page.from) }]] : [])));
    } catch (err) {
      log?.('warn', 'git.note-times: which notes a commit turned into HTML was not read, so they count as changed by it', { hash, message: String(err) });
      return new Map();
    }
  }

  const logged = async (range: string[]) => (await git.run(repo.library,
    ['log', '-z', '-M', '--reverse', '--no-show-signature', '--name-status', '--format=%x01%H%x02%ae%x02%at%x02%s', ...range, '--', ...specs, `:(top,literal)${RECORD}`], LIMIT)).stdout;

  /** What `range` adds to `from`, and how many commits it held. */
  async function add(range: string[], cut: ReadonlySet<string>, from?: Told): Promise<[Told, number]> {
    const to = new Told(from);
    const commits = commitsOf(await logged(range), cut);
    for (const commit of commits) to.add(commit, await convertedIn(commit));
    return [to, commits.length];
  }

  async function first(cut: ReadonlySet<string>): Promise<Told> {
    const [some, commits] = await add(['-n', String(near)], cut);
    if (commits < near || some.writers() >= enough) return some;
    try {
      return (await add(['-n', String(far)], cut))[0];
    } catch (err) {
      log?.('warn', 'git.note-times: the older commits were not read, so notes changed only there are not told of', { message: String(err) });
      return some;
    }
  }

  async function since(old: string, now: string, cut: ReadonlySet<string>): Promise<Told> {
    try {
      return (await add(['-n', String(far), `${old}..${now}`], cut, told))[0];
    } catch (err) {
      if (!(err instanceof GitError)) throw err;
      return first(cut); // the commit read last is gone
    }
  }

  /** The commits a shallow copy was cut at, as git keeps them; none in a full one. */
  async function cutAt(): Promise<string> {
    shallowFile ||= path.resolve(repo.library, (await git.run(repo.library, ['rev-parse', '--git-path', 'shallow'], LIMIT)).stdout.trim());
    return readFile(shallowFile, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return '';
      throw err;
    });
  }

  return async () => {
    // git would take no path for every path
    if (!specs.length) return { times: new Map(), open: new Set() };
    const start = performance.now();
    const head = await git.run(repo.library, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'], LIMIT).then(({ stdout }) => stdout.trim(), (err: unknown) => {
      if (err instanceof GitError && err.kind === 'exit') return null;
      throw err;
    });
    const now = await cutAt();
    if (head !== read || now !== shallow) {
      const cut = new Set(now.split('\n').filter(Boolean));
      if (head === null) told = new Told();
      else told = read && now === shallow ? await since(read, head, cut) : await first(cut); // more of the past may have come
      [read, shallow] = [head, now];
    }
    const { stdout } = await git.run(repo.library, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall', '--no-renames', '--', ...specs], LIMIT);
    const open = new Set(stdout.split('\0').map((line) => id(line.slice(3))).filter((name) => name.endsWith('.html')));
    log?.('debug', 'git.note-times', { notes: told.notes().length, open: open.size, ms: Math.round(performance.now() - start) });
    return { times: new Map(told.notes()), open };
  };
}
