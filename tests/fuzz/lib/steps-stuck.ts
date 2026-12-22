// The steps about one thing that goes on failing on a device, or fails once and is not noticed:
// a save too big for a proxy, a queue of saves that are all refused, an op whose page is locked
// or cannot be fetched, a disk with no room for the journal, and a proxy's page in a file's place.
import path from 'node:path';
import { PATHS } from './content.ts';
import { fillDisk, lockFile } from './device-disk.ts';
import type { Answer } from './faults.ts';
import type { ListTallies } from './list-tallies.ts';
import { wordsIn } from './oracle.ts';
import { changeOn, crash, detail, fileOf, readText, runTick, say, type Run } from './run.ts';
import { clashesOf, rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { tick, twoDevices } from './steps-list.ts';
import { markByFile, stepMark, type Chapter } from './steps-ops.ts';
import type { Device } from './world.ts';

const PAGE = '<html><body><h1>Not now</h1></body></html>';
const TRIES = 5;
/** More than the ordinary text of any page here, and less than a picture. */
const TOO_BIG = 20_000;
const HTML = PATHS.filter((p) => p.endsWith('.html'));
const MARKED: Chapter[] = [['book-a', 'c1'], ['book-a', 'c2'], ['book-b', 'c1']];
const sidecarOf = ([book, id]: Chapter) => `.neo/${book}/chapters/${id}.json`;

export interface StuckStep {
  kind?: keyof typeof KINDS;
  d?: Device;
  path?: string;
  /** False leaves the fault out, and nothing else. */
  fails?: boolean;
  /** For a locked page: the server refused the op, or took it. */
  refused?: boolean;
}
interface Meeting { d: Device; other: Device; o: StuckStep; fails: boolean }

const fault = (run: Run, name: string, said: string) => run.found.violations.push(`${name} step ${run.steps.length}: ${said}`);
const onServer = async (run: Run, p: string) => (await run.world.serverFiles()).get(p)?.toString('utf8') ?? '';
const newest = (d: Device, p: string) => wordsIn(readText(fileOf(d, p)) ?? '').at(-1)!;
const adds = (run: Run, d: Device, p: string) =>
  changeOn(run, d, p, (before, mint) => ({ name: 'new paragraph', after: `${before ?? ''}<p>${mint()}</p>` })).then((said) => detail(run, `${d.name}: ${said} in ${p}`));

/** A picture goes into a page and a proxy will not take it; the writer takes it out and types on. */
async function bigSave(run: Run, { d, o, fails }: Meeting): Promise<boolean> {
  const p = o.path ?? run.rng.pick(HTML);
  await adds(run, d, p);
  await rest(run);
  const before = readText(fileOf(d, p))!;
  await changeOn(run, d, p, () => ({ name: 'picture', after: `${before}<p><img src="data:image/png;base64,${'A'.repeat(fails ? TOO_BIG : 50)}"></p>` }));
  detail(run, `${d.name} puts a picture of ${fails ? TOO_BIG : 50} bytes in ${p}, and a proxy refuses more than ${TOO_BIG}`);
  const met = run.world.tally.walled;
  d.link.wall = { path: p, answer: (_base, bytes) => ((bytes?.byteLength ?? 0) > TOO_BIG ? { status: 413, body: PAGE } : null) };
  try {
    await tick(run, d);
    await changeOn(run, d, p, () => ({ name: 'no picture', after: before }));
    await adds(run, d, p);
    const word = newest(d, p);
    for (let n = 0; n < TRIES; n += 1) { run.world.passTime(60_000); await tick(run, d); }
    if (!(await onServer(run, p)).includes(word)) fault(run, 'Blocked-By-Old-Save', `${word}, typed in ${p} after its picture was taken out, has not gone up in ${TRIES} ticks`);
  } finally { d.link.wall = null; }
  return !fails || run.world.tally.walled > met;
}

/**
 * What one tick may send while nothing is taken. A tick pushes twice and pulls once; a push that
 * gives up after five refusals in a row, with a look at the server after each, makes ten calls,
 * and the pull two or three. After a 429 it has been told to stop: one call for each part.
 */
const FLOOD = { refused: 24, limited: 4 };
const FILES = 40;

/** Every save is refused with many files waiting; how many calls one tick makes. Too slow for the random steps. */
export async function floodOf(run: Run, d: Device, status: Answer['status'] | null, files = FILES): Promise<number> {
  await rest(run);
  say(run, `${d.name} has ${files} files to send${status ? `, and every save is answered ${status}` : ''}`);
  d.link.online = false;
  for (let n = 1; n <= files; n += 1) await changeOn(run, d, `wiki/Flood-${n}.html`, (_before, mint) => ({ name: 'create', after: `<p>${mint()}</p>` }));
  d.link.online = true;
  if (status) d.link.wall = { path: null, answer: () => ({ status, body: PAGE }) };
  const before = run.world.tally.requests;
  try { await runTick(run, d, true); } finally { d.link.wall = null; }
  const made = run.world.tally.requests - before;
  const most = status === 429 ? FLOOD.limited : FLOOD.refused;
  detail(run, `${made} calls`);
  if (status && made > most) fault(run, 'Request-Flood', `${made} calls in one tick with every save answered ${status}, more than ${most}`);
  await settle(run);
  return made;
}

/** Two marks made offline, on two chapters, and a word of the other device's in a file of its own. */
async function queued(run: Run, { d, other }: Meeting): Promise<{ mine: Chapter; next: Chapter; p: string; word: string }> {
  const mine = run.rng.pick(MARKED);
  const next = run.rng.pick(MARKED.filter((c) => c !== mine));
  await rest(run);
  d.link.online = false;
  for (const chapter of [mine, next]) await stepMark(run, { d, chapter, fault: null });
  const p = 'wiki/Harbour.html';
  await adds(run, other, p);
  return { mine, next, p, word: newest(other, p) };
}

const isInjected = (err: unknown) => err instanceof Error && err.message.includes('harness: injected');
/** Ticks that may throw at what the harness did to the disk; how many did. */
async function ticks(run: Run, d: Device, n: number): Promise<number> {
  let threw = 0;
  for (let i = 0; i < n; i += 1) {
    run.world.passTime(60_000);
    try { await tick(run, d); } catch (err) { if (!isInjected(err)) throw err; threw += 1; }
  }
  return threw;
}

/** The page a queued op wrote cannot be written over when its answer comes. Everything else has to go on. */
async function lockedPage(run: Run, m: Meeting): Promise<boolean> {
  const { d, other } = m;
  const { mine, p, word } = await queued(run, m);
  const at = sidecarOf(mine);
  // so the server's copy is not the one here
  await markByFile(run, other, mine);
  await tick(run, other);
  d.link.online = true;
  const refused = m.o.refused ?? run.rng.chance(0.4);
  const lock = m.fails ? lockFile(fileOf(d, at), run.rng.pick(['EPERM', 'EBUSY'] as const)) : null;
  detail(run, `${at} is ${lock ? 'locked' : 'free'} on ${d.name}`);
  const kept = clashesOf(d).size;
  const met = run.world.tally.proxied;
  if (refused) refuseNextOp(run, d);
  let threw = 0;
  try { threw = await ticks(run, d, TRIES); } finally { lock?.release(); }
  if (!(readText(fileOf(d, p)) ?? '').includes(word)) fault(run, 'Pull-Stopped', `${word} of ${p} has not come down to ${d.name} in ${TRIES} ticks with ${at} locked; ${threw} threw`);
  const copies = clashesOf(d).size - kept;
  if (copies > 2) fault(run, 'Copy-Every-Tick', `${copies} copies kept on ${d.name} in ${TRIES} ticks with ${at} locked`);
  return (lock?.stopped() ?? 1) > 0 && (!refused || run.world.tally.proxied > met);
}

/** The server's own final word on the next op: the marks store knows no such kind of answer, so it comes from between. */
function refuseNextOp(run: Run, d: Device): void {
  const made = [...run.marks.marks.keys()].at(-2)!;
  run.marks.marks.delete(made);
  detail(run, `the server refuses the mark ${made}`);
  d.link.fault = { kind: 'proxy', after: 0, on: 'op', answer: { status: 413, body: '{"code":"bad_request","message":"no"}' } };
}

/** The file a sent op wrote is refused at every fetch. The ops behind it have to go out. */
async function refusedFetch(run: Run, m: Meeting): Promise<boolean> {
  const { d } = m;
  const { mine, next } = await queued(run, m);
  const at = sidecarOf(mine);
  const second = [...run.marks.marks.keys()].at(-1)!;
  const met = run.world.tally.walled;
  if (m.fails) d.link.wall = { path: at, on: 'get', answer: () => ({ status: 403, body: PAGE }) };
  detail(run, `every fetch of ${at} by ${d.name} is ${m.fails ? 'refused' : 'answered'}`);
  try { await ticks(run, d, TRIES); } finally { d.link.wall = null; }
  if (!(await onServer(run, sidecarOf(next))).includes(second)) fault(run, 'Queue-Stopped', `mark ${second} has not gone up in ${TRIES} ticks while the fetch of ${at} is refused`);
  return !m.fails || run.world.tally.walled > met;
}

/** The disk is full for the journal line of one write and has room again for the next one's; the device restarts, and the other has changed the second file. */
async function tornJournal(run: Run, { d, other, fails }: Meeting): Promise<boolean> {
  const [first, second] = ['wiki/Harbour.html', 'book-b/chapters/c1.html'];
  for (const p of [first, second]) await adds(run, d, p);
  await rest(run);
  d.link.online = false;
  const disk = fails ? fillDisk(path.join(d.root, '.neo-sync', 'journal.jsonl'), 40) : null;
  detail(run, `${d.name}'s disk ${fails ? 'is full for one write' : 'has room'}`);
  try { await adds(run, d, first); } finally { disk?.release(); }
  await adds(run, d, second);
  d.sync.saveIndex();
  say(run, `${d.name} restarts with its index saved`);
  crash(run, d);
  await adds(run, other, second);
  await tick(run, other);
  await tick(run, d);
  const { problems } = run.world;
  // the device's own line about what the harness tore
  problems.splice(0, problems.length, ...problems.filter((p) => !(fails && p.startsWith(`device ${d.name} logged sync journal: dropped unreadable line`))));
  return (disk?.stopped() ?? 1) > 0;
}

/** A page of a proxy's own is the answer to the fetch of a file the other device changed. */
async function proxyPage(run: Run, { d, other, o, fails }: Meeting): Promise<boolean> {
  const p = o.path ?? run.rng.pick(HTML);
  await adds(run, d, p);
  await rest(run);
  await adds(run, other, p);
  await tick(run, other);
  d.link.online = true;
  say(run, `${d.name} tick, ${fails ? `a page of a proxy's own the answer to its fetch of ${p}` : 'nothing in its way'}`);
  const met = run.world.tally.proxied;
  if (fails) d.link.fault = { kind: 'proxy', after: 0, on: 'get', path: p, answer: { status: 200, body: PAGE } };
  await runTick(run, d, true);
  if (readText(fileOf(d, p)) === PAGE) fault(run, 'Proxy-Page-Saved', `${d.name} has a proxy's page as ${p}`);
  return !fails || run.world.tally.proxied > met;
}

const KINDS = { bigSave, lockedPage, refusedFetch, tornJournal, proxyPage };
const TALLY: Record<keyof typeof KINDS, keyof ListTallies> = {
  bigSave: 'bigSaves', lockedPage: 'lockedPages', refusedFetch: 'refusedFetches', tornJournal: 'tornJournals', proxyPage: 'proxyPages',
};

export async function stepFailing(run: Run, o: StuckStep = {}): Promise<void> {
  const kind = o.kind ?? run.rng.weighted({ bigSave: 20, lockedPage: 25, refusedFetch: 15, tornJournal: 20, proxyPage: 20 });
  const [d, other] = twoDevices(run, o.d);
  await endStuck(run);
  say(run, `${kind} on ${d.name}`);
  await rest(run);
  if (await KINDS[kind](run, { d, other, o, fails: o.fails ?? true })) run.events[TALLY[kind]] += 1;
  await settle(run);
}
