// Which inbox notes are ready to file, computed and never remembered. Ported from hoard's
// ambient/inbox.py. A note is ready once no commit has touched it for a quiet window; the
// clock is the last commit's committer time, since file times do not survive a clone, and
// anything uncommitted is still being written. The one durable state is the decision on a
// note looked at and left, in an append-only file where the last record for a path wins.
// Pure: the caller asks git and reads the disk.
import { FrontmatterError, split } from '../frontmatter.ts';
import { isHtmlNote, noteProperties } from '../html-note.ts';
import { getLogger } from '../log.ts';
import { pyRepr, splitlines } from '../py.ts';

const log = getLogger('librarian.inbox');

export const INBOX = 'inbox/';
export const DECISIONS_PATH = '_meta/INBOX-DECISIONS.jsonl';
export const DEFAULT_QUIET_HOURS = 24;
/** A note's own window in hours. Inbox only: filing leaves it in the legacy block. */
export const SETTLE_KEY = 'settle_hours';
export const MEDIA_MARKER_PREFIX = 'inbox/media-arrived-';
const DECISION_KINDS = ['keep', 'defer', 'clear'];

export interface Decision {
  schema_version: number;
  ts: string;
  path: string;
  decision: string;
  reason: string;
  by: string;
  sha256?: string;
}

export interface Row {
  path: string;
  last_commit: string | null;
  quiet_hours: number | null;
  settle_hours?: number;
  settle_problem?: string;
  state: string;
  why: string;
}

export const stamp = (at: Date) => at.toISOString().replace(/\.\d+Z$/, 'Z');

/** A path as given on the command line or in a record, without `./` and doubled slashes. */
export const asPosix = (p: string) => p.split('/').filter((step, i) => step !== '.' && (step !== '' || i === 0)).join('/');

/** `given` as a path in the inbox, or a refusal. */
export function inboxPath(given: string): string {
  const rel = asPosix(given);
  if (!rel.startsWith(INBOX) || rel.split('/').includes('..')) throw new Error(`${pyRepr(given)} is not an inbox path`);
  return rel;
}

/**
 * The standing decision for each path. A line that does not read is an error: a dropped
 * `keep` would offer a living note for filing again, which is what it exists to stop.
 */
export function standingDecisions(text: string): Map<string, Decision> {
  const standing = new Map<string, Decision>();
  splitlines(text).forEach((raw, i) => {
    if (!raw.trim()) return;
    const at = `${DECISIONS_PATH}:${i + 1}`;
    let record: Partial<Decision> | null;
    try {
      record = JSON.parse(raw) as Partial<Decision> | null;
    } catch (err) {
      throw new Error(`${at}: malformed decision record`, { cause: err });
    }
    const { path, decision } = record ?? {};
    if (typeof path !== 'string' || typeof decision !== 'string') throw new Error(`${at}: malformed decision record`);
    if (!DECISION_KINDS.includes(decision)) throw new Error(`${at}: unknown decision ${pyRepr(decision)}`);
    if (decision === 'clear') standing.delete(path);
    else standing.set(path, record as Decision);
  });
  return standing;
}

export interface DecisionInput {
  path: string;
  decision: string;
  reason: string;
  by: string;
  now: Date;
  /** Whether the path names a file now. */
  isFile: boolean;
  sha256: () => string;
}

/** One record. `clear` may name a note that has since gone; a later reader needs the reason. */
export function decisionRecord({ path, decision, reason, by, now, isFile, sha256 }: DecisionInput): Decision {
  if (!DECISION_KINDS.includes(decision)) throw new Error(`unknown decision ${pyRepr(decision)}; one of ${DECISION_KINDS.join(', ')}`);
  if (!reason.trim()) throw new Error('a decision needs a reason');
  const rel = inboxPath(path);
  if (decision !== 'clear' && !isFile) throw new Error(`${rel} is not a file in the inbox`);
  return {
    schema_version: 1, ts: stamp(now), path: rel, decision, reason: reason.trim(), by,
    ...(decision === 'defer' ? { sha256: sha256() } : {}),
  };
}

