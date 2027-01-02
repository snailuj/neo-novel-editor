// Two questions ripple asks of the library's history, for the app's layer (layer.ts) and
// for ripple's command line, which has no layer.
import { blobPath, libraryNames, literalSpec, type LibraryRepo } from './pathspec.ts';
import { GitError, type Git, type GitLog } from './runner.ts';

/** A file as a commit holds it (rel from the library); null when it lacks it. */
export async function showAt(git: Git, repo: LibraryRepo, commit: string, rel: string): Promise<string | null> {
  try {
    return (await git.run(repo.library, ['cat-file', 'blob', `${commit}:${blobPath(repo, rel)}`])).stdout;
  } catch (err) {
    if (err instanceof GitError && err.kind === 'exit') return null;
    throw err;
  }
}

/**
 * The files under a folder that commits after `from`, up to `to`, changed, each with
 * whether any of those commits was not the librarian's. Oldest first.
 */
export async function changedSince(
  git: Git, repo: LibraryRepo, librarianEmail: string, range: { from: string; to: string; under: string; log?: GitLog },
): Promise<{ rel: string; byAuthor: boolean }[]> {
  const { from, to, under, log } = range;
  const { stdout } = await git.run(repo.library, ['-c', 'core.quotepath=off', 'log', '--reverse', '--format=@@%ae', '--name-only', `${from}..${to}`, '--', literalSpec(repo, under)]);
  // Names are the top's; they are mapped one commit at a time so the author flag stays with its files.
  const files = new Map<string, boolean>();
  let author = false;
  let names: string[] = [];
  const flush = () => {
    for (const rel of libraryNames(repo, names, log)) files.set(rel, (files.get(rel) ?? false) || author);
    names = [];
  };
  for (const line of stdout.split('\n')) {
    if (line.startsWith('@@')) { flush(); author = line.slice(2).trim() !== librarianEmail; continue; }
    if (!line.trim()) continue;
    names.push(line);
  }
  flush();
  return [...files].map(([rel, byAuthor]) => ({ rel, byAuthor }));
}
