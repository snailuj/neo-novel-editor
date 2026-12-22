// The composite step about moved and copied blocks: one device shifts blocks of a page offline
// while the other changes the same blocks and sends first, then the offline one sends and the
// Dropped-Move rule is put to the bytes it left.
import { editUnit, shift, unitCount, unitHolding, withBlocks, wordBlocks, type Edit, type Mint, type Shift } from './content.ts';
import { droppedMoves, type MoveCase } from './moves.ts';
import type { Files } from './oracle.ts';
import { change, detail, fileOf, readText, runTick, say, viaStore, type Run } from './run.ts';
import { clashesOf, rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import type { Device } from './world.ts';

const PAGES = ['book-a/chapters/c1.html', 'book-a/chapters/c2.html', 'book-b/chapters/c1.html', 'wiki/Harbour.html'] as const;
const HOWS: Shift[] = ['move', 'swap', 'copy'];

/** Where the other device changes the page: a moved block mostly, else one it went past. */
interface Theirs { at: 'moved' | 'passed'; how: 'append' | 'delete' | 'shift' }

export interface MoveStep { path?: string; hows?: Shift[]; theirs?: Theirs[] }

const chooseTheirs = (run: Run): Theirs[] => Array.from({ length: 1 + run.rng.int(2) }, () => ({
  at: run.rng.chance(0.65) ? 'moved' : 'passed', how: run.rng.weighted({ append: 70, delete: 20, shift: 10 }),
}));

/** Shifts `before` once for each of `hows`, gathering the words of the blocks moved. */
function shifts(run: Run, path: string, before: string, hows: Shift[], moved: string[][]): Edit {
  let after = before;
  const names = hows.map((how) => {
    const made = shift(run.rng, path, after, how);
    if (!made) return `no ${how}`;
    after = made.after!;
    moved.push(...made.moved);
    return made.name;
  });
  return { name: names.join(' and '), after };
}

/** One of the other device's changes of `before`, aimed at a moved block or one it went past. */
function against(run: Run, path: string, before: string, moved: string[][], theirs: Theirs, mint: Mint): Edit {
  if (theirs.how === 'shift') return shift(run.rng, path, before, run.rng.pick(HOWS)) ?? { name: 'no shift', after: before };
  const words = moved.flat();
  const near = theirs.at === 'moved' ? words : wordBlocks(path, before).flat().filter((w) => !words.includes(w));
  const at = near.length ? unitHolding(path, before, run.rng.pick(near)) : -1;
  if (at < 0 && unitCount(path, before) === 0) return { name: 'nothing to change', after: before };
  return editUnit(run.rng, path, before, at < 0 ? 0 : at, theirs.how, mint);
}

/** A write of `path` on `d` through its store, planned as `change` plans one. */
async function write(run: Run, d: Device, path: string, plan: (before: string, mint: Mint) => Edit): Promise<void> {
  await d.sync.write([''], () => {
    detail(run, `${d.name}: ${change(run, fileOf(d, path), path, d.name, (before, mint) => plan(before!, mint))}`);
  });
}

/** Every mark in the server's sidecars, by id. */
function marksIn(server: Files): Map<string, { proposed?: string }> {
  const marks = [...server].filter(([p]) => p.startsWith('.neo/') && p !== '.neo/sync-report.json')
    .flatMap(([, bytes]) => (JSON.parse(bytes.toString('utf8')) as { marks?: { id: string; proposed?: string }[] }).marks ?? []);
  return new Map(marks.map((m) => [m.id, m]));
}

/** The page on both devices, holding at least four blocks of words. */
async function sharedPage(run: Run, d: Device, path: string): Promise<string> {
  await rest(run);
  if (readText(fileOf(d, path)) === null) await viaStore(run, d, path);
  await write(run, d, path, (before, mint) => withBlocks(run.rng, path, before, 4, mint));
  await rest(run);
  return readText(fileOf(d, path))!;
}

/** Returns what the rule was given, so a test can see it was the real thing. */
export async function stepMove(run: Run, o: MoveStep = {}): Promise<MoveCase> {
  const { A, B } = run.world.devices;
  const [mover, other] = run.rng.chance(0.5) ? [A, B] : [B, A];
  const path = o.path ?? run.rng.pick(PAGES);
  const hows = o.hows ?? Array.from({ length: run.rng.chance(0.3) ? 2 : 1 }, () => run.rng.pick(HOWS));
  const theirs = o.theirs ?? chooseTheirs(run);
  await endStuck(run);
  say(run, `${mover.name} shifts blocks of ${path} offline while ${other.name} changes them and sends first`);
  const base = await sharedPage(run, mover, path);
  mover.link.online = false;
  const moved: string[][] = [];
  await write(run, mover, path, (before) => shifts(run, path, before, hows, moved));
  const offline = readText(fileOf(mover, path))!;
  for (const change of theirs) await write(run, other, path, (before, mint) => against(run, path, before, moved, change, mint));
  const changed = readText(fileOf(other, path))!;
  await other.sync.tick();
  const had = marksIn(await run.world.serverFiles());
  mover.link.online = true;
  await runTick(run, mover, true);
  await settle(run);
  run.events.moveSteps += 1;
  const server = await run.world.serverFiles();
  const keptAside = [...clashesOf(mover)].filter(([p]) => p.endsWith(`/${path}`)).map(([, bytes]) => bytes.toString('utf8'));
  const proposed = [...marksIn(server)].flatMap(([id, m]) => (had.has(id) || m.proposed === undefined ? [] : [m.proposed]));
  const merged = server.get(path)?.toString('utf8') ?? '';
  const judged = { path, base, offline, other: changed, merged, proposed, keptAside, moved };
  for (const words of droppedMoves(judged)) {
    run.found.violations.push(`Dropped-Move step ${run.steps.length}: ${words}, moved on ${mover.name} in ${path}`);
  }
  return judged;
}