/** A value as JSON on one line by Python's rules too: hoard splits the file at these three, which JSON leaves as they are. */
const oneLine = (value: unknown) => JSON.stringify(value)
  .replace(/[\x85\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** The line hoard appends: its separators, with characters outside ASCII left as they are but those that break a line. */
export function decisionLine(record: object): string {
  const items = Object.entries(record).map(([k, v]) => `${oneLine(k)}: ${oneLine(v)}`);
  return `{${items.join(', ')}}\n`;
}

/** The note's properties, whichever format; {} where they do not read, which is logged. */
function properties(rel: string, text: string): Record<string, unknown> {
  try {
    return (rel.endsWith('.html') && isHtmlNote(text) ? noteProperties(text) : split(text).fm) ?? {};
  } catch (err) {
    if (!(err instanceof FrontmatterError)) throw err;
    log.warning(`${rel}: ${SETTLE_KEY} not read: ${err.message}`);
    return {};
  }
}

/** The note's own window, or why the one it gives is ignored: a typo never files a note early. */
function settleHours(rel: string, text: string): { hours?: number; problem?: string } {
  if (!/\.(?:md|html)$/i.test(rel)) return {};
  const fm = properties(rel, text.replace(/\r\n?/g, '\n'));
  if (!Object.hasOwn(fm, SETTLE_KEY)) return {};
  const value = fm[SETTLE_KEY];
  // every value of an HTML property is text, so a number is judged by what it says
  const hours = rel.endsWith('.html') && typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : value;
  if (typeof hours === 'number' && hours >= 0) return { hours };
  return { problem: `${SETTLE_KEY} ${pyRepr(value)} ignored: not a number of hours, 0 or more` };
}

export interface Clock {
  now: Date;
  /** The window of a note that sets none. */
  quietHours: number;
  /** Committer time, in seconds, of the newest commit touching each path; a path never committed is absent. */
  committed: ReadonlyMap<string, number>;
  /** Paths with uncommitted or untracked bytes. */
  dirty: ReadonlySet<string>;
  decisions: ReadonlyMap<string, Decision>;
}

export interface RowProbe {
  /** A note's text, or '' for a file that is no text. */
  text(rel: string): string;
  sha(rel: string): string;
  /** [state, why] when a ready note or marker must not go to a model. */
  hold(rel: string, state: string): [string, string] | null;
}

function judge(rel: string, row: Row, window: number, clock: Clock, probe: RowProbe): [state: string, why: string] {
  const standing = clock.decisions.get(rel);
  if (standing?.decision === 'keep') return ['kept', standing.reason];
  if (standing?.decision === 'defer' && standing.sha256 === probe.sha(rel)) return ['deferred', standing.reason];
  if (rel.startsWith(MEDIA_MARKER_PREFIX)) return ['media-marker', 'media arrived; transcribe and ingest'];
  const committed = clock.committed.get(rel);
  if (committed === undefined || clock.dirty.has(rel)) return ['settling', 'uncommitted bytes in this checkout'];
  const age = row.quiet_hours!.toFixed(1);
  if (clock.now.getTime() / 1000 - committed < window * 3600) {
    return ['settling', `changed ${age}h ago; ${row.settle_hours === undefined ? 'quiet window' : SETTLE_KEY} ${window}h`];
  }
  return ['ready', `quiet for ${age}h`];
}

/** One row for each inbox file, in the order given: its state, the clock it was judged by, and why. */
export function statusRows(files: readonly string[], clock: Clock, probe: RowProbe): Row[] {
  return files.map((rel) => {
    const committed = clock.committed.get(rel);
    const own = settleHours(rel, probe.text(rel));
    const row: Row = {
      path: rel,
      last_commit: committed === undefined ? null : stamp(new Date(committed * 1000)),
      quiet_hours: committed === undefined ? null : Number(((clock.now.getTime() / 1000 - committed) / 3600).toFixed(1)),
      ...(own.hours === undefined ? {} : { settle_hours: own.hours }),
      ...(own.problem === undefined ? {} : { settle_problem: own.problem }),
      state: '', why: '',
    };
    [row.state, row.why] = judge(rel, row, own.hours ?? clock.quietHours, clock, probe);
    const held = probe.hold(rel, row.state);
    if (held) [row.state, row.why] = held;
    return row;
  });
}
