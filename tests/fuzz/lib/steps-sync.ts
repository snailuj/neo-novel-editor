// The composite steps about file sends: two devices changing one file, in places the server
// can merge or cannot, and a write from outside NEO while a send is on its way.
import { PATHS, type ClashHow } from './content.ts';
import { makeRoom, tailOf, twoChanges, type Change, type Meet } from './meet.ts';
import { anyDevice, applyEdit, change, detail, duringPut, fileOf, readText, runTick, say, viaStore, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { CHAPTERS, markByFile } from './steps-ops.ts';
import type { Device } from './world.ts';

const HOWS: [ClashHow, ClashHow][] = [
  ['append', 'append'], ['append', 'append'], ['append', 'append'], ['append', 'delete'], ['delete', 'append'],
];
/** How the two sides change their units: never both deleting, which on one unit is no clash. */
export const chooseHows = (run: Run): [ClashHow, ClashHow] => run.rng.pick(HOWS);
const SAID: Record<Meet, string> = { apart: 'changes apart', same: 'same-block clash', beside: 'neighbouring-block clash' };

export const chooseMeet = (run: Run): Meet => run.rng.weighted({ apart: 50, same: 35, beside: 15 });

/** A fault earlier in the history left the devices different copies, so there is no one text to change on both. */
class NoRoom extends Error {}

/** Ends a step that found no room with a settle, so what keeps the copies apart is still reported. */
export async function unlessNoRoom(run: Run, step: () => void | Promise<void>): Promise<void> {
  try { await step(); } catch (err) {
    if (!(err instanceof NoRoom)) throw err;
    detail(run, err.message);
    await settle(run);
  }
}

/** `path` on both devices and at rest, ending in enough distinct units for changes to stand apart. */
export async function roomy(run: Run, d: Device, path: string): Promise<void> {
  await rest(run);
  if (readText(fileOf(d, path)) === null) await viaStore(run, d, path);
  if (tailOf(path, readText(fileOf(d, path))!) === null) {
    await d.sync.write([''], () => { change(run, fileOf(d, path), path, d.name, (before, mint) => makeRoom(path, before!, mint)); });
  }
  await rest(run);
  const [a, b] = Object.values(run.world.devices).map((one) => readText(fileOf(one, path)));
  if (a === null || a !== b || tailOf(path, a) === null) throw new NoRoom(`no room: the devices do not hold one copy of ${path} with places apart in it`);
}

/** Makes one side's change of `path` through the device's store, and returns what the step list says of it. */
export async function apply(run: Run, d: Device, path: string, side: Change, how: ClashHow): Promise<string> {
  let made = '';
  await d.sync.write([''], () => { made = `${d.name}: ${change(run, fileOf(d, path), path, d.name, (before, mint) => side(before!, how, mint))}`; });
  return made;
}

/** Both devices, offline, put a mark into one chapter's sidecar by file: a list of records, so never merged. */
export async function stepMarkClash(run: Run): Promise<void> {
  const { A, B } = run.world.devices;
  const chapter = run.rng.pick(CHAPTERS);
  await endStuck(run);
  say(run, `both devices put a mark into the sidecar of ${chapter.join('/')} by file while offline`);
  // a sidecar that stands already, so both sends change it rather than one creating it
  await markByFile(run, A, chapter);
  await rest(run);
  A.link.online = false;
  B.link.online = false;
  detail(run, `A: ${await markByFile(run, A, chapter)}, B: ${await markByFile(run, B, chapter)}`);
  await sendOneFirst(run);
}

/** One of two offline devices sends, then a settle brings the other's stale send in. */
async function sendOneFirst(run: Run): Promise<void> {
  const { A, B } = run.world.devices;
  run.events.clashSteps += 1;
  const first = run.rng.pick([A, B]);
  first.link.online = true;
  await runTick(run, first, true);
  await settle(run);
}

/**
 * Both devices, holding the same copy, go offline and each changes the same file, at one block
 * (line, key), at neighbouring ones or at blocks apart; then one sends, and a settle follows.
 * With no path, now and then the file is a marks sidecar.
 */
export async function stepClash(run: Run, path?: string, hows = chooseHows(run), meet = chooseMeet(run)): Promise<void> {
  if (path === undefined && run.rng.chance(0.1)) return stepMarkClash(run);
  const file = path ?? run.rng.pick(PATHS);
  const { A, B } = run.world.devices;
  await endStuck(run);
  say(run, `${SAID[meet]} on ${file}`);
  await roomy(run, A, file);
  A.link.online = false;
  B.link.online = false;
  const sides = twoChanges(run.rng, file, readText(fileOf(A, file))!, meet);
  detail(run, `${await apply(run, A, file, sides[0], hows[0])}, ${await apply(run, B, file, sides[1], hows[1])}`);
  await sendOneFirst(run);
}

export interface Outside {
  path?: string;
  phase?: 'before' | 'after';
  /** The other device sends a change of the file first, so this send is stale. */
  otherFirst?: boolean;
  /** Then how the two changes meet; `any` leaves both to chance. */
  meet?: Meet | 'any';
  /** Called during the hold, before and after the outside write. */
  probe?(d: Device): void;
}

/** The other device's change of `path`, sent, then this one's, made on the copy from before it. */
async function bothWrite(run: Run, d: Device, other: Device, path: string, meet: Meet | 'any'): Promise<void> {
  if (meet === 'any') {
    await viaStore(run, other, path);
    await other.sync.tick();
    await viaStore(run, d, path);
    return;
  }
  await roomy(run, d, path);
  const [theirs, mine] = twoChanges(run.rng, path, readText(fileOf(d, path))!, meet);
  detail(run, await apply(run, other, path, theirs, 'append'));
  await other.sync.tick();
  detail(run, await apply(run, d, path, mine, 'append'));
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
  if (otherFirst) await bothWrite(run, d, other, path, o.meet ?? run.rng.weighted({ apart: 40, same: 20, any: 40 }));
  else await viaStore(run, d, path);
  await duringPut(run, d, phase, run.rng.chance(0.5), (sending) => {
    o.probe?.(d);
    applyEdit(run, d, sending);
    o.probe?.(d);
    run.events.outsideWrites += 1;
  });
  await settle(run);
}
