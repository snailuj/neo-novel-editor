// The composite steps about file sends: two devices changing the same block, and a write
// from outside NEO while a send is on its way.
import { editUnit, PATHS, unitCount, type ClashHow } from './content.ts';
import { anyDevice, applyEdit, change, detail, duringPut, fileOf, readText, runTick, say, viaStore, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import type { Device } from './world.ts';

const HOWS: [ClashHow, ClashHow][] = [
  ['append', 'append'], ['append', 'append'], ['append', 'append'], ['append', 'delete'], ['delete', 'append'],
];

/**
 * Both devices, holding the same copy, go offline and each changes the same block (line, key)
 * of the same file; then one sends, and a settle follows.
 */
export async function stepClash(run: Run, path: string = run.rng.pick(PATHS), hows = run.rng.pick(HOWS)): Promise<void> {
  const { A, B } = run.world.devices;
  await endStuck(run);
  say(run, `same-block clash on ${path}`);
  await rest(run);
  if (readText(fileOf(A, path)) === null) {
    await viaStore(run, A, path);
    await rest(run);
  }
  A.link.online = false;
  B.link.online = false;
  const units = unitCount(path, readText(fileOf(A, path)) ?? '');
  const at = run.rng.int(units || 1);
  const made: string[] = [];
  for (const [d, how] of [[A, hows[0]], [B, hows[1]]] as const) {
    await d.sync.write([''], () => {
      made.push(`${d.name}: ${change(run, fileOf(d, path), path, d.name, (before, mint) => editUnit(run.rng, path, before ?? '', at, how, mint))}`);
    });
  }
  detail(run, made.join(', '));
  run.events.clashSteps += 1;
  const first = run.rng.pick([A, B]);
  first.link.online = true;
  await runTick(run, first, true);
  await settle(run);
}

export interface Outside {
  path?: string;
  phase?: 'before' | 'after';
  /** The other device sends a change of the file first, so this send is stale. */
  otherFirst?: boolean;
  /** Called during the hold, before and after the outside write. */
  probe?(d: Device): void;
}

/**
 * A device sends a file, and while the put is held another program writes the file straight
 * to the disk, so the store does not hear of it. A settle follows.
 */
export async function stepOutside(run: Run, o: Outside = {}): Promise<void> {
  const d = anyDevice(run);
  const other = d === run.world.devices.A ? run.world.devices.B : run.world.devices.A;
  const path = o.path ?? run.rng.pick(PATHS);
  const phase = o.phase ?? run.rng.pick(['before', 'after'] as const);
  const otherFirst = o.otherFirst ?? run.rng.chance(0.75);
  const after = otherFirst ? `, after ${other.name} sent a change of it` : '';
  await endStuck(run);
  say(run, `${d.name} sends with its put held ${phase} the server while the file is written from outside NEO${after}`);
  await rest(run);
  if (otherFirst) {
    await viaStore(run, other, path);
    await other.sync.tick();
  }
  await viaStore(run, d, path);
  await duringPut(run, d, phase, run.rng.chance(0.5), (sending) => {
    o.probe?.(d);
    applyEdit(run, d, sending);
    o.probe?.(d);
    run.events.outsideWrites += 1;
  });
  await settle(run);
}
