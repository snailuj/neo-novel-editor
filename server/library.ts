// Opens the library the way the server runs it: the tree, the history that commits it, and
// the sync that shares it. The three need each other (the tree reports writes to the
// history, the history commits inside the tree's exclusive hold), so they are tied here.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from './errors.ts';
import { checkTop, servesFile, type Folders } from './folders.ts';
import { stoppedOperation, type Identity } from './history/commit.ts';
import type { Clock } from './history/checkpoints.ts';
import { othersLine, toldOf } from './findings.ts';
import { openHistory, type History } from './history.ts';
import { openHoardCheck, type Uv } from './hoard-check.ts';
import { topLevel } from './git.ts';
import type { Log } from './log.ts';
import { openSync, type Sync } from './sync.ts';
import { openTree, type Tree } from './tree.ts';

export interface LibraryOptions {
  repo: string; library: string; state: string; log: Log;
  /** The names at the clone's top to serve, in place of one library folder (library is then ''). */
  folders?: Folders;
  author: Identity | null;
  librarian: Identity;
  idleSeconds: number;
  syncSeconds: number;
  /** What runs hoard's commit check, where the clone holds hoard's tools. */
  uv: Uv;
  /** How long that check may take. Default a minute. */
  checkTimeoutMs?: number;
  /** Timers for the idle commit and the sync; a test passes a fake. */
  clock?: Clock;
}

export interface OpenLibrary {
  tree: Tree;
  history: History;
  sync: Sync;
  /** Why no library file may be read or written now, or null: the refusal the tree answers with. */
  refusal(): ApiError | null;
  /** Stops the timers, waits for the tree, then makes the history's last commit. */
  close(): Promise<void>;
}

export async function openLibrary(options: LibraryOptions): Promise<OpenLibrary> {
  const { log, folders } = options;
  // The history needs the tree's exclusive and the tree needs the history's wrote; each reaches the other late.
  const late: { tree?: Tree; sync?: Sync } = {};
  const hoard = openHoardCheck({ top: path.resolve(await topLevel(options.repo)), state: options.state, uv: options.uv, log, timeoutMs: options.checkTimeoutMs });
  const history = await openHistory({
    repo: options.repo, library: options.library, folders, state: options.state, author: options.author, librarian: options.librarian,
    idleMs: options.idleSeconds * 1000, log, clock: options.clock,
    exclusive: (job) => late.tree!.exclusive(() => job()),
    standing: (writes) => late.tree!.standing(writes),
    write: async (p, text, over, device) => {
      const tree = late.tree!;
      try {
        await tree.put(p, Buffer.from(text), { ifMatch: await tree.hash(Buffer.from(over)), device });
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.code === 'stale') return false;
        throw err;
      }
    },
    check: async (asked) => {
      const lines = await hoard.check(asked);
      if (!lines.length) return [];
      log('warn', 'hoard.check.findings', { lines });
      const told = toldOf(lines, (name) => servesFile(history.repo, path.join(history.repo.top, name)));
      return [...told.lines, ...othersLine(told)];
    },
  });
  // after the history opens, since that puts back what a pull cut short had changed
  if (folders) await checkTop(options.repo, folders, log);
  // A stopped operation may have put conflict markers in the library, and ending it puts
  // files back over any write. The clone's own state is looked at each time, since the sync
  // sees a rebase only at its next cycle; the sync's status holds on after the rebase, until
  // a cycle has re-read what it changed. The clients know the one code for all of them.
  const refusal = () => {
    const sync = late.sync?.status();
    if (sync?.state === 'rebase_in_progress') return new ApiError('rebase_in_progress', 503, sync.message);
    const operation = stoppedOperation(history.repo.top);
    return operation ? new ApiError('rebase_in_progress', 503, `a ${operation} is in progress in the clone, so library reads and writes are refused until it is finished or aborted`) : null;
  };
  const tree = await openTree({
    // its real path, as the history has it: what `serves` looked at is then what is touched
    repo: await realpath(options.repo), library: options.library, state: options.state, log, serves: history.repo.serves,
    ...(folders ? { folders } : {}),
    onChange: (device) => history.wrote(device),
    hold: refusal,
    stateExtra: () => ({ history: { lastCommit: history.lastCommit(), sync: late.sync?.status() } }),
  });
  late.tree = tree;
  const warmed = hoard.warm();
  await history.start();
  const sync = await openSync({ history, tree, intervalMs: options.syncSeconds * 1000, log, clock: options.clock });
  late.sync = sync;
  sync.start();
  return {
    tree, history, sync, refusal,
    async close() {
      sync.stop();
      await sync.settled();
      await tree.close();
      await history.close();
      hoard.close();
      await warmed;
    },
  };
}
