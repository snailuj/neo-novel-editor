// The random steps of a history and how often each comes up. Each makes its random choices,
// writes itself into the step list, then acts.
import { PATHS } from './content.ts';
import {
  anyDevice, applyEdit, chooseFault, crash, createFile, duringPut, faultName, isSidecar, runTick, say, viaStore, type Run,
} from './run.ts';
import { chooseRace, opFault, stepCrossed, stepMark, stepRace, stepReply } from './steps-ops.ts';
import { stepClash, stepOutside, unlessNoRoom } from './steps-sync.ts';
import { endStuck, stepOrigin, stepStuck, stepSync } from './steps-git.ts';
import { stepMove, stepReorder } from './steps-move.ts';
import { stepStateDisk } from './steps-state.ts';
import { stepRefused } from './steps-proxy.ts';
import { stepDisk } from './steps-disk.ts';
import { stepInsert } from './steps-insert.ts';
import { stepOpOutside } from './steps-outside.ts';
import { stepShelve } from './steps-shelf.ts';
import { BOOKS } from './books.ts';
import { chaptersOn, stepChapter, stepList } from './steps-list.ts';
import { stepWords } from './steps-words.ts';
import { stepBlocked } from './steps-walls.ts';
import { stepStop } from './steps-crash.ts';
import { stepFailing } from './steps-stuck.ts';
import { stepRepeat } from './steps-repeat.ts';
import { stepTries } from './steps-tries.ts';
import { stepFree } from './steps-free.ts';
import { stepFootnote, stepThrow } from './steps-both.ts';
import { stepLate } from './steps-late.ts';
import { stepTrouble } from './steps-trouble.ts';
import { stepUndo } from './steps-undo.ts';
import { stepStale, stepTime, stepWindow } from './steps-window.ts';
import type { Device } from './world.ts';

/** A file to edit: one every history has, or any chapter the device lists. */
function anyFile(run: Run, d: Device): string {
  const chapters = run.rng.chance(0.3) ? BOOKS.flatMap((book) => chaptersOn(d, book)) : [];
  return chapters.length ? run.rng.pick(chapters) : run.rng.pick(PATHS);
}

async function stepEdit(run: Run): Promise<void> {
  const d = anyDevice(run);
  await createFile(run, d, anyFile(run, d));
}

function stepToggle(run: Run): void {
  const d = anyDevice(run);
  d.link.online = !d.link.online;
  say(run, `${d.name} goes ${d.link.online ? 'online' : 'offline'}`);
}

async function stepTick(run: Run): Promise<void> {
  const d = anyDevice(run);
  // with ops queued, as often as not the fault is one of theirs
  const fault = d.ops.pending() > 0 && run.rng.chance(0.5) ? opFault(run, 0.8) : chooseFault(run, 0.4);
  const save = run.rng.chance(0.7);
  say(run, `${d.name} tick${faultName(fault)}${save ? ' then save' : ''}`);
  d.link.fault = fault;
  await runTick(run, d, save);
}

/** A tick held at its first put while another write lands on the same device. */
export async function stepInterleave(run: Run): Promise<void> {
  const d = anyDevice(run);
  const first = run.rng.pick(PATHS);
  const phase = run.rng.pick(['before', 'after'] as const);
  const samePath = run.rng.chance(0.65);
  const other = run.rng.pick(PATHS);
  const fault = chooseFault(run, 0.25);
  const save = run.rng.chance(0.5);
  d.link.online = true;
  say(run, `${d.name} online, write then tick with a write while the first put is held ${phase} the server${faultName(fault)}${save ? ' then save' : ''}`);
  await viaStore(run, d, first);
  d.link.fault = fault;
  await duringPut(run, d, phase, save, async (sending) => {
    run.events.interleaved += 1;
    await viaStore(run, d, samePath && !isSidecar(sending) ? sending : other);
  });
}

function stepCrash(run: Run): void {
  const d = anyDevice(run);
  say(run, `${d.name} crashes without saving its index, and restarts`);
  crash(run, d);
}

function stepSave(run: Run): void {
  const d = anyDevice(run);
  say(run, `${d.name} saves its index`);
  d.sync.saveIndex();
}

