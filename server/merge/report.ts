// The sync report, a library file that lists what a merge could not take from an offline
// write, so nothing is dropped unsaid: the suggestions it made, the paragraphs it left unmoved
// or in the server's formatting, and the values of book.json where the server's stood.
export const REPORT_PATH = '.neo/sync-report.json';
export const REPORT_CAP = 500;

export type Kept =
  /** A mark in the sidecar `marks`, on paragraph `pIdx` when it was made. */
  | { kind: 'suggestion'; marks: string; id: string; pIdx: number }
  /** A paragraph the offline side moved in a clash. It stays where the server has it, at `pIdx` then. */
  | { kind: 'move'; pIdx: number; text: string }
  /** A paragraph both sides have, in other formatting: the server's stands at `pIdx`, the offline HTML is only here. */
  | { kind: 'formatting'; pIdx: number; offline: string }
  /** One value both sides changed: the server's stands, the offline one is only here. An absent side was deleted. */
  | { kind: 'value'; key: string[]; server?: unknown; offline?: unknown };
/** `id` is the id of the save (Idempotency-Key). */
export interface ReportEntry { at: string; path: string; device: string; id: string; kept: Kept[] }

export interface ReportEvents {
  /** The old report did not read as one, so it starts again. */
  restarted?(): void;
  /** This many of the oldest entries went to keep the report at REPORT_CAP. */
  dropped?(count: number): void;
}

/** The report with `entry` added last. A save already in it, sent again because its file write failed, is not added twice. */
export function appendReport(report: Buffer | null, entry: ReportEntry, events: ReportEvents = {}): Buffer {
  let entries: ReportEntry[] = [];
  if (report !== null) {
    try {
      const data = JSON.parse(report.toString('utf8'));
      if (Array.isArray(data?.entries)) entries = data.entries; else events.restarted?.();
    } catch {
      events.restarted?.();
    }
    if (entries.some((e) => e?.path === entry.path && e.id === entry.id)) return report;
  }
  entries.push(entry);
  const over = entries.length - REPORT_CAP;
  if (over > 0) {
    entries = entries.slice(over);
    events.dropped?.(over);
  }
  return Buffer.from(`${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
}
