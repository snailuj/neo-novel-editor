// The one way the librarian runs git. A path it passes is a file's name and never a
// pattern: without `--literal-pathspecs` a note called `Log [2].html` takes `Log 2.html`
// with it. A command printed for someone to run carries the same words.
import { type SpawnSyncOptions, spawnSync } from 'node:child_process';

export const LITERAL = '--literal-pathspecs';

// Git for Windows stops at paths of 260 characters unless core.longpaths asks for more; other systems ignore the key.
const argsFor = (root: string, args: readonly string[]) => ['-C', root, LITERAL, '-c', 'core.longpaths=true', '-c', 'core.quotePath=false', ...args];

/** git as it ran, as text, for a caller that reads a failure itself. */
export const runGit = (root: string, args: readonly string[], options: SpawnSyncOptions = {}) =>
  spawnSync('git', argsFor(root, args), { ...options, encoding: 'utf8' });

/** git as it ran, as bytes: a file's content that need not be text. */
export const runGitBytes = (root: string, args: readonly string[]) => spawnSync('git', argsFor(root, args));

/** git's stdout; throws with git's own words when it fails. */
export function git(root: string, ...args: string[]): string {
  const run = runGit(root, args, { maxBuffer: 1 << 28 });
  if (run.status !== 0) throw new Error(`git ${args[0]} failed: ${run.error?.message ?? run.stderr.trim()}`);
  return run.stdout;
}
