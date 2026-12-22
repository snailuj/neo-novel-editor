// The composite steps about moves: one device shifts blocks of a page offline while the other
// changes the same page and sends first, the changes apart or on the blocks shifted, then the
// offline one sends and the Dropped-Move rule is put to the bytes it left. And both devices
// move chapters of a book about, whose order the server merges whatever the moves.
import { editUnit, shift, unitHolding, wordBlocks, type Edit, type Mint, type Shift } from './content.ts';
import { tailOf } from './meet.ts';
import { droppedMoves, type MoveCase } from './moves.ts';
import { chaptered, droppedOrder, setOrder, swapped } from './order.ts';
import type { Files } from './oracle.ts';
import { change, detail, fileOf, readText, runTick, say, type Run } from './run.ts';
import { clashesOf, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { roomy } from './steps-sync.ts';
import type { Device } from './world.ts';

const PAGES = ['book-a/chapters/c1.html', 'book-a/chapters/c2.html', 'book-b/chapters/c1.html', 'wiki/Harbour.html'] as const;
const BOOKS = ['book-a', 'book-b'] as const;

/** Where the other device changes the page: a shifted block, one it may have gone past, or one apart from both. */
interface Theirs { at: 'moved' | 'passed' | 'apart'; how: 'append' | 'delete' | 'shift' }

export interface MoveStep { path?: string; hows?: Shift[]; theirs?: Theirs[] }

/** The paragraphs of the page's tail the shifts keep to, and those apart from them. */
interface Parts { shifted: string[]; apart: string[] }

const chooseHow = (run: Run): Shift => run.rng.weighted({ move: 40, swap: 40, copy: 20 });

/** As often as not every change is apart from the shifts; else each is on a block shifted or near. */
function chooseTheirs(run: Run): Theirs[] {
  const apart = run.rng.chance(0.5);
  return Array.from({ length: 1 + run.rng.int(2) }, () => ({
    at: apart ? 'apart' : run.rng.weighted({ moved: 65, passed: 35 }), how: run.rng.weighted({ append: 70, delete: 20, shift: 10 }),
  }));
}

/** Shifts `before` once for each of `hows`, gathering the words of the blocks moved. */
function shifts(run: Run, path: string, before: string, hows: Shift[], parts: Parts, moved: string[][]): Edit {
  let after = before;
  const names = hows.map((how) => {
    const made = shift(run.rng, path, after, how, new Set(parts.shifted));
    if (!made) return `no ${how}`;
    after = made.after!;
    moved.push(...made.moved);
    return made.name;
  });
  return { name: names.join(' and '), after };
}

/** The words a change of the other device may aim at. */
function targets(path: string, before: string, moved: string[][], at: Theirs['at'], parts: Parts): string[] {
  const words = moved.flat();
  if (at === 'moved') return words;
  if (at === 'apart') return parts.apart;
  const near = new Set(parts.shifted);
  return wordBlocks(path, before).filter((block) => block.some((w) => near.has(w)) && !block.some((w) => words.includes(w))).flat();
}

/** One of the other device's changes of `before`; a shift apart from the others moves or swaps, as a copy is never merged. */
function against(run: Run, path: string, before: string, moved: string[][], theirs: Theirs, parts: Parts, mint: Mint): Edit {
  if (theirs.how === 'shift') {
    const apart = theirs.at === 'apart';
    const among = new Set(apart ? parts.apart : parts.shifted);
    return shift(run.rng, path, before, run.rng.pick(apart ? ['move', 'swap'] as const : ['move', 'swap', 'copy'] as const), among) ?? { name: 'no shift', after: before };
  }
  const there = targets(path, before, moved, theirs.at, parts).filter((w) => unitHolding(path, before, w) >= 0);
  if (!there.length) return { name: 'nothing to change', after: before };
  return editUnit(run.rng, path, before, unitHolding(path, before, run.rng.pick(there)), theirs.how, mint);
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

/** The page on both devices, ending in paragraphs to shift among and others apart from them. */
async function sharedPage(run: Run, d: Device, path: string): Promise<{ base: string; parts: Parts }> {
  await roomy(run, d, path);
  const base = readText(fileOf(d, path))!;
  const tail = tailOf(path, base)!;
  // the first of the tail is left out, and two stand between the shifts and the rest
  return { base, parts: { shifted: tail.slice(1, 5), apart: tail.slice(7) } };
}

/** Returns what the rule was given, so a test can see it was the real thing. */
export async function stepMove(run: Run, o: MoveStep = {}): Promise<MoveCase> {
  const { A, B } = run.world.devices;
  const [mover, other] = run.rng.chance(0.5) ? [A, B] : [B, A];
  const path = o.path ?? run.rng.pick(PAGES);
  const hows = o.hows ?? Array.from({ length: run.rng.chance(0.3) ? 2 : 1 }, () => chooseHow(run));
  const theirs = o.theirs ?? chooseTheirs(run);
  await endStuck(run);
  say(run, `${mover.name} shifts blocks of ${path} offline while ${other.name} changes the page and sends first`);
  const { base, parts } = await sharedPage(run, mover, path);
  mover.link.online = false;
  const moved: string[][] = [];
  await write(run, mover, path, (before) => shifts(run, path, before, hows, parts, moved));
  const offline = readText(fileOf(mover, path))!;
  for (const one of theirs) await write(run, other, path, (before, mint) => against(run, path, before, moved, one, parts, mint));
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

export interface ReorderStep { book?: string; meet?: 'apart' | 'same' }

/**
 * Each device, offline, swaps two neighbouring chapters of a book: pairs apart, which both
 * stand, or pairs that touch, where the first sent stands and the other is in the sync report.
 */
export async function stepReorder(run: Run, o: ReorderStep = {}): Promise<void> {
  const { A, B } = run.world.devices;
  const [first, second] = run.rng.chance(0.5) ? [A, B] : [B, A];
  const book = o.book ?? run.rng.pick(BOOKS);
  const meet = o.meet ?? (run.rng.chance(0.5) ? 'apart' : 'same');
  await endStuck(run);
  say(run, `${first.name} and ${second.name} each move a chapter of ${book} offline, the moves ${meet === 'apart' ? 'apart' : 'touching'}; ${first.name} sends first`);
  const order = await chaptered(run, first, book);
  const n = order.length;
  const [mine, theirs] = meet === 'apart' ? [n - 6, n - 2] : [n - 5, n - 4];
  first.link.online = false;
  second.link.online = false;
  await setOrder(run, first, book, swapped(order, mine));
  await setOrder(run, second, book, swapped(order, theirs));
  detail(run, `${first.name} swaps at ${mine}, ${second.name} at ${theirs} of ${order.join()}`);
  for (const d of [first, second]) {
    d.link.online = true;
    await runTick(run, d, true);
  }
  run.events.reorderSteps += 1;
  await settle(run);
  const stands = meet === 'apart' ? swapped(swapped(order, mine), theirs) : swapped(order, mine);
  const dropped = meet === 'apart' ? null : swapped(order, theirs);
  for (const said of droppedOrder(await run.world.serverFiles(), book, stands, dropped)) run.found.violations.push(`Dropped-Order step ${run.steps.length}: ${said}`);
}
