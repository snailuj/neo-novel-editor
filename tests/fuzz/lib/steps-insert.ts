// The composite step about a reply lost between two inserts that sit side by side: one device
// puts a paragraph, item or tag in, its send lands and the reply is lost (or it dies before
// saving), the other device puts one in beside it and sends, then the first tries again. A
// change the other device made first leaves the lost send a merged one or a refused one.
import { insertBeside, type Edit, type Mint } from './content.ts';
import { changeAt, ROOM, tailOf } from './meet.ts';
import { wordsIn } from './oracle.ts';
import { change, crash, detail, fileOf, readText, runTick, say, viaStore, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { apply, roomy } from './steps-sync.ts';
import type { Device } from './world.ts';

/** Where the inserts go: a page's blocks, a list in a page, or the tag list of a JSON file. */
const PLACES = ['book-a/chapters/c1.html', 'book-b/chapters/c1.html', 'wiki/Harbour.html', 'library.json', 'book-a/book.json'] as const;

export interface InsertStep {
  d?: Device;
  path?: string;
  /** The other device changes a unit first, apart from the gap or touching it: the lost send is then merged or refused. */
  edge?: 'apart' | 'touching' | 'none';
  /** The other device inserts without having pulled the first insert. */
  blind?: boolean;
  /** For a blind insert: into the same gap, which is refused, or one apart, which merges. */
  gap?: 'same' | 'apart';
  lose?: 'drop-after' | 'crash-after';
  /** The first device writes another insert beside its own before trying again. */
  again?: boolean;
}

async function write(run: Run, d: Device, path: string, plan: (before: string, mint: Mint) => Edit): Promise<void> {
  await d.sync.write([''], () => {
    detail(run, `${d.name}: ${change(run, fileOf(d, path), path, d.name, (before, mint) => plan(before!, mint))}`);
  });
}

const wordsOfFile = (d: Device, path: string) => wordsIn(readText(fileOf(d, path)) ?? '');

/** A gap beside the unit holding `word`, the `at`th of the file's tail. */
interface Gap { at: number; word: string; side: 0 | 1; tail: string[] }

/** A gap with tail units to change on either side of it, near and far. */
function chooseGap(run: Run, d: Device, path: string): Gap {
  const tail = tailOf(path, readText(fileOf(d, path))!)!;
  const at = 4 + run.rng.int(ROOM - 7);
  return { at, word: tail[at], side: run.rng.chance(0.5) ? 1 : 0, tail };
}

/** The other device's change of a unit: with one unchanged between it and the gap, or next to the gap. */
async function atEdge(run: Run, other: Device, path: string, gap: Gap, edge: 'apart' | 'touching'): Promise<void> {
  const place = gap.at + gap.side;
  const near = run.rng.chance(0.5) ? place - 1 : place;
  const far = run.rng.chance(0.5) ? place - 2 : place + 1;
  // a tag put in next to the gap would leave it apart, so a tag list loses its neighbour
  const how = run.rng.chance(edge === 'touching' && path.endsWith('.json') ? 0 : 0.75) ? 'append' : 'delete';
  detail(run, await apply(run, other, path, changeAt(run.rng, path, gap.tail[edge === 'apart' ? far : near]), how));
}

/** The first device's insert, sent while the reply to it is lost; the other's edge change goes before it. */
async function lostInsert(run: Run, d: Device, other: Device, path: string, gap: Gap, o: Ways): Promise<string> {
  d.link.online = false;
  await write(run, d, path, (before, mint) => insertBeside(path, before, gap.word, gap.side, mint));
  const mine = wordsOfFile(d, path).find((w) => !wordsOfFile(other, path).includes(w))!;
  if (o.edge !== 'none') {
    await atEdge(run, other, path, gap, o.edge);
    other.link.online = true;
    await other.sync.tick();
  }
  d.link.online = true;
  d.link.fault = { kind: o.lose, after: 0, on: 'put' };
  say(run, `${d.name} tick, the reply to its put lost (${o.lose})`);
  await runTick(run, d, false);
  return mine;
}

type Ways = Required<Pick<InsertStep, 'edge' | 'blind' | 'gap' | 'lose' | 'again'>>;

const ways = (run: Run, o: InsertStep): Ways => ({
  edge: o.edge ?? run.rng.weighted({ none: 40, apart: 40, touching: 20 }), blind: o.blind ?? run.rng.chance(0.3),
  gap: o.gap ?? (run.rng.chance(0.5) ? 'apart' : 'same'),
  lose: o.lose ?? run.rng.pick(['drop-after', 'drop-after', 'crash-after'] as const), again: o.again ?? run.rng.chance(0.35),
});

/** Where the other device's unseen insert goes: the same gap, or the one three units along. */
function blindGap(gap: Gap, how: Ways['gap']): Gap {
  if (how === 'same') return gap;
  const at = gap.at + 3 < ROOM ? gap.at + 3 : gap.at - 3;
  return { ...gap, at, word: gap.tail[at] };
}

/** The other device's insert: beside the first one where it has arrived, else into a gap it chose without it. */
async function insertNext(run: Run, other: Device, path: string, gap: Gap, mine: string, how: Ways): Promise<void> {
  other.link.online = true;
  say(run, `${other.name} inserts beside it and ticks`);
  if (!how.blind) await other.sync.tick();
  detail(run, wordsOfFile(other, path).includes(mine) ? `${other.name} has ${mine}` : `${other.name} has not seen ${mine}`);
  const beside = how.blind ? blindGap(gap, how.gap) : { word: mine, side: run.rng.chance(0.5) ? 1 as const : 0 as const };
  await write(run, other, path, (before, mint) => insertBeside(path, before, beside.word, beside.side, mint));
  await runTick(run, other, true);
}

/** The first device tries again, sometimes having written another insert beside its own meanwhile. */
async function retry(run: Run, d: Device, path: string, mine: string, how: Ways): Promise<void> {
  if (how.again) {
    say(run, `${d.name} inserts again before it has tried again`);
    await write(run, d, path, (before, mint) => insertBeside(path, before, mine, run.rng.chance(0.5) ? 1 : 0, mint));
  }
  say(run, `${d.name} tries again`);
  if (how.lose === 'drop-after' && run.rng.chance(0.2)) crash(run, d);
  await runTick(run, d, true);
}

export async function stepInsert(run: Run, o: InsertStep = {}): Promise<void> {
  const { A, B } = run.world.devices;
  const d = o.d ?? (run.rng.chance(0.5) ? A : B);
  const other = d === A ? B : A;
  const path = o.path ?? run.rng.pick(PLACES);
  const how = ways(run, o);
  await endStuck(run);
  say(run, `${d.name} inserts in ${path} and loses the reply, then ${other.name} inserts beside it${how.blind ? ' without seeing it' : ''}`);
  await roomy(run, d, path);
  const gap = chooseGap(run, d, path);
  const mine = await lostInsert(run, d, other, path, gap, how);
  await insertNext(run, other, path, gap, mine, how);
  await retry(run, d, path, mine, how);
  run.events.insertSteps += 1;
  await settle(run);
}
