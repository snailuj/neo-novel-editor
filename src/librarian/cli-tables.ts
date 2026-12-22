// `librarian tables [--check]`: the status tables of hub pages, rendered from the notes'
// properties and read back into them. The disk, git and the clock are here; the work is in
// tables/.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Command, Context } from './command.ts';
import { getLogger } from './log.ts';
import { unshownEntries } from './tables/drift.ts';
import { refresh } from './tables/refresh.ts';
import { readExact, readVault, writeAtomic } from './vault-fs.ts';

const log = getLogger('librarian.tables');

/** The page as the newest commit that changed how often `digest` is in it left it, across renames; or null. */
function committed(root: string): (rel: string, digest: string) => string | null {
  const git = (...args: string[]) => {
    const out = spawnSync('git', ['-C', root, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 << 20 });
    if (out.status !== 0) log.info(`git ${args[0]} gave nothing: ${(out.error?.message ?? out.stderr ?? '').trim()}`);
    return out.status === 0 ? out.stdout : null;
  };
  return (rel, digest) => {
    // NUL, the commit, a blank line, the path the page had then
    const [sha, , then] = git('log', '--follow', '-n1', '--format=%x00%H', '--name-only', `-S${digest}`, '--', rel)?.split('\0')[1]?.split('\n') ?? [];
    return sha && then ? git('show', `${sha}:${then}`) : null;
  };
}

function tables({ args, io, root, layout, scheme, print }: Context): number {
  const start = performance.now();
  const check = args.flags.has('--check');
  const { notes, attachments } = readVault(root, layout);
  const read = (rel: string) => readExact(path.join(root, rel));
  const got = refresh({
    notes, attachments, layout, scheme, check, today: new Date().toISOString().slice(0, 10),
    io: { read, write: (rel, text) => writeAtomic(path.join(root, rel), text), committed: committed(root) },
  });
  got.lines.forEach(print);
  if (!got.lines.length) print(`librarian tables${check ? ' --check' : ''}: the vault is clean -- no region needs rewriting and no note has a pending edit.`);
  // a report beside the check, which never changes the exit status
  if (check) unshownEntries({ notes, attachments, layout, scheme, read }).forEach(print);
  if (io.env['HOARD_TIMING'] === '1') io.stderr(`tables: ${Math.round(performance.now() - start)}ms\n`);
  return got.dirty ? 1 : 0;
}

export const tableCommands: Record<string, Command> = {
  tables: { spec: { flags: ['--check'] }, run: tables },
};
