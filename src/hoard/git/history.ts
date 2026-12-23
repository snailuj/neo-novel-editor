// Two questions ripple asks of the library's history, for the app's layer (layer.ts) and
// for ripple's command line, which has no layer.
import { GitError, type Git } from './runner.ts';

/** A file as a commit holds it (rel from the library); null when it lacks it. */
export async function showAt(git: Git, library: string, commit: string, rel: string): Promise<string | null> {
  try {
    return (await git.run(library, ['cat-file', 'blob', `${commit}:${rel}`])).stdout;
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
  git: Git, library: string, librarianEmail: string, range: { from: string; to: string; under: string },
): Promise<{ rel: string; byAuthor: boolean }[]> {
  const { from, to, under } = range;
  const { stdout } = await git.run(library, ['-c', 'core.quotepath=off', 'log', '--reverse', '--format=@@%ae', '--name-only', `${from}..${to}`, '--', under]);
  const files = new Map<string, boolean>();
  let author = false;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('@@')) { author = line.slice(2).trim() !== librarianEmail; continue; }
    if (!line.trim()) continue;
    files.set(line, (files.get(line) ?? false) || author);
  }
  return [...files].map(([rel, byAuthor]) => ({ rel, byAuthor }));
}
