// The librarian steps: a mark or a reply made through a device's ops queue, as the window makes
// one, under the faults an op can meet.
import path from 'node:path';
import { OpRefused } from '../../../src/store/sync/ops.ts';
import { DeviceCrash, orCrash, type Link } from './faults.ts';
import { anyDevice, chooseAnswer, crash, detail, fileOf, readText, reopen, runTick, say, writeText, type Run } from './run.ts';
import { rest } from './settle.ts';
import { endStuck } from './steps-git.ts';
import type { Device } from './world.ts';

export type Chapter = readonly [bookId: string, chId: string];
export const CHAPTERS: Chapter[] = [['book-a', 'c1'], ['book-a', 'c2'], ['book-b', 'c1']];
const sidecarOf = ([bookId, chId]: Chapter) => `.neo/${bookId}/chapters/${chId}.json`;

/**
 * A fault for the next op call: `slow`, the server applies it and answers after the client has
 * given up; `drop-after`, the reply is lost; `crash-after`, the device dies once it is sent.
 */
export function opFault(run: Run, p: number): Link['fault'] {
  if (!run.rng.chance(p)) return null;
  // a stuck server refuses, and the device can die before it hears that
  const kind = run.world.stuck && run.rng.chance(0.5) ? 'crash-after' : run.rng.pick(['slow', 'slow', 'drop-after', 'crash-after', 'drop-before', 'proxy'] as const);
  return { kind, after: 0, on: 'op', ...(kind === 'proxy' ? { answer: chooseAnswer(run) } : {}) };
}

const token = (run: Run, kind: 'm' | 'r', d: Device) => `${kind}${d.name}${++run.words}${run.rng.pick([...'bcdfghjkmnpqrstvxz'])}`;

/** One channel call as the window makes it. False when the server or the local copy refused it, so nothing is owed. */
async function callOp(run: Run, d: Device, channel: string, payload: unknown, fault: Link['fault']): Promise<boolean> {
  d.link.fault = fault;
  try {
    await orCrash(d.link, () => d.ops.call(channel, payload));
  } catch (err) {
    if (err instanceof DeviceCrash) {
      detail(run, `${d.name} crashed${err.refused ? ' before hearing it was refused' : ''}`);
      crash(run, d);
      if (err.refused) run.events.opsRefused += 1;
      return !err.refused;
    }
    // the server's refusal, or the local handler finding no such mark
    if (!(err instanceof OpRefused) && !(err instanceof RangeError)) throw err;
    detail(run, `refused: ${err.message}`);
    run.events.opsRefused += 1;
    return false;
  } finally {
    d.link.fault = null;
  }
  return true;
}

const describe = (d: Device, fault: Link['fault']) => `${d.link.online ? '' : ' offline'}${fault ? ` fault=${fault.kind}` : ''}`;

export interface MarkStep { d?: Device; chapter?: Chapter; fault?: Link['fault'] }

export async function stepMark(run: Run, o: MarkStep = {}): Promise<void> {
  const d = o.d ?? anyDevice(run);
  const chapter = o.chapter ?? run.rng.pick(CHAPTERS);
  const fault = o.fault === undefined ? opFault(run, 0.35) : o.fault;
  const made = token(run, 'm', d);
  say(run, `${d.name}${describe(d, fault)} adds a mark ${made} to ${chapter.join('/')}`);
  run.marks.marks.set(made, sidecarOf(chapter));
  const [bookId, chId] = chapter;
  const anchor = { exact: 'quoted', prefix: '', suffix: '', pIdx: 0, off: 0 };
  if (!await callOp(run, d, 'marks.add', { bookId, chId, kind: 'comment', anchor, body: `note ${made}` }, fault)) run.marks.marks.delete(made);
  else run.events.marksAdded += 1;
}

interface Held { chapter: Chapter; markId: string; meant: string }

const otherThan = (run: Run, d: Device) => (d === run.world.devices.A ? run.world.devices.B : run.world.devices.A);

/**
 * A mark put into the device's sidecar file itself, with no op: the way a mark travels when its
 * op could not be held, or a merge wrote it. The device then sends the sidecar as a file.
 */
export async function markByFile(run: Run, d: Device, chapter: Chapter): Promise<string> {
  let made = '';
  await d.sync.write([''], () => { made = markOutside(run, d, chapter); });
  return made;
}

/** The same mark written by another program: straight to the disk, so the store does not hear of it. */
export function markOutside(run: Run, d: Device, chapter: Chapter): string {
  const made = token(run, 'm', d);
  const file = fileOf(d, sidecarOf(chapter));
  const data = JSON.parse(readText(file) ?? '{"version":1,"marks":[]}') as { marks: unknown[] };
  const id = `m-file-${made.toLowerCase()}`;
  const at = '2027-01-02T00:00:00.000Z';
  data.marks.push({
    id, kind: 'comment', anchor: { exact: 'quoted', prefix: '', suffix: '', pIdx: 0, off: 0, commit: null }, state: 'open',
    created: { who: 'author', at }, thread: [{ id: `${id}-0`, who: 'author', at, body: `note ${made}` }], history: [],
  });
  writeText(file, `${JSON.stringify(data, null, 2)}\n`);
  run.marks.marks.set(made, sidecarOf(chapter));
  return made;
}

