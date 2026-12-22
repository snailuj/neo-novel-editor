// Where a merge keeps what the offline side lost. HTML clashes become suggestion marks in
// the page's own sidecar, at the paths src/hoard/marks/store.ts reads; everything a merge
// kept goes into the library's sync report too, so every device can show it.
import { createHash } from 'node:crypto';
import type { HoardMarksV1, Mark } from '../../src/generated/hoard-marks-v1.js';
import { validateHoardMarksV1 } from '../../src/generated/validators.cjs';
import { newMark } from '../../src/hoard/marks/model.ts';
import type { Suggestion } from './html.ts';

export const REPORT_PATH = '.neo/sync-report.json';
export const REPORT_CAP = 500;

export type Kept =
  | { kind: 'suggestion'; marks: string; id: string; pIdx: number }
  | { kind: 'value'; key: string[]; server?: unknown; offline?: unknown };

export interface ReportEntry { at: string; path: string; device: string | null; kept: Kept[] }

/** The marks sidecar of a chapter, wiki page or sources page, or null for a file that has none. */
export function marksPathFor(p: string): string | null {
  const chapter = /^(book-[^/]+)\/chapters\/([^/]+)\.html$/.exec(p);
  if (chapter) return `.neo/${chapter[1]}/chapters/${chapter[2]}.json`;
  if (/^(?:wiki|sources)\/.+\.html$/.test(p)) return `.neo/marks/${p}.json`;
  return null;
}

export interface SuggestionContext { offlineVersion: string; head: string | null; at: Date; device: string | null }

/**
 * An id from what the offline version proposes, never from where it lands: a merge redone after
 * a crash, or after another device moved the paragraphs, gives the same ids and adds nothing.
 * A deletion proposes removing its paragraph's words, so those words name it. `nth` counts
 * identical proposals in one merge, so each still gets its own mark.
 */
const proposal = (s: Suggestion) => [s.kind, s.kind === 'deletion' ? s.anchor.exact : s.proposed ?? null];
function markId(s: Suggestion, offlineVersion: string, nth: number): string {
  const h = createHash('sha256').update(JSON.stringify([offlineVersion, ...proposal(s), nth]));
  return `m-merge-${h.digest('hex').slice(0, 24)}`;
}

/**
 * The sidecar with these suggestions added after its marks, and the ids of the suggestions'
 * marks; null when the sidecar there does not read as the schema says, so it is not written over.
 */
export function addSuggestions(sidecar: Buffer | null, suggestions: Suggestion[], ctx: SuggestionContext): { bytes: Buffer; ids: string[] } | null {
  let data: HoardMarksV1 = { version: 1, marks: [] };
  if (sidecar !== null) {
    try {
      data = JSON.parse(sidecar.toString('utf8'));
    } catch {
      return null;
    }
    if (!validateHoardMarksV1(data)) return null;
  }
  const have = new Set(data.marks.map((m) => m.id));
  const at = ctx.at.toISOString();
  const device = ctx.device === null ? '' : ` on ${ctx.device.slice(0, 100)}`;
  const body = `Kept from an offline edit${device} that clashed with a newer copy.`;
  const added: Mark[] = [];
  const ids: string[] = [];
  const seen = new Map<string, number>();
  for (const s of suggestions) {
    const same = JSON.stringify(proposal(s));
    const nth = seen.get(same) ?? 0;
    seen.set(same, nth + 1);
    const id = markId(s, ctx.offlineVersion, nth);
    ids.push(id);
    if (have.has(id)) continue;
    have.add(id);
    added.push(newMark({ id, kind: s.kind, anchor: { ...s.anchor, commit: ctx.head }, proposed: s.proposed, body, who: 'author', at }));
  }
  const out: HoardMarksV1 = { ...data, marks: [...data.marks, ...added] };
  if (!validateHoardMarksV1(out)) return null;
  // An unchanged sidecar comes back byte for byte, so a retry writes nothing.
  if (added.length === 0 && sidecar !== null) return { bytes: sidecar, ids };
  return { bytes: Buffer.from(`${JSON.stringify(out, null, 2)}\n`), ids };
}

export interface ReportEvents {
  /** The report there did not parse and starts again; git keeps the old one. */
  restarted?: () => void;
  /** This many of the oldest entries went to keep the report at REPORT_CAP. */
  dropped?: (count: number) => void;
}

/**
 * The sync report with `entry` added last and only the newest REPORT_CAP entries kept. An
 * entry that repeats one already there, path and kept alike, is not added.
 */
export function appendReport(report: Buffer | null, entry: ReportEntry, events: ReportEvents = {}): Buffer {
  let entries: ReportEntry[] = [];
  if (report !== null) {
    try {
      const data = JSON.parse(report.toString('utf8'));
      if (Array.isArray(data?.entries)) entries = data.entries; else events.restarted?.();
    } catch {
      events.restarted?.();
    }
  }
  // A redone merge keeps the same things again, perhaps at other paragraphs: one entry says it.
  const what = (e: ReportEntry) => JSON.stringify([e?.path, Array.isArray(e?.kept) ? e.kept.map((k) => (k?.kind === 'suggestion' ? k.id : [k?.key, k?.offline])) : null]);
  const same = what(entry);
  if (report !== null && entries.some((e) => what(e) === same)) return report;
  entries.push(entry);
  const over = entries.length - REPORT_CAP;
  if (over > 0) {
    entries = entries.slice(over);
    events.dropped?.(over);
  }
  return Buffer.from(`${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
}
