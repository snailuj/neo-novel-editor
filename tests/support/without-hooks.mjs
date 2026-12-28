import { execFileSync } from 'node:child_process';

/** Turns off the machine's own git hooks for a made-up library: they would run at each of its commits. No folder of this name is there, which every system takes alike. */
export const withoutHooks = (repo) => { execFileSync('git', ['-C', repo, 'config', 'core.hooksPath', '.git/no-hooks']); };
