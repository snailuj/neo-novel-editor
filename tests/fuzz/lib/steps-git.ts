// The steps about the server's remote: another writer's commits, the server's sync, and a
// rebase that sticks in the server's clone until a person aborts it.
import path from 'node:path';
import { edit, editUnit, PATHS } from './content.ts';
import { anyDevice, change, detail, fileOf, readText, runTick, say, viaStore, type Run } from './run.ts';
import { rest } from './settle.ts';
import { stepMark } from './steps-ops.ts';
import type { StuckMode } from './world.ts';

export async function stepSync(run: Run): Promise<void> {
  say(run, 'the server syncs with its remote');
  await run.world.sync();
  run.events.syncs += 1;
  detail(run, run.world.syncStatus().state);
}

/** The other writer pulls, changes a file in a clone of their own, and pushes. */
export async function stepOrigin(run: Run, p: string = run.rng.pick(PATHS)): Promise<void> {
  say(run, `O pushes a change of ${p} to the remote`);
  const library = run.world.origin.pull();
  detail(run, change(run, path.join(library, ...p.split('/')), p, 'O', (before, mint) => edit(run.rng, p, before, mint)));
  if (run.world.origin.push()) run.events.originCommits += 1;
}

/** The person at the server does what its message says: abort the rebase. The next sync clears the message. */
export async function endStuck(run: Run): Promise<void> {
  if (!run.world.stuck) return;
  const restart = run.rng.chance(0.5);
  say(run, `a person aborts the stuck rebase${restart ? ', restarts the server' : ''} and the server syncs [it said: ${run.world.syncStatus().message.slice(0, 90)}]`);
  const moved = run.world.unstick();
  if (moved.length) detail(run, `git would not abort until the person moved aside ${moved.join(', ')}`);
  if (restart) await run.world.restartServer();
  await run.world.sync();
}

/** Both sides change the same unit of `p`, and the server's device and the remote differ. */
async function conflictOn(run: Run, p: string): Promise<void> {
  const d = anyDevice(run);
  if (readText(fileOf(d, p)) === null) {
    await viaStore(run, d, p);
  }
  await rest(run);
  await run.world.sync();
  const clash = (file: string, who: string) => change(run, file, p, who, (before, mint) => editUnit(run.rng, p, before ?? '', 0, 'append', mint));
  let mine = '';
  await d.sync.write([''], () => { mine = clash(fileOf(d, p), d.name); });
  await d.sync.tick();
  const theirs = clash(path.join(run.world.origin.pull(), ...p.split('/')), 'O');
  if (run.world.origin.push()) run.events.originCommits += 1;
  detail(run, `${d.name}: ${mine}, O: ${theirs}`);
}

/** The devices write and send while the server is stuck. */
async function writeWhileStuck(run: Run, p: string): Promise<void> {
  for (let n = 1 + run.rng.int(3); n > 0; n -= 1) {
    const d = anyDevice(run);
    say(run, `${d.name} writes and ticks while the server is stuck`);
    d.link.online = true;
    await viaStore(run, d, run.rng.chance(0.5) ? p : run.rng.pick(PATHS));
    await runTick(run, d, run.rng.chance(0.5));
    run.events.stuckWrites += 1;
    // the server refuses the mark, and the device is gone before it hears that
    if (run.rng.chance(0.2)) await stepMark(run, { d, fault: { kind: 'crash-after', after: 0, on: 'op' } });
  }
}

export interface StuckStep { mode?: StuckMode; path?: string }

/**
 * The server's rebase sticks on a conflict: in its own sync, where `git rebase --abort` then
 * fails, or in a pull a person ran by hand in its clone. The devices go on writing.
 */
export async function stepStuck(run: Run, o: StuckStep = {}): Promise<void> {
  await endStuck(run);
  const mode = o.mode ?? run.rng.pick(['abort-fails', 'by-hand'] as const);
  const p = o.path ?? run.rng.pick(PATHS);
  say(run, `a rebase sticks (${mode}) on ${p}`);
  await conflictOn(run, p);
  await run.world.stick(mode);
  if (!run.world.stuck) {
    detail(run, `no conflict: ${run.world.syncStatus().state}`);
    return;
  }
  run.events.stuck += 1;
  await writeWhileStuck(run, p);
}
