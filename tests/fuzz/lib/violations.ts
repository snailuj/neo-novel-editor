// The classes a history can fail under. Each violation starts with its class, so histories
// can be counted by class.
import { accounts, type Limits } from './limits.ts';
import { wordsIn, type Files, type ListFault, type ListFaultName, type Owed, type Verdict } from './oracle.ts';

/** What has been reported in one history, so each word is reported once. `why`: how a word came to be taken off a disk, where a step knows. `limits`: the doublings that fail nothing. `hint`: what a step can say of one that does. */
export interface Seen { violations: string[]; why?: ReadonlyMap<string, string>; limits?: Limits; hint?(word: string): string | null; lost: Set<string>; duplicated: Set<string> }

interface Proposal { id: string; kind: string; anchor?: { exact?: string } }

/** The words a merge quotes in the deletions it proposes, across the server's marks sidecars. */
export function proposedDeletions(server: Files): Set<string> {
  const marks = [...server].filter(([p]) => p.startsWith('.neo/') && p !== '.neo/sync-report.json')
    .flatMap(([, bytes]) => (JSON.parse(bytes.toString('utf8')) as { marks?: Proposal[] }).marks ?? []);
  return new Set(marks.filter((m) => m.kind === 'deletion' && m.id.startsWith('m-merge-')).flatMap((m) => wordsIn(m.anchor?.exact ?? '')));
}

/**
 * Adds each word not yet reported: one gone, or one standing twice on its page. A second copy
 * the merge proposes to delete is its own class, as the author can see it and take it out.
 */
export function wordViolations(seen: Seen, step: number, verdict: Verdict, offered: ReadonlySet<string> = new Set()): void {
  for (const { token, path } of verdict.lost) {
    if (seen.lost.has(token)) continue;
    seen.lost.add(token);
    const why = seen.why?.get(token);
    seen.violations.push(`Lost-Words step ${step}: ${token}, written to ${path}${why ? ` (${why})` : ''}`);
  }
  for (const { token, path, over, excess = 1 } of verdict.duplicated) {
    if (seen.duplicated.has(token) || (seen.limits && accounts(seen.limits, token, excess))) continue;
    seen.duplicated.add(token);
    const hint = seen.hint?.(token);
    const name = offered.has(token) ? 'Doubled-With-Deletion-Proposed' : 'Doubled-Words';
    seen.violations.push(`${name} step ${step}: ${token} stands twice ${over ? `over the chapters of ${path.split('/')[0]}, last moved to ${path}` : `on ${path}`}${hint ? ` (${hint})` : ''}`);
  }
}

/** Adds each word not yet reported that left the book with its chapter's file still there. */
export function hiddenViolations(seen: { violations: string[]; hidden: Set<string>; why?: ReadonlyMap<string, string> }, step: number, owed: Owed[]): void {
  for (const { token, path } of owed) {
    if (seen.hidden.has(token)) continue;
    seen.hidden.add(token);
    const why = seen.why?.get(token);
    seen.violations.push(`Hidden-Words step ${step}: ${token} is only in ${path}, which no list names${why ? ` (${why})` : ''}`);
  }
}

const LIST_SAID: Record<ListFaultName, (f: ListFault) => string> = {
  'Unlisted-Chapter': (f) => `${f.chapter} of ${f.book} has a file and is in no list`,
  'Missing-Chapter': (f) => `${f.chapter} of ${f.book} is listed and has no file`,
  'Chapter-Listed-Twice': (f) => `${f.chapter} is in the list of ${f.book} more than once`,
  'Unreadable-Book': (f) => `${f.book} has no book.json that lists its chapters`,
};

/** Adds each list fault that was not there at the last settle; `seen.lists` holds the ones that are. */
export function listViolations(seen: { violations: string[]; lists: Set<string> }, step: number, faults: ListFault[]): void {
  const now = new Map(faults.map((f) => [`${f.name} ${f.book}/${f.chapter}`, f]));
  for (const [key, f] of now) if (!seen.lists.has(key)) seen.violations.push(`${f.name} step ${step}: ${LIST_SAID[f.name](f)}`);
  seen.lists = new Set(now.keys());
}

export const classOf = (violation: string): string => violation.split(/[ :]/)[0];

export interface ClassCount { seeds: number; violations: number }

export function classCounts(results: { violations: string[] }[]): Record<string, ClassCount> {
  const out: Record<string, ClassCount> = {};
  for (const { violations } of results) {
    for (const name of new Set(violations.map(classOf))) (out[name] ??= { seeds: 0, violations: 0 }).seeds += 1;
    for (const v of violations) out[classOf(v)].violations += 1;
  }
  return out;
}
