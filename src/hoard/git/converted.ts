// Who wrote a line of a note that was once Markdown. The commit that turned the notes into
// HTML wrote every line of every page, so blame credits it with the lot. It also wrote a
// record: for each page, who each line belonged to in the note's own history. This reads
// that record for a line blame gives to that commit, and to no other: the file stays in
// the library, where a later commit holds it too and converted nothing.
import type { Git } from './runner.ts';

/** One line of JSON for each page: {"path", "from", "owners": [[first line, last line, owner, ...], ...]}. */
export const RECORD = '_meta/infra/docs/ownership/html-conversion.jsonl';

/** The owner the record gives a line of `file` that `commit` wrote; undefined when that commit did not convert it. */
export type Converted = (commit: string, file: string, line: number) => string | undefined;

type Pages = Map<string, [first: number, last: number, owner: string][]>;

async function pagesOf(git: Git, library: string, commit: string): Promise<Pages> {
  const [{ stdout: record }, { stdout: before }] = await Promise.all([
    git.run(library, ['show', `${commit}:${RECORD}`]),
    git.run(library, ['ls-tree', '-r', '-z', '--name-only', `${commit}^`]),
  ]);
  const there = new Set(before.split('\0'));
  const pages: Pages = new Map();
  for (const row of record.split('\n')) {
    if (!row.trim()) continue;
    const { path, from, owners } = JSON.parse(row) as { path: string; from: string; owners: [number, number, string][] };
    if (!there.has(path) && there.has(from)) pages.set(path, owners);
  }
  return pages;
}

/** Reads the record of those of `commits` that wrote one: as a rule one, or none in a library that was never Markdown. */
export async function convertedBy(git: Git, library: string, commits: ReadonlySet<string>): Promise<Converted> {
  const { stdout } = await git.run(library, ['log', '--format=%H', '--', RECORD]);
  const wrote = stdout.split('\n').filter((commit) => commits.has(commit));
  const read = new Map(await Promise.all(wrote.map(async (commit) => [commit, await pagesOf(git, library, commit)] as const)));
  return (commit, file, line) => read.get(commit)?.get(file)?.find(([first, last]) => first <= line && line <= last)?.[2];
}
