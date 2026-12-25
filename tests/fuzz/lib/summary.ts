// What a batch adds up to: its words, how often each step and event came up, and which of them
// never did. A batch in which a thing never happened says nothing about that thing.
import { STEP_KINDS } from './actions.ts';
import { noSplit } from './clashes.ts';
import { classCounts } from './violations.ts';
import { EVENT_KINDS, type Result } from '../sync-history.ts';

/** A result as it is filed: its steps are counted. A file from before a field was added lacks it. */
export type Filed = Partial<Omit<Result, 'steps'>> & Pick<Result, 'seed' | 'ok' | 'violations' | 'ms'> & { without?: string[] };

/** From here on every kind is expected to come up. */
export const WHOLE_BATCH = 200;
/** Only a script reaches these: no server gives a 412 that names the version sent, and no window lets a writer into a chapter whose file is still to come. */
const SCRIPT_ONLY = ['sameBaseRefusals', 'emptyThenDelete', 'emptyThenType', 'emptyThenMerge'];
/** What only a server that merges stale saves can make happen (PR 38). */
export const NEED_MERGES = ['merged', 'mergeRefused', 'serverMerged', 'lostMerged', 'diskInMerge'];

type Totals = Record<string, number>;
const sum = (totals: Totals) => Object.values(totals).reduce((a, b) => a + b, 0);

/** The totals of `kinds`, those that never came up too, and of anything else the results count. */
function addUp(results: Filed[], key: 'counts' | 'kept' | 'drawn' | 'events' | 'struck', kinds: readonly string[] = []): Totals {
  const total: Totals = Object.fromEntries(kinds.map((k) => [k, 0]));
  for (const r of results) for (const [name, n] of Object.entries(r[key] ?? {})) total[name] = (total[name] ?? 0) + n;
  return total;
}

function limitTotals(results: Filed[]): Totals {
  const total: Totals = {};
  for (const r of results) for (const [name, words] of Object.entries(r.limits?.words ?? {})) total[name] = (total[name] ?? 0) + words.length;
  return total;
}

/** The histories in which a word stood twice under each limit; one can be in two. */
function limitHistories(results: Filed[]): Totals {
  const total: Totals = {};
  for (const r of results) for (const [name, words] of Object.entries(r.limits?.words ?? {})) total[name] = (total[name] ?? 0) + (words.length ? 1 : 0);
  return total;
}

const stepTotals = (results: Filed[]) => addUp(results, 'drawn', STEP_KINDS);
const eventTotals = (results: Filed[]) => addUp(results, 'events', EVENT_KINDS);

/** The steps and events that should have come up and never did. */
export function missing(results: Filed[], { withoutMerges = false } = {}): string[] {
  const excused = new Set([...SCRIPT_ONLY, ...(withoutMerges ? NEED_MERGES : [])]);
  const zeros = (what: string, totals: Totals) => Object.entries(totals).filter(([k, n]) => n === 0 && !excused.has(k)).map(([k]) => `${what} ${k}`);
  return [...zeros('step', stepTotals(results)), ...zeros('event', eventTotals(results))];
}

const ms = (n: number) => `${Math.round(n)} ms`;

function timing(times: number[]): string {
  const sorted = [...times].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[half] : ((sorted[half - 1] ?? 0) + (sorted[half] ?? 0)) / 2;
  return `per history: mean ${ms(sorted.reduce((a, b) => a + b, 0) / (sorted.length || 1))}, median ${ms(median)}, max ${ms(sorted.at(-1) ?? 0)}`;
}

const named = (totals: Totals) => (sum(totals) ? ` (${Object.entries(totals).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ')})` : '');
const split = (totals: Totals) => `${sum(totals)}${named(totals)}`;

/** What a seed failed under: each class, and how many violations of it. */
export const failedUnder = (r: Pick<Filed, 'violations'>): string => Object.entries(classCounts([r])).map(([name, n]) => `${name} ${n.violations}`).join(', ');

const outcome = (r: Filed): string => (r.ok ? 'ok' : failedUnder({ violations: [...r.violations].sort() }));
/** What it was run without, for a file from before that was kept: unknown. */
const kindsOff = ({ without }: Filed): string | null => (without ? [...without].sort().join(',') || 'nothing' : null);
function changeOf(now: Filed, was: Filed | undefined): string | null {
  if (!was) return `not in the old results, now ${outcome(now)}`;
  const [off, wasOff] = [kindsOff(now), kindsOff(was)];
  // it is another history then, and says nothing of this one
  if (off !== null && wasOff !== null && off !== wasOff) return `played without ${wasOff}, now without ${off}`;
  return outcome(now) === outcome(was) ? null : `${outcome(was)}, now ${outcome(now)}`;
}
/** A line for each seed that did not fail as it did in `old`: under the same classes, as often under each. */
export const changedFrom = (results: Filed[], old: ReadonlyMap<number, Filed>): string[] =>
  results.flatMap((r) => { const change = changeOf(r, old.get(r.seed)); return change ? [`changed seed ${r.seed}: ${change}`] : []; });

/** The batch's lines. Words lost and doubled are counted at every settle, so one that comes right later is still in. */
export function summary(results: Filed[], wanted: number): string[] {
  const bad = results.filter((r) => !r.ok);
  const classes = classCounts(results);
  const said = (pick: (name: string) => boolean) => sum(Object.fromEntries(Object.entries(classes).filter(([k]) => pick(k)).map(([k, c]) => [k, c.violations])));
  return [
    `${results.length - bad.length} of ${wanted} seeds ok, ${bad.length} failed`,
    `histories: ${results.length}`,
    ...(bad.length ? bad.map((r) => `failed seed ${r.seed}: ${failedUnder(r)}`) : ['failed seeds: none']),
    `words written: ${addUp(results, 'counts').written ?? 0}`,
    `words lost: ${said((k) => k === 'Lost-Words')}`,
    `words doubled: ${said((k) => k.startsWith('Doubled-'))}`,
    `words kept only on a device: ${split(addUp(results, 'kept', Object.keys(noSplit())))}`,
    `words under known limits: ${split(limitTotals(results))}`,
    `histories that hit a known limit: ${results.filter((r) => r.limits?.count).length}${named(limitHistories(results))}`,
    `steps ${JSON.stringify(stepTotals(results))}`,
    `events ${JSON.stringify(eventTotals(results))}`,
    `struck ${JSON.stringify(addUp(results, 'struck'))}`,
    ...Object.entries(classes).map(([name, n]) => `class ${name}: ${n.seeds} seeds, ${n.violations} violations`),
    timing(results.map((r) => r.ms)),
  ];
}
