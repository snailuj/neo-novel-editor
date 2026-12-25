// The steps about one file the server never hears of: a proxy that refuses it every time, and an
// answer that says the file is stale while naming the version it was sent on. The rest of the
// library has to go on syncing. No server gives that second answer (server/tree.ts:71), so it is
// for scripts only.
import { chapterPath, isBookJson, parseBook } from './books.ts';
import { PATHS } from './content.ts';
import type { Link } from './faults.ts';
import { wordsIn, divergences, type Files } from './oracle.ts';
import { anyDevice, changeOn, detail, fileOf, readText, runTick, say, viaStore, type Run } from './run.ts';
import { clashesOf, copyOf, rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import type { Device } from './world.ts';

/** A cover is the file most likely to be too large. */
const COVER = 'book-a/cover.png';
const ROUNDS = 3;

export interface WallStep { d?: Device; path?: string; other?: string }

const but = (files: Files, p: string, held: ReadonlySet<string> = new Set()): Files => new Map([...files].filter(([at]) => at !== p && !held.has(at)));
const both = (run: Run) => Object.values(run.world.devices);
const elsewhere = (run: Run, p: string, given?: string) => given ?? run.rng.pick(PATHS.filter((at) => at !== p));

async function rounds(run: Run, n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) for (const d of both(run)) await runTick(run, d, run.rng.chance(0.5));
}

/**
 * The chapters the engine holds on a device while its `p` is refused: a delete that was pulled waits
 * for the device's own book.json, which may name the chapter (src/store/sync/engine.ts pullNow). It
 * is one that list does name, the server lacks, and nobody touched since the refusals began.
 */
function heldDeletes(p: string, { now, before, server }: Record<'now' | 'before' | 'server', Files>): Set<string> {
  if (!isBookJson(p)) return new Set();
  const [book] = p.split('/');
  const named = parseBook(now.get(p)?.toString('utf8') ?? null)?.chapterOrder ?? [];
  const untouched = (at: string) => { const was = before.get(at); return was !== undefined && now.get(at)?.equals(was) === true; };
  return new Set(named.map((id) => chapterPath(book, id)).filter((at) => !server.has(at) && untouched(at)));
}

/** Every other file has to be the same everywhere while `p` from `d` waits, but for the deletes that wait with it. `before`: the device's files when that began. */
export async function othersSynced(run: Run, p: string, d: Device, before: Files): Promise<void> {
  const server = await run.world.serverFiles();
  const copies = both(run).map((one): [string, Files] => {
    const now = copyOf(one);
    const held = one === d ? heldDeletes(p, { now, before, server }) : new Set<string>();
    return [one.name, but(now, p, held)];
  });
  const apart = divergences(but(server, p), Object.fromEntries(copies));
  if (apart.length) run.found.violations.push(`Blocked-By-One-File step ${run.steps.length}: while ${p} is refused, ${apart.join('; ')}`);
}

/** Sends of `p` from `d` meet `wall`, while the other files are written on both devices. `meanwhile` is told what `d` held as the wall went up. */
async function walled(run: Run, d: Device, p: string, wall: NonNullable<Link['wall']>, meanwhile: (before: Files) => Promise<void>): Promise<void> {
  const before = copyOf(d);
  d.link.wall = wall;
  try { await meanwhile(before); } finally { d.link.wall = null; }
}

/** A proxy answers 413 with a page of its own to every send of one file, until it is mended. */
export async function stepBlocked(run: Run, o: WallStep = {}): Promise<void> {
  const d = o.d ?? anyDevice(run);
  const p = o.path ?? (run.rng.chance(0.5) ? COVER : run.rng.pick(PATHS));
  await endStuck(run);
  say(run, `a proxy refuses ${p} from ${d.name} as too large, every time, while both devices write other files`);
  await rest(run);
  const met = run.world.tally.walled;
  await walled(run, d, p, { path: p, answer: () => ({ status: 413, body: '<html><body><h1>413 Request Entity Too Large</h1></body></html>' }) }, async (before) => {
    if (p === COVER) detail(run, await changeOn(run, d, p, (_before, mint) => ({ name: 'new cover', after: `cover ${mint()}\n` })));
    else await viaStore(run, d, p);
    for (const at of both(run)) await viaStore(run, at, elsewhere(run, p, o.other));
    await rounds(run, ROUNDS);
    await othersSynced(run, p, d, before);
  });
  if (run.world.tally.walled > met) run.events.blockedFiles += 1;
  await settle(run);
}

const staleOnItsBase = (base: string | null) => ({ status: 412 as const, body: JSON.stringify({ code: 'stale', message: 'the file has changed', version: base }) });

/** Whether every word is still in the device's copy or its clash folder. */
function keeps(d: Device, p: string, words: string[]): boolean {
  const held = new Set([readText(fileOf(d, p)) ?? '', ...[...clashesOf(d).values()].map(String)].flatMap(wordsIn));
  return words.every((w) => held.has(w));
}

/**
 * Each send of one file is answered 412 with the very version it was made on. The device must keep
 * its words, send what else it has, and not offer the same bytes again at every tick.
 */
export async function stepSameBase(run: Run, o: WallStep = {}): Promise<void> {
  const d = o.d ?? anyDevice(run);
  const p = o.path ?? run.rng.pick(PATHS);
  await endStuck(run);
  say(run, `every send of ${p} from ${d.name} is answered 412 with the version it was sent on`);
  await rest(run);
  if (readText(fileOf(d, p)) === null) { await viaStore(run, d, p); await rest(run); }
  const { tally } = run.world;
  const met = tally.walled;
  await walled(run, d, p, { path: p, answer: staleOnItsBase }, async (before) => {
    const had = wordsIn(readText(fileOf(d, p))!);
    await viaStore(run, d, p);
    const words = wordsIn(readText(fileOf(d, p)) ?? '').filter((w) => !had.includes(w));
    await viaStore(run, d, elsewhere(run, p, o.other));
    await rounds(run, 2);
    const sent = tally.walled;
    await rounds(run, ROUNDS);
    if (tally.walled > sent) run.found.violations.push(`Resent-Every-Tick step ${run.steps.length}: ${p} went out ${tally.walled - sent} more times in ${ROUNDS} ticks of ${d.name}`);
    if (!keeps(d, p, words)) run.found.violations.push(`Refused-Words-Gone step ${run.steps.length}: ${d.name} has kept ${words.join(',')} of ${p} nowhere`);
    await othersSynced(run, p, d, before);
  });
  if (tally.walled > met) run.events.sameBaseRefusals += 1;
  await settle(run);
}
