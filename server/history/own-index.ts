// A commit made from an index of its own: HEAD with some of the staged files in their
// places. What is shown to a check is then exactly what is committed, whatever anyone else
// has staged in the clone, and whatever is typed into the files meanwhile.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GitError, type Git } from './runner.ts';

/** How many files one git call names: Windows cuts a command line at 32,767 characters. */
const AT_ONCE = 50;

/**
 * Runs `job` with the environment that makes git use an index of HEAD and the staged `names`
 * (from the clone's top). A name in `given` takes that blob instead of what is staged.
 */
export async function withOwnIndex<T>(git: Git, top: string, names: readonly string[], job: (env: Record<string, string>) => Promise<T>, given: ReadonlyMap<string, string> = new Map()): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'neo-index-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
    const born = await git.run(top, ['rev-parse', '--verify', '-q', 'HEAD']).then(() => true, (err: unknown) => {
      if (err instanceof GitError && err.kind === 'exit') return false; // no commit yet
      throw err;
    });
    await git.run(top, ['read-tree', born ? 'HEAD' : '--empty'], { env });
    for (let i = 0; i < names.length; i += AT_ONCE) {
      const some = names.slice(i, i + AT_ONCE);
      const { stdout } = await git.run(top, ['ls-files', '-s', '-z', '--', ...some.map((n) => `:(top,literal)${n}`)]);
      const staged = new Map(stdout.split('\0').filter(Boolean).map((line) => {
        const [info, name] = [line.slice(0, line.indexOf('\t')), line.slice(line.indexOf('\t') + 1)];
        const [mode, id] = info.split(' ');
        return [name, `${mode},${id},${name}`] as const;
      }));
      for (const n of some) if (given.has(n)) staged.set(n, `100644,${given.get(n)},${n}`);
      const gone = some.filter((n) => !staged.has(n));
      const args = [...staged.values()].flatMap((entry) => ['--cacheinfo', entry]);
      // Removals first: a folder's file may have become a file of the folder's name.
      if (gone.length) await git.run(top, ['update-index', '--force-remove', '--', ...gone], { env });
      if (args.length) await git.run(top, ['update-index', '--add', ...args], { env });
    }
    return await job(env);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
