// The oracle for marks. Each mark and each reply the histories make carries a token of its own;
// it must stand once across the server's marks sidecars, and a reply must sit on the mark it
// was written for. It reads no engine or server code.
import type { Files } from './oracle.ts';
import type { Seen } from './violations.ts';

/** `m` for a mark's words, `r` for a reply's; then the device, a counter and one letter. */
const TOKEN = /[mr][AB]\d+[a-z]/g;

export interface MarkLedger {
  /** Each mark's token, with the sidecar it was made in. */
  marks: Map<string, string>;
  /** Each reply's token, with the token of the mark it was written for. */
  replies: Map<string, { meant: string; path: string }>;
}

export const newMarkLedger = (): MarkLedger => ({ marks: new Map(), replies: new Map() });

export interface MarkVerdict {
  lost: { token: string; path: string }[];
  doubled: { token: string; path: string }[];
  wrong: { reply: string; meant: string; path: string }[];
  /** `keptAside`: not in any sidecar, but still in the sync report or a device's clash folder. */
  counts: { marks: number; replies: number; keptAside: number };
}

const SIDECAR = /^\.neo\/(?!sync-report\.json$).*\.json$/;

/** Every mark in the server's sidecars: where it is and the tokens of its thread. */
function threads(server: Files): { path: string; tokens: string[] }[] {
  return [...server].filter(([p]) => SIDECAR.test(p)).flatMap(([path, bytes]) => {
    const data = JSON.parse(bytes.toString('utf8')) as { marks?: { thread: { body: string }[] }[] };
    return (data.marks ?? []).map((m) => ({ path, tokens: m.thread.flatMap((e) => e.body.match(TOKEN) ?? []) }));
  });
}

export function classifyMarks(ledger: MarkLedger, server: Files, kept: Files[]): MarkVerdict {
  const marks = threads(server);
  const elsewhere = new Set([server, ...kept].flatMap((tree) => [...tree.values()].flatMap((b) => b.toString('utf8').match(TOKEN) ?? [])));
  const verdict: MarkVerdict = { lost: [], doubled: [], wrong: [], counts: { marks: ledger.marks.size, replies: ledger.replies.size, keptAside: 0 } };
  const made = [...ledger.marks, ...[...ledger.replies].map(([token, r]) => [token, r.path] as const)];
  for (const [token, path] of made) {
    const found = marks.flatMap((m) => m.tokens.filter((t) => t === token).map(() => m.path));
    if (found.length > 1) verdict.doubled.push({ token, path: found[0] });
    else if (found.length === 0 && elsewhere.has(token)) verdict.counts.keptAside += 1;
    else if (found.length === 0) verdict.lost.push({ token, path });
  }
  for (const [reply, { meant }] of ledger.replies) {
    const off = marks.find((m) => m.tokens.includes(reply) && !m.tokens.includes(meant));
    if (off) verdict.wrong.push({ reply, meant, path: off.path });
  }
  return verdict;
}

export function markViolations(seen: Seen, step: number, verdict: MarkVerdict): void {
  const once = (set: Set<string>, key: string, violation: string) => {
    if (set.has(key)) return;
    set.add(key);
    seen.violations.push(violation);
  };
  for (const { token, path } of verdict.lost) once(seen.lost, token, `Lost-Marks step ${step}: ${token}, made in ${path}`);
  for (const { token, path } of verdict.doubled) {
    once(seen.duplicated, token, `Doubled-Marks step ${step}: ${token} stands more than once, first in ${path}`);
  }
  for (const { reply, meant, path } of verdict.wrong) {
    once(seen.duplicated, `wrong ${reply}`, `Reply-On-Wrong-Mark step ${step}: ${reply}, written for ${meant}, sits on another mark in ${path}`);
  }
}
