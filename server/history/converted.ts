// Reads the record of a commit that turned Markdown notes into HTML, with the app's git
// runner. What the record means is in librarian/blame-text.ts.
import { converted, type Converted, type ConvertedPages, convertedPages, RECORD } from '../../src/librarian/blame-text.ts';
import type { Git } from './runner.ts';

export { RECORD, type Converted };

/** The pages a commit turned into HTML, by its own record. */
export async function pagesOf(git: Git, top: string, commit: string): Promise<ConvertedPages> {
  const [{ stdout: record }, { stdout: before }] = await Promise.all([
    git.run(top, ['show', `${commit}:${RECORD}`]),
    git.run(top, ['ls-tree', '-r', '-z', '--name-only', `${commit}^`]),
  ]);
  return convertedPages(record, before);
}

/** Reads, at the repository's top, the record of those of `commits` that wrote one: as a rule one, or none in a library that was never Markdown. */
export async function convertedBy(git: Git, top: string, commits: ReadonlySet<string>): Promise<Converted> {
  // full history: a merge that kept one branch's record would hide the other's commit
  const { stdout } = await git.run(top, ['log', '--full-history', '--format=%H', '--', RECORD]);
  const wrote = stdout.split('\n').filter((commit) => commits.has(commit));
  return converted(new Map(await Promise.all(wrote.map(async (commit) => [commit, await pagesOf(git, top, commit)] as const))));
}
