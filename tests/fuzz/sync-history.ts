// One seeded random history of two devices and a server, checked at each settle point for
// convergence and lost words. The same seed gives the same steps.
import { createFile, randomStep, type Run } from './lib/actions.ts';
import { PATHS } from './lib/content.ts';
import { newLedger, type Counts } from './lib/oracle.ts';
import { rng } from './lib/rng.ts';
import { settle, type Findings } from './lib/settle.ts';
import { openWorld, type World } from './lib/world.ts';

export interface Events {
  /** Stale sends the server merged, and ones it refused. */
  merged: number; stale: number; mergeRefused: number;
  /** Lines in the devices' clashes.jsonl. */
  clashRecords: number;
  crashes: number; lostRequests: number; lostReplies: number; restarts: number; idles: number; interleaved: number;
}

export interface Result {
  seed: number;
  steps: string[];
  ok: boolean;
  violations: string[];
  /** Doubled words; not violations. */
  duplicated: string[];
  counts: Counts;
  events: Events;
  ms: number;
}

export interface Options { stepTimeoutMs?: number }

const NO_COUNTS: Counts = { written: 0, removed: 0, onPage: 0, keptOnServer: 0, keptOnDeviceOnly: 0, lost: 0, anchorOnly: 0, duplicatedOnPage: 0 };

/** `work`, or an error once `ms` have passed; the work itself cannot be stopped. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`timeout: nothing after ${ms} ms`)), ms); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

/** Some shared files to clash over, then random steps with settle points among them. */
async function drive(run: Run, found: Findings, limit: number): Promise<void> {
  const total = 30 + run.rng.int(51);
  const shared = new Set(Array.from({ length: 4 + run.rng.int(5) }, () => run.rng.pick(PATHS)));
  for (const p of shared) await within(limit, createFile(run, run.world.devices.A, p));
  await within(limit, settle(run, found));
  const from = run.steps.length;
  const settles = new Set(Array.from({ length: run.rng.int(4) }, () => from + 3 + run.rng.int(total - from - 6)));
  while (run.steps.length < total - 1) {
    await within(limit, settles.has(run.steps.length) ? settle(run, found) : randomStep(run));
  }
  await within(limit, settle(run, found));
}

function eventsOf(run: Run, world: World): Events {
  const { tally } = world;
  const clashRecords = Object.values(world.devices).reduce((n, d) => n + d.sync.clashes().length, 0);
  const { crashes, restarts, idles, interleaved } = run.events;
  return {
    merged: tally.merged, stale: tally.stale, mergeRefused: tally.mergeRefused, clashRecords,
    crashes, lostRequests: tally.dropBefore, lostReplies: tally.dropAfter, restarts, idles, interleaved,
  };
}

export async function runHistory(seed: number, { stepTimeoutMs = 30_000 }: Options = {}): Promise<Result> {
  const started = performance.now();
  const world = await openWorld();
  const run: Run = { rng: rng(seed), world, ledger: newLedger(), steps: [], words: 0, events: { crashes: 0, restarts: 0, idles: 0, interleaved: 0 } };
  const found: Findings = { violations: [], lost: new Set(), duplicated: new Map(), counts: null };
  let events: Events;
  try {
    await drive(run, found, stepTimeoutMs);
  } catch (err) {
    found.violations.push(`step ${run.steps.length}: threw ${err instanceof Error ? err.stack : String(err)}`);
  } finally {
    for (const failure of world.tally.realOffline) found.violations.push(`a call failed with no fault armed: ${failure}`);
    found.violations.push(...world.problems);
    events = eventsOf(run, world);
    await within(stepTimeoutMs, world.close()).catch((err: Error) => found.violations.push(`closing: ${err.message}`));
  }
  return {
    seed, steps: run.steps, ok: found.violations.length === 0, violations: found.violations, duplicated: [...found.duplicated.values()],
    counts: found.counts ?? NO_COUNTS, events, ms: Math.round(performance.now() - started),
  };
}
