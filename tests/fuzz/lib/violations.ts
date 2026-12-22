// The classes a history can fail under. Each violation starts with its class, so histories
// can be counted by class.
import type { Verdict } from './oracle.ts';

/** What has been reported in one history, so each word is reported once. */
export interface Seen { violations: string[]; lost: Set<string>; duplicated: Set<string> }

/** Adds each word not yet reported: one gone, or one standing twice on its page. */
export function wordViolations(seen: Seen, step: number, verdict: Verdict): void {
  for (const { token, path } of verdict.lost) {
    if (seen.lost.has(token)) continue;
    seen.lost.add(token);
    seen.violations.push(`Lost-Words step ${step}: ${token}, written to ${path}`);
  }
  for (const { token, path } of verdict.duplicated) {
    if (seen.duplicated.has(token)) continue;
    seen.duplicated.add(token);
    seen.violations.push(`Doubled-Words step ${step}: ${token} stands twice on ${path}`);
  }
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
