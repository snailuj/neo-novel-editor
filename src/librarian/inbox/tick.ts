// The work order of one ambient pass, the inbox half of hoard's ambient/tick.py: the
// batch a model is to judge, each note with its fact sheet. The ripple half and the
// dispatch are not here: this app has its own ripple, and nobody runs a command from it.
// Pure: the caller reads the clock, git and the disk, and writes the order.
import { createHash } from 'node:crypto';
import { getLogger } from '../log.ts';
import { byCodePoint } from '../py.ts';
import { type Row, stamp } from './clock.ts';

const log = getLogger('librarian.inbox');

/** 2: the order has no `ripple` part. */
export const SCHEMA_VERSION = 2;
export const DEFAULT_MAX_INBOX = 5;

export interface Item {
  path: string;
  state: string;
  last_commit: string | null;
  why: string;
  facts?: Record<string, unknown> | null;
}

export interface WorkOrder {
  schema_version: number;
  generated_at: string;
  head: string | null;
  inbox: {
    quiet_hours: number;
    counts: Record<string, number>;
    batch: Item[];
    held_back: number;
    held: { path: string; state: string; why: string }[];
    problems: string[];
  };
  has_work: boolean;
  fingerprint: string;
}

export interface TickInput {
  rows: readonly Row[];
  head: string | null;
  now: Date;
  quietHours: number;
  maxInbox: number;
  /** The last order written, or null. */
  previous: WorkOrder | null;
  sha(rel: string): string;
  facts(rel: string): Record<string, unknown>;
}

/**
 * Each item's fact sheet. A sheet reads the whole vault and most passes are at a HEAD that
 * has not moved, so the last order's is used again for a file with the same bytes.
 */
function attachFacts(items: Item[], input: TickInput, problems: string[]): void {
  const last = input.head !== null && input.previous?.head === input.head ? input.previous.inbox.batch : [];
  const reuse = new Map(last.map((i) => [i.path, i.facts]));
  for (const item of items) {
    try {
      const old = reuse.get(item.path);
      item.facts = old && old['sha256'] === input.sha(item.path) ? old : input.facts(item.path);
    } catch (err) {
      // the note still goes out: a model can run the checks by hand
      const problem = `facts for ${item.path} not computed: ${(err as Error).message}`;
      log.error(problem);
      problems.push(problem);
      item.facts = null;
    }
  }
}

/** The work order. Ready notes are capped, longest quiet first; markers wait on nothing and all go. */
export function workOrder(input: TickInput): WorkOrder {
  const { rows, maxInbox } = input;
  const ready = rows.filter((r) => r.state === 'ready')
    .sort((a, b) => (b.quiet_hours ?? 0) - (a.quiet_hours ?? 0) || byCodePoint(a.path, b.path));
  const batch: Item[] = [...rows.filter((r) => r.state === 'media-marker'), ...ready.slice(0, maxInbox)]
    .map(({ path, state, last_commit, why }) => ({ path, state, last_commit, why }));
  const counts: Record<string, number> = {};
  for (const { state } of rows) counts[state] = (counts[state] ?? 0) + 1;
  const problems: string[] = [];
  attachFacts(batch, input, problems);
  // times and HEAD are left out: a pull that changes nothing a model would act on is no new work
  const work = JSON.stringify(batch.map((i) => [i.path, i.state, i.last_commit]));
  return {
    schema_version: SCHEMA_VERSION,
    generated_at: stamp(input.now),
    head: input.head,
    inbox: {
      quiet_hours: input.quietHours,
      counts,
      batch,
      held_back: Math.max(0, ready.length - maxInbox),
      // these wait for the author or for words, never for a model
      held: rows.filter((r) => r.state === 'held' || r.state === 'empty').map(({ path, state, why }) => ({ path, state, why })),
      problems,
    },
    has_work: batch.length > 0,
    fingerprint: createHash('sha256').update(work).digest('hex'),
  };
}

/** The order in a few lines, for a person. */
export function summaryLines({ inbox }: WorkOrder, file: string): string[] {
  const counts = Object.entries(inbox.counts).sort(([a], [b]) => byCodePoint(a, b)).map(([state, n]) => `${n} ${state}`);
  return [
    `inbox: ${counts.join(', ') || 'empty'}; batch ${inbox.batch.length}, held back ${inbox.held_back}`,
    ...inbox.held.map((h) => `${h.state}: ${h.path} (${h.why})`),
    ...inbox.problems.map((p) => `problem: ${p}`),
    `work order: ${file}`,
  ];
}
