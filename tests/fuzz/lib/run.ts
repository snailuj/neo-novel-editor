// One history under way: its world, its ledger and its step list, and the moves the steps are
// made of. Each step writes itself into the list, then acts, so the list names what failed.
import path from 'node:path';
import type { Aside } from './aside.ts';
import { BOOKS, chapterIn, isBookJson, parseBook, readText, rebuiltBook, writesFor } from './books.ts';
import { noSplit, type KeptSplit } from './clashes.ts';
import { edit, type Edit, type Mint } from './content.ts';
import { BODIES, DeviceCrash, orCrash, STATUSES, type Answer, type CallName, type FaultKind, type Link } from './faults.ts';
import { noted } from './footnotes.ts';
import { newGone, wrote, type Gone } from './gone.ts';
import { knows, rests, sending } from './heard.ts';
import { newLimits, writtenIn, type Limits } from './limits.ts';
import { newListTallies, type ListTallies } from './list-tallies.ts';
import { refusedSend, tookSend } from './old-copy.ts';
import { newMarkLedger, type MarkLedger } from './marks.ts';
import { newLedger, note, putBackBeside, wordsIn, type Counts, type Ledger } from './oracle.ts';
import { rng, type Rng } from './rng.ts';
import { newThrown, type Thrown } from './thrown.ts';
import type { Seen } from './violations.ts';
import { copyOn, reopen as reopenWindow, wroteItself, type Windows } from './window.ts';
import { dies } from './window-leave.ts';
import { openWorld, type Device, type World, type WorldOptions } from './world.ts';
import type { FreeOp } from './steps-free.ts';

/** How often each thing happened in a history. */
export interface Tallies extends ListTallies {
  crashes: number; restarts: number; idles: number; interleaved: number; clashSteps: number; outsideWrites: number;
  marksAdded: number; replies: number; opsRefused: number; opRaces: number;
  syncs: number; originCommits: number; stuck: number; stuckWrites: number;
  moveSteps: number; refusedRetries: number; diskSteps: number; serverDeaths: number; insertSteps: number; opOutsides: number; shelfSteps: number; reorderSteps: number; stateFaults: number;
}

export const newTallies = (): Tallies => ({ crashes: 0, restarts: 0, idles: 0, interleaved: 0, clashSteps: 0, outsideWrites: 0, marksAdded: 0, replies: 0, opsRefused: 0, opRaces: 0, syncs: 0, originCommits: 0, stuck: 0, stuckWrites: 0, moveSteps: 0, refusedRetries: 0, diskSteps: 0, serverDeaths: 0, insertSteps: 0, opOutsides: 0, shelfSteps: 0, reorderSteps: 0, stateFaults: 0, ...newListTallies() });

export interface Findings extends Seen {
  counts: Counts | null;
  /** The chapter lists' faults at the last settle. */
  lists: Set<string>;
  /** Words found only in chapters no list names. */
  hidden: Set<string>;
  /** The chapters a window kept closed for too long. */
  stuck: Set<string>;
  /** counts.keptOnDeviceOnly, split by why each word is only there. */
  kept: KeptSplit;
}

export interface Run {
  rng: Rng;
  world: World;
  ledger: Ledger;
  steps: string[];
  /** Words minted so far. */
  words: number;
  events: Tallies;
  /** How often each kind of random step came up. */
  drawn: Record<string, number>;
  found: Findings;
  marks: MarkLedger;
  /** The text each deleted chapter had when it was last deleted. */
  removed: Map<string, string>;
  /** Chapters the devices added so far. */
  chapters: number;
  gone: Gone;
  /** Each device's open window on each book. */
  windows: Windows;
  /** The doublings no fix is coming for. */
  limits: Limits;
  /** Words a stale window took off the disk, and how. */
  unseen: Map<string, string>;
  /** For each word a twin chapter was made with, which one: a hint for whoever traces a word doubled. */
  twins: Map<string, string>;
  /** The entries the devices put in Darlings. */
  aside: Aside;
  /** For each word that went to Darlings with its whole chapter: which one, and who sent it. */
  sent: Map<string, { p: string; by: string }>;
  /** Words deleted from Darlings forever since the last settle, while a page held them too. */
  besidePage: Set<string>;
  /** The entries thrown away from Darlings. */
  thrown: Thrown;
  /** What each free stretch so far did, and the one to be played with other things in it. */
  stretches: FreeOp[][];
  replay: { nth: number; ops: readonly FreeOp[] } | null;
  /** The kinds of step whose doings come up inside other steps too: in a seeded history alone, as a script does only what it says. */
  mixed: ReadonlySet<string>;
}

/** The world of a seeded history: one in four has a third device. */
export const worldOf = (seed: number): WorldOptions => ({ three: rng(seed ^ 0x3c3c3c).chance(0.25) });