function stepDiskCrash(run: Run): void {
  const d = anyDevice(run);
  const p = run.rng.pick(PATHS);
  say(run, `${d.name} crashes between a file write and its journal line, and restarts`);
  applyEdit(run, d, p);
  crash(run, d);
}

async function stepServerRestart(run: Run): Promise<void> {
  // the server will not start on a rebase it did not begin
  if (run.world.stuck === 'by-hand') await endStuck(run);
  say(run, 'server restarts');
  await run.world.restartServer();
  run.events.restarts += 1;
}

async function stepIdle(run: Run): Promise<void> {
  say(run, 'server idle commit');
  await run.world.idle();
  run.events.idles += 1;
}

const WEIGHTS = { edit: 44, toggle: 9, tick: 27, interleave: 7, crash: 4, save: 3, diskCrash: 4, restart: 3, idle: 4, clash: 4, outside: 3, mark: 7, reply: 6, crossed: 2, race: 3, origin: 4, sync: 4, stuck: 2, person: 2, move: 3, refused: 3, disk: 5, insert: 4, opOutside: 3, shelf: 3, chapter: 14, list: 8, words: 5, wall: 3, stop: 5, reorder: 2, state: 3, window: 12, stale: 3, time: 4, failing: 3, repeat: 3, undo: 6, tries: 7, trouble: 6, free: 9, footnote: 4, late: 4, throw: 4 };
export const STEP_KINDS = Object.keys(WEIGHTS);
/** The kinds that came last. Without them, and what they mix into other steps, a seed plays the history it played before they came. */
export const LATEST = ['footnote', 'late', 'throw'] as const;
/** Of those, the kinds whose doings come up inside other steps too (Run.mixed). */
export const MIXED = ['footnote', 'throw'] as const;
const STEPS: Record<keyof typeof WEIGHTS, (run: Run) => void | Promise<void>> = {
  edit: stepEdit, toggle: stepToggle, tick: stepTick, interleave: stepInterleave, crash: stepCrash,
  save: stepSave, diskCrash: stepDiskCrash, restart: stepServerRestart, idle: stepIdle, clash: (run) => stepClash(run), outside: (run) => stepOutside(run),
  mark: (run) => stepMark(run), reply: (run) => stepReply(run), crossed: stepCrossed, race: (run) => stepRace(run, chooseRace(run)),
  origin: (run) => stepOrigin(run), sync: stepSync, stuck: (run) => stepStuck(run), person: endStuck, move: async (run) => { await stepMove(run); }, refused: (run) => stepRefused(run), disk: (run) => stepDisk(run), insert: (run) => stepInsert(run), opOutside: (run) => stepOpOutside(run), shelf: (run) => stepShelve(run), reorder: (run) => stepReorder(run), state: (run) => stepStateDisk(run),
  chapter: (run) => stepChapter(run), list: (run) => stepList(run), words: (run) => stepWords(run), wall: (run) => stepBlocked(run), stop: (run) => stepStop(run),
  window: (run) => stepWindow(run), stale: (run) => stepStale(run), time: stepTime, failing: (run) => stepFailing(run), repeat: (run) => stepRepeat(run),
  undo: (run) => stepUndo(run), tries: (run) => stepTries(run), trouble: (run) => stepTrouble(run), free: async (run) => { await stepFree(run); },
  footnote: (run) => stepFootnote(run), late: (run) => stepLate(run), throw: (run) => stepThrow(run),
};

/** The kinds named are switched off, for a run that asks what the others reach without them. */
export function weightsWithout(off: readonly string[]): typeof WEIGHTS {
  for (const kind of off) if (!(kind in WEIGHTS)) throw new Error(`there is no step ${kind} to switch off`);
  return Object.fromEntries(Object.entries(WEIGHTS).map(([k, n]) => [k, off.includes(k) ? 0 : n])) as typeof WEIGHTS;
}

export async function randomStep(run: Run, weights = WEIGHTS): Promise<void> {
  const kind = run.rng.weighted(weights);
  run.drawn[kind] = (run.drawn[kind] ?? 0) + 1;
  await unlessNoRoom(run, () => STEPS[kind](run));
}
