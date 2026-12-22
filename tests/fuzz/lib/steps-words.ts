// The steps about words that come back: put back on one device while the other's older save is
// still on its way or was just refused, typed again after the other deleted them, and typed
// between scene breaks that are all alike.
import { BREAK, editUnit, paragraphUnits, unitHolding, withBlocks, type Edit, type Mint } from './content.ts';
import type { ListTallies } from './list-tallies.ts';
import { wordsIn } from './oracle.ts';
import { changeOn, detail, duringPut, fileOf, readText, runTick, say, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { tick, tickLosing, twoDevices, typeIn } from './steps-list.ts';
import type { Device } from './world.ts';

const PAGES = ['book-a/chapters/c1.html', 'book-a/chapters/c2.html', 'book-b/chapters/c1.html', 'wiki/Harbour.html'] as const;

export interface WordStep { kind?: keyof typeof KINDS; d?: Device; path?: string }
interface Meeting { d: Device; other: Device; path: string }

const textOn = (d: Device, path: string) => readText(fileOf(d, path)) ?? '';

async function write(run: Run, d: Device, path: string, plan: (before: string | null, mint: Mint) => Edit): Promise<void> {
  detail(run, `${d.name}: ${await changeOn(run, d, path, plan)}`);
}

/** The page on both devices, with at least `n` paragraphs of words. */
export async function sharedPage(run: Run, d: Device, path: string, n: number): Promise<string> {
  await write(run, d, path, (before, mint) => withBlocks(run.rng, path, before ?? '', n, mint, 'p'));
  await rest(run);
  return textOn(d, path);
}

/** Words put back must stand on the page: kept aside, the writer would have to go and find them. */
async function stillThere(run: Run, words: string[], path: string, by: Device): Promise<void> {
  const page = new Set(wordsIn((await run.world.serverFiles()).get(path)?.toString('utf8') ?? ''));
  const gone = words.filter((w) => !page.has(w));
  if (gone.length) run.found.violations.push(`Put-Back-Dropped step ${run.steps.length}: ${gone.join(',')}, put back by ${by.name}, not on ${path}`);
}

const takeOut = (run: Run, path: string, at: number) => (before: string | null, mint: Mint): Edit => editUnit(run.rng, path, before!, at, 'delete', mint);
const putBack = (text: string) => (): Edit => ({ name: 'put back', after: text });

const aParagraph = (run: Run, path: string, text: string) => run.rng.pick(paragraphUnits(path, text));
const missing = (from: string, now: string) => wordsIn(from).filter((w) => !wordsIn(now).includes(w));

/** `d` takes words out and hears no answer; the other device pulls that and puts them back; `d` sends again. */
async function beforeResend(run: Run, { d, other, path }: Meeting): Promise<boolean> {
  const full = await sharedPage(run, d, path, 3);
  await write(run, d, path, takeOut(run, path, aParagraph(run, path, full)));
  const lost = await tickLosing(run, d, 'drop-after', 'put', path, run.rng.chance(0.5));
  await tick(run, other);
  const words = missing(full, textOn(other, path));
  await write(run, other, path, putBack(full));
  await tick(run, other);
  await tick(run, d);
  await settle(run);
  await stillThere(run, words, path, other);
  return lost && words.length > 0;
}

/** `d` takes words out and sends; the other device's change of them is refused; `d` puts them back. */
async function afterClash(run: Run, { d, other, path }: Meeting): Promise<boolean> {
  const full = await sharedPage(run, d, path, 3);
  const at = aParagraph(run, path, full);
  other.link.online = false;
  await write(run, d, path, takeOut(run, path, at));
  await typeIn(run, other, path, at);
  await tick(run, d);
  const refused = run.world.tally.stale;
  await tick(run, other);
  const clashed = run.world.tally.stale > refused;
  const words = missing(full, textOn(d, path));
  await write(run, d, path, putBack(full));
  await tick(run, d);
  await settle(run);
  await stillThere(run, words, path, d);
  return clashed && words.length > 0;
}

/** One device deletes a paragraph; the other types it again, having seen the delete or not. */
async function retype(run: Run, { d, other, path }: Meeting): Promise<boolean> {
  const full = await sharedPage(run, d, path, 3);
  const at = aParagraph(run, path, full);
  const seen = run.rng.chance(0.5);
  other.link.online = false;
  await write(run, d, path, takeOut(run, path, at));
  const words = missing(full, textOn(d, path));
  await tick(run, d);
  if (seen) await tick(run, other);
  detail(run, `${other.name} ${seen ? 'has seen' : 'has not seen'} the delete`);
  await write(run, other, path, (before, mint) => {
    if (seen) return { name: 'type the paragraph again', after: full };
    const now = unitHolding(path, before!, words[0]);
    const without = editUnit(run.rng, path, before!, now, 'delete', mint).after!;
    return { name: 'type the paragraph anew', after: `${without}<p>${mint()} ${mint()}</p>` };
  });
  await tick(run, other);
  await settle(run);
  if (seen) await stillThere(run, words, path, other);
  return words.length > 0;
}

const BROKEN = `<p>${BREAK}</p>`;

/** What a writer does in a page of scenes: types in one, starts one, or adds or takes out a break. */
function sceneEdit(run: Run, path: string, before: string, mint: Mint): Edit {
  const how = run.rng.weighted({ type: 40, scene: 25, addBreak: 20, dropBreak: 15 });
  if (how === 'type') return editUnit(run.rng, path, before, aParagraph(run, path, before), 'append', mint);
  const parts = before.split(BROKEN);
  const at = 1 + run.rng.int(parts.length - 1 || 1);
  if (how === 'dropBreak' && parts.length > 2) return { name: `delete scene break ${at - 1}`, after: [...parts.slice(0, at - 1), parts.slice(at - 1, at + 1).join(''), ...parts.slice(at + 1)].join(BROKEN) };
  const scene = how === 'scene' ? `<p>${mint()}</p>` : '';
  return { name: how === 'scene' ? `new scene ${at}` : `add scene break ${at}`, after: [...parts.slice(0, at), scene, ...parts.slice(at)].join(BROKEN) };
}

/** A page of scenes with the same break between them; `d` types on while its send is held, the other having sent first or not. */
async function amongBreaks(run: Run, { d, other, path }: Meeting): Promise<boolean> {
  await write(run, d, path, (_before, mint) => ({ name: 'four scenes', after: Array.from({ length: 4 }, () => `<p>${mint()} ${mint()}</p>`).join(BROKEN) }));
  await rest(run);
  const scenes = (at: Device) => write(run, at, path, (before, mint) => sceneEdit(run, path, before!, mint));
  if (run.rng.chance(0.6)) {
    await scenes(other);
    await tick(run, other);
  }
  await scenes(d);
  say(run, `${d.name} tick, and it types on while its save is held`);
  const held = await duringPut(run, d, run.rng.pick(['before', 'after'] as const), run.rng.chance(0.5), () => scenes(d));
  await runTick(run, d, true);
  await settle(run);
  return held;
}

const KINDS = { beforeResend, afterClash, retype, amongBreaks };
const TALLY: Record<keyof typeof KINDS, keyof ListTallies> = {
  beforeResend: 'putBacksBeforeResend', afterClash: 'putBacksAfterClash', retype: 'retypes', amongBreaks: 'typedAmongBreaks',
};

export async function stepWords(run: Run, o: WordStep = {}): Promise<void> {
  const kind = o.kind ?? run.rng.weighted({ beforeResend: 30, afterClash: 25, retype: 20, amongBreaks: 25 });
  const [d, other] = twoDevices(run, o.d);
  const path = o.path ?? run.rng.pick(PAGES);
  await endStuck(run);
  say(run, `words of ${path}, ${kind}, ${d.name} first`);
  await rest(run);
  if (await KINDS[kind](run, { d, other, path })) run.events[TALLY[kind]] += 1;
}
