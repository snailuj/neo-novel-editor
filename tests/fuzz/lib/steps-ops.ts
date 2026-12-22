// The librarian steps: a mark or a reply made through a device's ops queue, as the window makes
// one, under the faults an op can meet.
import path from 'node:path';
import { OpRefused } from '../../../src/store/sync/ops.ts';
import { DeviceCrash, type Link } from './faults.ts';
import { anyDevice, crash, detail, readText, say, type Run } from './run.ts';
import { rest } from './settle.ts';
import type { Device } from './world.ts';

type Chapter = readonly [bookId: string, chId: string];
const CHAPTERS: Chapter[] = [['book-a', 'c1'], ['book-a', 'c2'], ['book-b', 'c1']];
const sidecarOf = ([bookId, chId]: Chapter) => `.neo/${bookId}/chapters/${chId}.json`;

/**
 * A fault for the next op call: `slow`, the server applies it and answers after the client has
 * given up; `drop-after`, the reply is lost; `crash-after`, the device dies once it is sent.
 */
export function opFault(run: Run, p: number): Link['fault'] {
  if (!run.rng.chance(p)) return null;
  return { kind: run.rng.pick(['slow', 'slow', 'drop-after', 'crash-after', 'drop-before'] as const), after: 0, on: 'op' };
}

const token = (run: Run, kind: 'm' | 'r', d: Device) => `${kind}${d.name}${++run.words}${run.rng.pick([...'bcdfghjkmnpqrstvxz'])}`;

/** One channel call as the window makes it. False when the window was told it was refused. */
async function callOp(run: Run, d: Device, channel: string, payload: unknown, fault: Link['fault']): Promise<boolean> {
  d.link.fault = fault;
  try {
    await d.ops.call(channel, payload);
  } catch (err) {
    if (err instanceof DeviceCrash) {
      detail(run, `${d.name} crashed`);
      crash(run, d);
      return true;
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
  const other = d === run.world.devices.A ? run.world.devices.B : run.world.devices.A;
  const chapter = run.rng.pick(CHAPTERS);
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
