// The steps of a history. Each makes its random choices, writes itself into the step list,
// then acts, so the list names the step that failed.
import fs from 'node:fs';
import path from 'node:path';
import { edit, PATHS } from './content.ts';
import { DeviceCrash, type FaultKind, type Link } from './faults.ts';
import { note, type Ledger } from './oracle.ts';
import type { Rng } from './rng.ts';
import type { Device, Name, World } from './world.ts';

export interface Run {
  rng: Rng;
  world: World;
  ledger: Ledger;
  steps: string[];
  /** Words minted so far. */
  words: number;
  events: { crashes: number; restarts: number; idles: number; interleaved: number };
}

export function say(run: Run, text: string): void {
  run.steps.push(`${run.steps.length + 1}. ${text}`);
}
/** Adds what was only known once the step was under way. */
function detail(run: Run, text: string): void {
  run.steps[run.steps.length - 1] += ` [${text}]`;
}

function readText(file: string): string | null {
  try { return fs.readFileSync(file, 'utf8'); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** Swaps the file in by rename, as the store writes; null deletes it. */
function writeText(file: string, text: string | null): void {
  if (text === null) { fs.rmSync(file); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, text);
  fs.renameSync(`${file}.tmp`, file);
}

/** Plans one edit of the device's copy of `p`, records its words and writes it. */
function applyEdit(run: Run, d: Device, p: string): void {
  const file = path.join(d.root, ...p.split('/'));
  const before = readText(file);
  const made = edit(run.rng, p, before, () => `w${d.name}${++run.words}${run.rng.pick([...'bcdfghjkmnpqrstvxz'])}`);
  note(run.ledger, p, before, made.after);
  detail(run, `${made.name} ${p}`);
  writeText(file, made.after);
}

const viaStore = (run: Run, d: Device, p: string) => d.sync.write([''], () => applyEdit(run, d, p));

const anyDevice = (run: Run): Device => run.world.devices[run.rng.pick<Name>(['A', 'B'])];

function crash(run: Run, d: Device): void {
  run.world.restartDevice(d);
  run.events.crashes += 1;
}

function chooseFault(run: Run, p: number): Link['fault'] {
  if (!run.rng.chance(p)) return null;
  const kind = run.rng.pick<FaultKind>(['drop-before', 'drop-after', 'crash-after']);
  return { kind, after: run.rng.int(6) };
}
const faultName = (fault: Link['fault']) => (fault ? ` fault=${fault.kind}@${fault.after}` : '');

/** One tick. A crash fault ends the engine there; otherwise its index is saved if `save`, as its timer would. */
async function runTick(run: Run, d: Device, save: boolean): Promise<void> {
  try {
    await d.sync.tick();
  } catch (err) {
    if (!(err instanceof DeviceCrash)) throw err;
    detail(run, `${d.name} crashed`);
    crash(run, d);
    return;
  } finally {
    d.link.fault = null;
    d.link.pause = null;
  }
  if (save) d.sync.saveIndex();
}

export async function createFile(run: Run, d: Device, p: string): Promise<void> {
  say(run, `${d.name} write`);
  await viaStore(run, d, p);
}

async function stepEdit(run: Run): Promise<void> {
  await createFile(run, anyDevice(run), run.rng.pick(PATHS));
}

function stepToggle(run: Run): void {
  const d = anyDevice(run);
  d.link.online = !d.link.online;
  say(run, `${d.name} goes ${d.link.online ? 'online' : 'offline'}`);
}

async function stepTick(run: Run): Promise<void> {
  const d = anyDevice(run);
  const fault = chooseFault(run, 0.4);
  const save = run.rng.chance(0.7);
  say(run, `${d.name} tick${faultName(fault)}${save ? ' then save' : ''}`);
  d.link.fault = fault;
  await runTick(run, d, save);
}

/** A tick held at its first put while another write lands on the same device. */
async function stepInterleave(run: Run): Promise<void> {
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
  let release = () => {};
  let held: (p: string) => void = () => {};
  const reached = new Promise<string>((resolve) => { held = resolve; });
  d.link.pause = { phase, hit: (p) => { held(p); return new Promise<void>((resolve) => { release = resolve; }); } };
  const ticking = runTick(run, d, save);
  const sending = await Promise.race([reached, ticking.then(() => null)]);
  if (sending === null) { detail(run, 'no put'); return; }
  detail(run, `held ${sending}`);
  run.events.interleaved += 1;
  await viaStore(run, d, samePath ? sending : other);
  release();
  await ticking;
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
  say(run, 'server restarts');
  await run.world.restartServer();
  run.events.restarts += 1;
}

async function stepIdle(run: Run): Promise<void> {
  say(run, 'server idle commit');
  await run.world.idle();
  run.events.idles += 1;
}

const WEIGHTS = { edit: 44, toggle: 9, tick: 27, interleave: 7, crash: 4, save: 3, diskCrash: 4, restart: 3, idle: 4 };
const STEPS: Record<keyof typeof WEIGHTS, (run: Run) => void | Promise<void>> = {
  edit: stepEdit, toggle: stepToggle, tick: stepTick, interleave: stepInterleave, crash: stepCrash,
  save: stepSave, diskCrash: stepDiskCrash, restart: stepServerRestart, idle: stepIdle,
};

export async function randomStep(run: Run): Promise<void> {
  await STEPS[run.rng.weighted(WEIGHTS)](run);
}