export async function newRun(seed: number, options?: WorldOptions): Promise<Run> {
  const world = await openWorld(options);
  // each device starts with the library's books
  for (const d of world.all) await d.sync.tick();
  const run: Run = {
    rng: rng(seed), world, ledger: newLedger(), steps: [], words: 0,
    events: newTallies(), drawn: {},
    marks: newMarkLedger(), removed: new Map(), chapters: 0, gone: newGone(), windows: new Map(), limits: newLimits(), unseen: new Map(), twins: new Map(), aside: new Map(), sent: new Map(), besidePage: new Set(), thrown: newThrown(), stretches: [], replay: null, mixed: new Set(),
    found: { violations: [], lost: new Set(), duplicated: new Set(), lists: new Set(), hidden: new Set(), stuck: new Set(), counts: null, kept: noSplit() },
  };
  run.gone.onEdit = (p, who) => { const d = world.all.find((one) => one.name === who); if (d) writtenIn(run.limits, p, { who, copy: copyOn(d, chapterIn(p)!.book), knew: knows(run.gone.heard, p, who) }); };
  const roots = new Map([['server', path.join(world.repo, 'library')], ...world.all.map((d) => [d.name, d.root] as const)]);
  Object.assign(run.gone.heard, { devices: world.all.map((d) => d.name), text: (copy: string, p: string) => readText(path.join(roots.get(copy)!, ...p.split('/'))) });
  world.onSend = (name, p, text) => {
    const has = sending(run.gone.heard, p, name);
    return () => { has(); if (text !== null) tookSend(run.limits, p, world.all.find((d) => d.name === name)!, text); };
  };
  world.onRefusal = (name, p, text) => refusedSend(run.limits, p, name, text);
  for (const d of world.all) for (const book of BOOKS) reopenWindow(run, d, book);
  return run;
}

export function say(run: Run, text: string): void {
  run.steps.push(`${run.steps.length + 1}. ${text}`);
}
/** Adds what was only known once the step was under way. */
export function detail(run: Run, text: string): void {
  run.steps[run.steps.length - 1] += ` [${text}]`;
}

/** A marks sidecar: only the marks store writes one, so no random edit goes into it. */
export const isSidecar = (p: string) => p.startsWith('.neo/');

export const fileOf = (d: Device, p: string) => path.join(d.root, ...p.split('/'));

export { readText, writeText } from './books.ts';

export const mintFor = (run: Run, who: string): Mint => () => `w${who}${++run.words}${run.rng.pick([...'bcdfghjkmnpqrstvxz'])}`;

export type Plan = (before: string | null, mint: Mint) => Edit;

/** The text of the chapters beside this one that the list on the same disk names. */
function otherChapters(file: string, p: string): string {
  const id = chapterIn(p)?.id;
  if (id === undefined) return '';
  const order = parseBook(readText(path.join(path.dirname(path.dirname(file)), 'book.json')))?.chapterOrder ?? [];
  return order.filter((c) => c !== id).map((c) => readText(path.join(path.dirname(file), `${c}.html`)) ?? '').join('\n');
}

/** What a writer typed in the chapter `p`, with a word of it in a footnote where one is drawn. */
export function withNote(run: Run, p: string, before: string, after: string): string {
  const made = run.mixed.has('footnote') && chapterIn(p) ? noted(run.rng, before, after) : null;
  if (!made) return after;
  run.events.footnotesTyped += 1;
  detail(run, `${made.word} is in a footnote, ${made.how}`);
  return made.html;
}

/** The edit as planned, with a footnote in it where a writer typed and one is drawn. */
const drawn = (run: Run, p: string, before: string | null, made: Edit): Edit =>
  (made.typed && made.after !== null ? { ...made, after: withNote(run, p, before ?? '', made.after) } : made);

/** Plans one change of the file `p` at `file` and records its words; `said` is its name and the words it added. */
function planned(run: Run, file: string, p: string, who: string, plan: Plan): { said: string; writes: (() => void)[] } {
  const before = readText(file) ?? (isBookJson(p) ? rebuiltBook(file) : null);
  const made = drawn(run, p, before, plan(before, mintFor(run, who)));
  if (made.after === null && isBookJson(p)) throw new Error(`harness: no step deletes ${p}`);
  if (made.back && made.after !== null) putBackBeside(run.ledger, made.after, otherChapters(file, p));
  note(run.ledger, p, before, made.after, who, made.back);
  if (made.after === null && chapterIn(p)) run.removed.set(p, before!);
  if (made.back || made.after !== before) wrote(run.gone, p, who, made.after === null ? 'delete' : 'edit');
  const had = new Set(wordsIn(before ?? ''));
  const added = wordsIn(made.after ?? '').filter((w) => !had.has(w));
  return { said: added.length ? `${made.name} +${added.join(',')}` : made.name, writes: writesFor(run.rng, file, p, made.after, made.back) };
}