/** A mark on its way: the call itself or, with the mark made offline first, the tick that sends the queue. */
export async function markOnItsWay(run: Run, d: Device, chapter: Chapter, queued: boolean): Promise<() => Promise<unknown>> {
  if (!queued) return () => stepMark(run, { d, chapter, fault: null });
  d.link.online = false;
  await stepMark(run, { d, chapter, fault: null });
  d.link.online = true;
  say(run, `${d.name} tick, sending its queue`);
  return () => runTick(run, d, run.rng.chance(0.5));
}

export interface RaceStep {
  d?: Device;
  chapter?: Chapter;
  queued?: boolean;
  /** The server dies at this file operation of the op's second run, the first having met a stale write. */
  die?: number;
  /** Called while the op is held, after the other device's send. */
  probe?(): Promise<void>;
}

/** How a history's race goes, where the caller has not said. */
export const chooseRace = (run: Run): RaceStep => ({
  queued: run.rng.chance(0.4),
  die: run.rng.chance(0.35) ? run.rng.int(7) : undefined,
});

/** Lets the held op go on, to the server's death when the step asks for one. */
async function runOn(run: Run, d: Device, adding: Promise<unknown>, release: () => void, die: number | undefined): Promise<void> {
  if (die !== undefined) {
    detail(run, `the server dies at call ${die} of the second run`);
    run.world.armDisk({ mode: 'die', after: die });
  }
  release();
  await adding;
  run.world.armDisk(null);
  if (!run.world.serverDead()) return;
  await reopen(run);
  say(run, `${d.name} tries again`);
  await runTick(run, d, true);
}

/**
 * The server holds a mark op between its read of the sidecar and its write, while the other
 * device sends that sidecar with a mark of its own.
 */
export async function stepRace(run: Run, o: RaceStep = {}): Promise<void> {
  const d = o.d ?? anyDevice(run);
  const other = otherThan(run, d);
  const chapter = o.chapter ?? run.rng.pick(CHAPTERS);
  await endStuck(run);
  say(run, `the server holds ${d.name}'s ${o.queued ? 'queued ' : ''}mark op on ${chapter.join('/')} between read and write while ${other.name} sends that sidecar`);
  await rest(run);
  const work = await markOnItsWay(run, d, chapter, o.queued ?? false);
  const hold = run.world.holdNextOp();
  const adding = work();
  const held = await Promise.race([hold.reached.then(() => true), adding.then(() => false)]);
  if (held) {
    const theirs = await markByFile(run, other, chapter);
    await other.sync.tick();
    detail(run, `${other.name} sent mark ${theirs}`);
    await o.probe?.();
    run.events.opRaces += 1;
  } else detail(run, 'not held');
  await runOn(run, d, adding, hold.release, held ? o.die : undefined);
}

/** The marks a device holds that a history made. */
function marksOn(d: Device): Held[] {
  return CHAPTERS.flatMap((chapter) => {
    const text = readText(path.join(d.root, ...sidecarOf(chapter).split('/')));
    const marks = text === null ? [] : (JSON.parse(text) as { marks: { id: string; thread: { body: string }[] }[] }).marks;
    return marks.flatMap((m) => {
      const meant = /m[AB]\d+[a-z]/.exec(m.thread[0]?.body ?? '')?.[0];
      return meant ? [{ chapter, markId: m.id, meant }] : [];
    });
  });
}

export interface ReplyStep { d?: Device; fault?: Link['fault']; to?: string }

/** A reply to one of the marks the device can see; with none, a mark is added instead. */
export async function stepReply(run: Run, o: ReplyStep = {}): Promise<void> {
  const d = o.d ?? anyDevice(run);
  const held = marksOn(d).filter((m) => o.to === undefined || m.meant === o.to);
  if (!held.length) return stepMark(run, { d, fault: o.fault });
  const { chapter, markId, meant } = run.rng.pick(held);
  const fault = o.fault === undefined ? opFault(run, 0.35) : o.fault;
  const made = token(run, 'r', d);
  say(run, `${d.name}${describe(d, fault)} replies ${made} to mark ${meant} in ${chapter.join('/')}`);
  run.marks.replies.set(made, { meant, path: sidecarOf(chapter) });
  const [bookId, chId] = chapter;
  if (!await callOp(run, d, 'marks.reply', { bookId, chId, markId, body: `re ${made}` }, fault)) run.marks.replies.delete(made);
  else run.events.replies += 1;
}

/**
 * A device marks and replies offline while the other marks the same chapter online; then the
 * first comes back and sends its queue.
 */
export async function stepCrossed(run: Run): Promise<void> {
  const d = anyDevice(run);
  const other = otherThan(run, d);
  const chapter = run.rng.pick(CHAPTERS);
  await endStuck(run);
  say(run, `${d.name} goes offline to mark and reply in ${chapter.join('/')} while ${other.name} marks it`);
  await rest(run);
  d.link.online = false;
  await stepMark(run, { d, chapter, fault: null });
  const mine = [...run.marks.marks.keys()].at(-1)!;
  await stepReply(run, { d, fault: null, to: mine });
  await stepMark(run, { d: other, chapter, fault: null });
  d.link.online = true;
  say(run, `${d.name} comes back and sends its queue`);
  await d.sync.tick();
}
