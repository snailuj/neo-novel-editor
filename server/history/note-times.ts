// When each note last changed, by the writer and by the librarian, as the library's history
// tells it. A file's own date cannot: a sync gives every file it writes a new one.
//
// The first read takes the newest commits, and goes further back only while it knows of too
// few notes of the writer's, as after a long run of the librarian's. A later one reads only
// what was committed since. git reads in a process of its own, and with a time limit.
import { TREES } from '../../src/hoard/pages/identity.ts';
import { SUBJECTS } from './commit.ts';
import { libraryNames, literalSpec, type LibraryRepo } from './pathspec.ts';
import { GitError, type Git, type GitLog } from './runner.ts';

/** The newest change of each, in milliseconds since the epoch. */
export interface Times { writer?: number; librarian?: number }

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

export function noteTimes({ git, repo, librarian, log, enough = 20, near = 1000, far = 20_000 }: NoteTimesOptions): () => Promise<NoteTimes> {
  const specs = TREES.filter((tree) => repo.folders?.serves(`${tree}/a.html`) ?? true).map((tree) => literalSpec(repo, `${tree}/`));
  let times = new Map<string, Times>();
  let read: string | null = null;

  const id = (name = ''): string => (name.endsWith('.html') ? libraryNames(repo, [name], log)[0] ?? '' : '');

  /** Adds what `git log` printed, oldest commit first, to `to`; how many commits it held. */
  function add(printed: string, to: Map<string, Times>): number {
    const words = printed.split('\0');
    let commits = 0;
    let by: keyof Times = 'writer';
    let when = 0;
    let moving = false;
    const touch = (note: string) => { if (note) to.set(note, { ...to.get(note), [by]: Math.max(when, to.get(note)?.[by] ?? 0) }); };
    for (let i = 0; i < words.length;) {
      const word = words[i++]!.replace(/^\n/, '');
      if (word.startsWith('\x01')) {
        const [email, seconds, subject] = word.slice(1).split('\x02');
        by = email!.toLowerCase() === librarian.toLowerCase() ? 'librarian' : 'writer';
        when = Number(seconds) * 1000;
        // NEO's own rename changes no words but the links that name the note
        moving = subject === SUBJECTS['page-rename'];
        commits++;
      } else if (word) {
        const note = id(words[i++]);
        const renamed = word.startsWith('R') ? id(words[i++]) : null;
        const was = to.get(note);
        if (renamed !== null || word === 'D') to.delete(note);
        if (renamed && was) to.set(renamed, was);
        if (word !== 'D' && word !== 'R100' && (!moving || word === 'A')) touch(renamed ?? note);
      }
    }
    return commits;
  }

  const printed = async (range: string[]) => (await git.run(repo.library,
    ['log', '-z', '-M', '--reverse', '--no-show-signature', '--name-status', '--format=%x01%ae%x02%at%x02%s', ...range, '--', ...specs], LIMIT)).stdout;

  async function first(): Promise<Map<string, Times>> {
    const some = new Map<string, Times>();
    const commits = add(await printed(['-n', String(near)]), some);
    if (commits < near || [...some.values()].filter((t) => t.writer).length >= enough) return some;
    try {
      const more = new Map<string, Times>();
      add(await printed(['-n', String(far)]), more);
      return more;
    } catch (err) {
      log?.('warn', 'git.note-times: the older commits were not read, so notes changed only there are not told of', { message: String(err) });
      return some;
    }
  }

  async function since(old: string, now: string): Promise<Map<string, Times>> {
    try {
      const next = new Map(times);
      add(await printed(['-n', String(far), `${old}..${now}`]), next);
      return next;
    } catch (err) {
      if (!(err instanceof GitError)) throw err;
      return first(); // the commit read last is gone
    }
  }

  return async () => {
    // git would take no path for every path
    if (!specs.length) return { times, open: new Set() };
    const start = performance.now();
    const head = await git.run(repo.library, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'], LIMIT).then(({ stdout }) => stdout.trim(), (err: unknown) => {
      if (err instanceof GitError && err.kind === 'exit') return null;
      throw err;
    });
    if (head !== read) {
      times = head === null ? new Map() : read === null ? await first() : await since(read, head);
      read = head;
    }
    const { stdout } = await git.run(repo.library, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall', '--no-renames', '--', ...specs], LIMIT);
    const open = new Set(stdout.split('\0').map((line) => id(line.slice(3))).filter(Boolean));
    log?.('debug', 'git.note-times', { notes: times.size, open: open.size, ms: Math.round(performance.now() - start) });
    return { times: new Map(times), open };
  };
}