/** One planned change straight to the disk; returns its name and the words it added. */
export function change(run: Run, file: string, p: string, who: string, plan: Plan): string {
  const { said, writes } = planned(run, file, p, who, plan);
  for (const write of writes) write();
  wroteItself(run, who, p);
  return said;
}

/** One planned change of the device's copy through its store: a chapter's page and its list are two writes, as the app makes them. */
export async function changeOn(run: Run, d: Device, p: string, plan: Plan): Promise<string> {
  let made!: ReturnType<typeof planned>;
  await d.sync.write([''], () => {
    made = planned(run, fileOf(d, p), p, d.name, plan);
    made.writes[0]();
  });
  for (const write of made.writes.slice(1)) await d.sync.write([''], write);
  wroteItself(run, d.name, p);
  return made.said;
}

/** One random edit of the device's copy of `p`, straight to the disk. */
export function applyEdit(run: Run, d: Device, p: string): void {
  detail(run, `${change(run, fileOf(d, p), p, d.name, (before, mint) => edit(run.rng, p, before, mint))} ${p}`);
}

export async function viaStore(run: Run, d: Device, p: string): Promise<void> {
  const said = await changeOn(run, d, p, (before, mint) => edit(run.rng, p, before, mint));
  detail(run, `${said} ${p}`);
}

export const anyDevice = (run: Run): Device => run.world.devices[run.rng.pick(['A', 'B'] as const)];

export function crash(run: Run, d: Device): void {
  for (const w of [...run.windows.values()]) if (w.d === d) dies(w);
  run.world.restartDevice(d);
  for (const book of BOOKS) reopenWindow(run, d, book);
  run.events.crashes += 1;
}

export const chooseAnswer = (run: Run): Answer => ({ status: run.rng.pick(STATUSES), body: run.rng.pick(BODIES) });

export function chooseFault(run: Run, p: number): Link['fault'] {
  if (!run.rng.chance(p)) return null;
  const kind = run.rng.pick<FaultKind>(['drop-before', 'drop-after', 'crash-after', 'proxy']);
  // a tick tries a lost call again by its end, unless the line has gone with it
  return { kind, after: run.rng.int(6), ...(kind === 'proxy' ? { answer: chooseAnswer(run) } : {}), ...(run.rng.chance(0.5) ? { cut: true as const } : {}) };
}
export const faultName = (fault: Link['fault']) => (fault ? ` fault=${fault.kind}@${fault.after}${fault.answer ? ` ${fault.answer.status}` : ''}${fault.cut ? ', the line gone' : ''}` : '');

/** One tick. A crash fault ends the engine there; otherwise its index is saved if `save`, as its timer would. */
export async function runTick(run: Run, d: Device, save: boolean): Promise<void> {
  try {
    await orCrash(d.link, () => d.sync.tick());
  } catch (err) {
    if (!(err instanceof DeviceCrash)) throw err;
    detail(run, `${d.name} crashed`);
    crash(run, d);
    return;
  } finally {
    d.link.fault = null;
    d.link.cut = false;
    d.link.pause = null;
  }
  rests(run.gone.heard, d.name, new Set(d.sync.pending()));
  if (save) d.sync.saveIndex();
}

/**
 * One tick held at its first put, before or after the server sees it, while `meanwhile` runs.
 * False when the tick sent no file.
 */
export async function duringPut(
  run: Run, d: Device, phase: 'before' | 'after', save: boolean, meanwhile: (sending: string) => unknown,
): Promise<boolean> {
  return duringCall(run, d, { on: 'put', phase }, () => runTick(run, d, save), meanwhile);
}

/** `work`, held at its first call of `on` while `meanwhile` runs; false when it made none. */
export async function duringCall(
  run: Run, d: Device, { on, phase }: { on: CallName; phase: 'before' | 'after' }, work: () => Promise<unknown>,
  meanwhile: (what: string) => unknown,
): Promise<boolean> {
  let release = () => {};
  let held: (what: string) => void = () => {};
  const reached = new Promise<string>((resolve) => { held = resolve; });
  d.link.pause = { on, phase, hit: (what) => { held(what); return new Promise<void>((resolve) => { release = resolve; }); } };
  const working = work();
  const what = await Promise.race([reached, working.then(() => null)]);
  if (what === null) {
    d.link.pause = null;
    detail(run, `no ${on}`);
    return false;
  }
  detail(run, `held ${what}`);
  await meanwhile(what);
  release();
  await working;
  return true;
}

export async function createFile(run: Run, d: Device, p: string): Promise<void> {
  say(run, `${d.name} write`);
  await viaStore(run, d, p);
}

/** A new server, if a disk fault ended the old one. */
export async function reopen(run: Run): Promise<void> {
  if (!run.world.serverDead()) return;
  say(run, 'a new server opens on the same folders');
  await run.world.restartServer();
  run.events.serverDeaths += 1;
}
