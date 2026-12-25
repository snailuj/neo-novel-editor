// One seeded random history of two devices, or three, and a server, checked at each settle point for
// convergence and lost words. The same seed gives the same steps.
import { MIXED, randomStep, weightsWithout } from './lib/actions.ts';
import type { KeptSplit } from './lib/clashes.ts';
import { PATHS } from './lib/content.ts';
import { limitReport, type LimitReport } from './lib/limits.ts';
import type { ListTallies } from './lib/list-tallies.ts';
import type { Counts } from './lib/oracle.ts';
import { createFile, newRun, newTallies, worldOf, type Run } from './lib/run.ts';
import { settle } from './lib/settle.ts';
import type { FreeOp } from './lib/steps-free.ts';
import type { World } from './lib/world.ts';

export interface Events extends ListTallies {
  /** Stale sends the server merged, and ones it refused. */
  merged: number; stale: number; mergeRefused: number;
  /** Merges the server made, merged replies no device heard, and disk faults that hit inside a merge. */
  serverMerged: number; lostMerged: number; diskInMerge: number;
  /** Lines in the devices' clashes.jsonl. */
  clashRecords: number;
  /** Sends that met a wall between device and server. */
  walled: number;
  crashes: number; lostRequests: number; lostReplies: number; restarts: number; idles: number; interleaved: number; clashSteps: number; outsideWrites: number;
  marksAdded: number; replies: number; opsRefused: number; opRaces: number; slowAnswers: number;
  syncs: number; originCommits: number; stuck: number; stuckWrites: number; refusedStuck: number;
  moveSteps: number; refusedRetries: number; proxied: number; diskSteps: number; serverDeaths: number; insertSteps: number; opOutsides: number; shelfSteps: number; reorderSteps: number; stateFaults: number;
}

export interface Result {
  seed: number;
  steps: string[];
  /** What each free stretch did. */
  stretches: FreeOp[][];
  ok: boolean;
  violations: string[];
  /** Words doubled by a cause that will not be fixed: they fail nothing. */
  limits: LimitReport;
  counts: Counts;
  /** counts.keptOnDeviceOnly, split by why each word is only there. */
  kept: KeptSplit;
  /** How often each kind of random step came up. */
  drawn: Record<string, number>;
  events: Events;
  /** Disk faults that struck, by mode, call and kind of file. */
  struck: Record<string, number>;
  ms: number;
}

/** Every event a history counts, whether it came up or not. */
export const EVENT_KINDS: readonly string[] = [
  'merged', 'stale', 'mergeRefused', 'serverMerged', 'lostMerged', 'diskInMerge', 'clashRecords', 'walled',
  'lostRequests', 'lostReplies', 'slowAnswers', 'proxied', 'refusedStuck', ...Object.keys(newTallies()),
];

/** `without`: kinds of random step that never come up. */
export interface Options {
  stepTimeoutMs?: number;
  without?: readonly string[];
  /** The history ends with its `nth` free stretch, counted from 0, which does `ops` where they are given. */
  stretch?: { nth: number; ops?: readonly FreeOp[] };
}

const NO_COUNTS: Counts = { written: 0, removed: 0, onPage: 0, keptOnServer: 0, keptOnDeviceOnly: 0, lost: 0, anchorOnly: 0, duplicatedOnPage: 0, keptInOrigin: 0 };

/** `work`, or an error once `ms` have passed; the work itself cannot be stopped. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`timeout: nothing after ${ms} ms`)), ms); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

/** Some shared files to clash over, then random steps with settle points among them. */
async function drive(run: Run, limit: number, weights: ReturnType<typeof weightsWithout>, nth = Infinity): Promise<void> {
  const total = 30 + run.rng.int(51);
  const shared = new Set(Array.from({ length: 4 + run.rng.int(5) }, () => run.rng.pick(PATHS)));
  for (const p of shared) await within(limit, createFile(run, run.world.devices.A, p));
  await within(limit, settle(run));
  const from = run.steps.length;
  const settles = new Set(Array.from({ length: run.rng.int(4) }, () => from + 3 + run.rng.int(total - from - 6)));
  while (run.steps.length < total - 1) {
    if (run.stretches.length > nth) return;
    await within(limit, settles.has(run.steps.length) ? settle(run) : randomStep(run, weights));
  }
  await within(limit, settle(run));
}

function eventsOf(run: Run, world: World): Events {
  const { tally } = world;
  const clashRecords = world.all.reduce((n, d) => n + d.sync.clashes().length, 0);
  return {
    walled: tally.walled, merged: tally.merged, stale: tally.stale, mergeRefused: tally.mergeRefused, clashRecords,
    serverMerged: tally.serverMerged, lostMerged: tally.lostMerged, diskInMerge: world.struckInMerge(),
    lostRequests: tally.dropBefore, lostReplies: tally.dropAfter, slowAnswers: tally.slow, proxied: tally.proxied, refusedStuck: tally.refusedStuck, ...run.events,
  };
}

function tallyStruck(struck: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const name of struck) out[name] = (out[name] ?? 0) + 1;
  return out;
}

export async function runHistory(seed: number, { stepTimeoutMs = 30_000, without = [], stretch }: Options = {}): Promise<Result> {
  const started = performance.now();
  const weights = weightsWithout(without);
  const run = await newRun(seed, worldOf(seed));
  run.mixed = new Set(MIXED.filter((kind) => !without.includes(kind)));
  if (stretch?.ops) run.replay = { nth: stretch.nth, ops: stretch.ops };
  const { world, found } = run;
  let events: Events;
  let struck: Record<string, number>;
  try {
    await drive(run, stepTimeoutMs, weights, stretch?.nth);
  } catch (err) {
    found.violations.push(`Stopped step ${run.steps.length}: threw ${err instanceof Error ? err.stack : String(err)}`);
  } finally {
    for (const failure of world.tally.realOffline) found.violations.push(`Unasked-Failure: a call failed with no fault armed: ${failure}`);
    found.violations.push(...world.problems.map((p) => `Logged-Problem: ${p}`));
    events = eventsOf(run, world);
    struck = tallyStruck(world.struck());
    await within(stepTimeoutMs, world.close()).catch((err: Error) => found.violations.push(`Stopped closing: ${err.message}`));
  }
  return {
    seed, steps: run.steps, stretches: run.stretches, ok: found.violations.length === 0, violations: found.violations, limits: limitReport(run.limits),
    counts: found.counts ?? NO_COUNTS, kept: found.kept, drawn: run.drawn, events, struck, ms: Math.round(performance.now() - started),
  };
}
