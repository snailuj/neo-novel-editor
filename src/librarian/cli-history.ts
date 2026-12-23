// What git's log says happened to a note. A commit that converted a note from Markdown to
// HTML is not an event in that note's life: its history goes on in the file it came from.
// Which commit converted what is read from the record that commit wrote, never guessed
// from names, and a later conversion replaces the record, so it is read at each commit.
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { type ConvertedPages, convertedPages, RECORD } from './blame-text.ts';
import { git } from './cli-git.ts';

export interface Logged {
  /** The commit's line, as `format` prints it. */
  head: string;
  /** What it changed: the status, then the names, the one the commit left last. */
  changes: [status: string, ...names: string[]][];
}

/** `git log --name-status`, read from its NUL-separated form. */
export function logged(root: string, format: string, ...rest: string[]): Logged[] {
  const tokens = git(root, 'log', '-z', `--format=@@${format}`, '--name-status', ...rest).split('\0');
  const commits: Logged[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!.replace(/^\n/, '');
    if (token.startsWith('@@')) commits.push({ head: token.slice(2), changes: [] });
    else if (token) {
      // a rename or a copy names the file it came from too
      const names = /^[RC]/.test(token) ? 2 : 1;
      commits.at(-1)!.changes.push([token, ...tokens.slice(i + 1, i + 1 + names)]);
      i += names;
    }
  }
  return commits;
}

/** The pages `commit` converted, by the record it wrote and `there`, the names its parent held. */
export function readConversion(root: string, commit: string, there: string): ConvertedPages {
  return convertedPages(git(root, 'show', `${commit}:${RECORD}`), there);
}

const isFileNow = (root: string, rel: string) => existsSync(path.join(root, rel)) && statSync(path.join(root, rel)).isFile();

/** What a commit converted, by the record it wrote; nothing for one that wrote none. Each record is read once. */
export function conversionsIn(root: string): (commit: string) => ConvertedPages {
  let wrote: Set<string> | undefined;
  const read = new Map<string, ConvertedPages>();
  return (commit) => {
    // every branch's record counts, the one a merge dropped included
    wrote ??= new Set(git(root, 'log', '--full-history', '--format=%H', '--', RECORD).split('\n'));
    if (!wrote.has(commit)) return new Map();
    let pages = read.get(commit);
    if (!pages) read.set(commit, pages = readConversion(root, commit, git(root, 'ls-tree', '-r', '-z', '--name-only', `${commit}^`)));
    return pages;
  };
}

/** Committer time of the newest commit that touched each note under `dir`: the first time a name is seen, newest first. */
export function lastCommitTimes(root: string, dir: string): Map<string, number> {
  const times = new Map<string, number>();
  const cameFrom = new Map<string, { from: string; commit: string }>();
  for (const { head, changes } of logged(root, '%H %ct', '--no-renames', '--', dir, RECORD)) {
    const [commit, time] = head.split(' ') as [string, string];
    // what the commit did not add was there before it, so one reading of the record is enough
    const pages: ConvertedPages = changes.some(([status, name]) => name === RECORD && status !== 'D')
      ? readConversion(root, commit, changes.filter(([status]) => status !== 'A').map(([, name]) => name).join('\0'))
      : new Map();
    const converting = new Set([...pages].flatMap(([page, { from }]) => [page, from]));
    for (const [, name] of changes) if (!times.has(name!) && !converting.has(name!)) times.set(name!, Number(time));
    for (const [page, { from }] of pages) if (!cameFrom.has(page)) cameFrom.set(page, { from, commit });
  }
  for (const [page, { from, commit }] of cameFrom) {
    // a file at the old name now is another note: only what went before the conversion is this one's
    const before = isFileNow(root, from) ? Number(git(root, 'log', '-1', '--format=%ct', `${commit}^`, '--', from)) : times.get(from);
    if (before !== undefined && before > (times.get(page) ?? 0)) times.set(page, before);
  }
  return times;
}

/** The authors of a note's history, newest first, on through the file it was converted from. */
export function noteAuthors(root: string, made: ReturnType<typeof conversionsIn>, rel: string): string[] {
  const history = (...args: string[]) => git(root, 'log', '--format=%H%x00%P%x00%an', ...args).split('\n').filter(Boolean).map((line) => {
    const [commit, parents, author] = line.split('\0') as [string, string, string];
    // a first commit had nothing before it to convert
    return { commit, author, from: parents ? made(commit).get(rel)?.from : undefined };
  });
  const own = history('--', rel);
  const hop = own.find((c) => c.from !== undefined);
  // every branch that wrote the old file counts, unless a new note now has its name
  const before = hop === undefined ? []
    : history('--full-history', '--no-merges', isFileNow(root, hop.from!) ? `${hop.commit}^` : 'HEAD', '--', hop.from!);
  return [...new Set([...own, ...before].filter((c) => c.from === undefined && c.author).map((c) => c.author))];
}

/** Committer time of a note's first commit, through its renames and the file it was converted from. */
export function firstCommit(root: string, made: ReturnType<typeof conversionsIn>, rel: string, rev = 'HEAD'): string | undefined {
  for (const { head, changes } of logged(root, '%H %P', '--follow', rev, '--', rel)) {
    const [commit, parent] = head.split(' ') as [string, string];
    const [status, ...names] = changes[0] ?? [''];
    const from = parent ? made(commit).get(names.at(-1)!)?.from : undefined;
    if (from !== undefined) return firstCommit(root, made, from, `${commit}^`);
    // --follow also pairs a new file with one it resembles, which is another note
    if (status.startsWith('C')) break;
  }
  return git(root, 'log', '--follow', '--diff-filter=A', '--format=%ct', rev, '--', rel).trim().split('\n').at(-1) || undefined;
}

/**
 * When each file under `dirs` first came into git, in seconds since the epoch, through its
 * renames and the file it was converted from. One reading of the log, however many files.
 */
export function bornTimes(root: string, dirs: readonly string[]): Map<string, number> {
  const made = conversionsIn(root);
  const born = new Map<string, number>();
  for (const { head, changes } of logged(root, '%H %ct', '-M', '--topo-order', '--', ...dirs, RECORD).reverse()) {
    const [commit, time] = head.split(' ') as [string, string];
    const pages = made(commit);
    // a file taken away and brought back is the same file, so the first time stands
    for (const [status, from, to] of changes) {
      const name = to ?? from!;
      const before = pages.get(name)?.from ?? (status.startsWith('R') ? from! : name);
      if (!born.has(name)) born.set(name, born.get(before) ?? Number(time));
    }
  }
  return born;
}
