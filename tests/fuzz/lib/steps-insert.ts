// The composite step about a reply lost between two inserts that sit side by side: one device
// puts a paragraph, item or tag in, its send lands and the reply is lost (or it dies before
// saving), the other device puts one in beside it and sends, then the first tries again.
import { insertBeside, unitCount, unitHolding, editUnit, withBlocks, type Edit, type Mint } from './content.ts';
import { wordsIn } from './oracle.ts';
import { change, crash, detail, fileOf, readText, runTick, say, viaStore, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import type { Device } from './world.ts';

/** Where the inserts go: a page's blocks, a list in a page, or the tag list of a JSON file. */
const PLACES = ['book-a/chapters/c1.html', 'book-b/chapters/c1.html', 'wiki/Harbour.html', 'library.json', 'book-a/book.json'] as const;

export interface InsertStep {
  d?: Device;
  path?: string;
  /** The other device changes a neighbour of the gap first, so the lost send was a merged one. */
  edge?: boolean;
  /** The other device inserts without having pulled the first insert. */
  blind?: boolean;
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

/** A file on both devices with a few things to insert between. */
async function shared(run: Run, d: Device, path: string): Promise<void> {
  await rest(run);
  if (readText(fileOf(d, path)) === null) await viaStore(run, d, path);
  if (path.endsWith('.html')) await write(run, d, path, (before, mint) => withBlocks(run.rng, path, before, 3, mint, 'p'));
  else await write(run, d, path, (before, mint) => insertBeside(path, before, '', 1, mint));
  await rest(run);
}

/** A change of the unit holding `word`: the edge of the gap an insert goes into. */
async function atEdge(run: Run, d: Device, path: string, word: string): Promise<void> {
  const how = run.rng.chance(0.75) ? 'append' : 'delete';
  await write(run, d, path, (before, mint) => {
    const at = path.endsWith('.html') ? unitHolding(path, before, word) : unitCount(path, before) - 1;
    return editUnit(run.rng, path, before, Math.max(0, at), how, mint);
  });
}

interface Gap { word: string; side: 0 | 1 }

/** The first device's insert, sent while the reply to it is lost; the other's edge change goes before it. */
async function lostInsert(run: Run, d: Device, other: Device, path: string, gap: Gap, o: Ways): Promise<string> {
  d.link.online = false;
  await write(run, d, path, (before, mint) => insertBeside(path, before, gap.word, gap.side, mint));
  const mine = wordsOfFile(d, path).find((w) => !wordsOfFile(other, path).includes(w))!;
  if (o.edge) {
    await atEdge(run, other, path, gap.word);
    other.link.online = true;
    await other.sync.tick();
  }
  d.link.online = true;
  d.link.fault = { kind: o.lose, after: 0, on: 'put' };
  say(run, `${d.name} tick, the reply to its put lost (${o.lose})`);
  await runTick(run, d, false);
  return mine;
}

type Ways = Required<Pick<InsertStep, 'edge' | 'blind' | 'lose' | 'again'>>;

const ways = (run: Run, o: InsertStep): Ways => ({
  edge: o.edge ?? run.rng.chance(0.5), blind: o.blind ?? run.rng.chance(0.3),
  lose: o.lose ?? run.rng.pick(['drop-after', 'drop-after', 'crash-after'] as const), again: o.again ?? run.rng.chance(0.35),
});

/** The other device's insert: beside the first one where it has arrived, else into the same gap. */
async function insertNext(run: Run, other: Device, path: string, gap: Gap, mine: string, blind: boolean): Promise<void> {
  other.link.online = true;
  say(run, `${other.name} inserts beside it and ticks`);
  if (!blind) await other.sync.tick();
  detail(run, wordsOfFile(other, path).includes(mine) ? `${other.name} has ${mine}` : `${other.name} has not seen ${mine}`);
  const beside: Gap = blind ? gap : { word: mine, side: run.rng.chance(0.5) ? 1 : 0 };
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
  await shared(run, d, path);
  const gap: Gap = { word: run.rng.pick(wordsOfFile(d, path)), side: run.rng.chance(0.5) ? 1 : 0 };
  const mine = await lostInsert(run, d, other, path, gap, how);
  await insertNext(run, other, path, gap, mine, how.blind);
  await retry(run, d, path, mine, how);
  run.events.insertSteps += 1;
  await settle(run);
}
