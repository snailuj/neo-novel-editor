// The oracle: a ledger of the words the devices wrote and knowingly removed, and two checks
// over plain path-to-bytes trees. It reads no engine or server code, so a fault there cannot
// hide itself here.

export type Files = Map<string, Buffer>;

/** `w`, the writer, a counter and one letter. The letter ends it, so no word is a prefix of another. */
const WORD = /w[ABO]\d+[a-z]/g;
/** The other writer's words, who works in a clone of the server's remote. */
const isOthers = (word: string) => word.startsWith('wO');

export const wordsIn = (text: string): string[] => text.match(WORD) ?? [];

export interface Ledger {
  /** Every word any device wrote, with the file it was written to. */
  written: Map<string, string>;
  /** Words a device took out of its own copy. */
  removed: Set<string>;
}

export const newLedger = (): Ledger => ({ written: new Map(), removed: new Set() });

/** One local write of `p`, from the device's text before it to its text after it (null: no file). */
export function note(ledger: Ledger, p: string, before: string | null, after: string | null): void {
  const had = new Set(wordsIn(before ?? ''));
  const has = new Set(wordsIn(after ?? ''));
  for (const word of has) if (!had.has(word) && !ledger.written.has(word)) ledger.written.set(word, p);
  for (const word of had) if (!has.has(word)) ledger.removed.add(word);
}

export interface Counts {
  written: number; removed: number;
  onPage: number; keptOnServer: number; keptOnDeviceOnly: number; lost: number;
  /** The other writer's words that only the server's remote holds: not merged into the server. */
  keptInOrigin: number;
  /** Of keptOnServer: words whose only server copy is the text a mark quotes, not anything kept for the author. */
  anchorOnly: number;
  /** Words that stand on their page more than once, removed ones included. */
  duplicatedOnPage: number;
}

export interface Owed { token: string; path: string }
/** `duplicated` is not a loss, and fails a history all the same: a merge doubled a word. */
export interface Verdict { counts: Counts; lost: Owed[]; duplicated: Owed[] }

const union = (trees: Files[]): Set<string> => new Set(trees.flatMap((tree) => [...tree.values()].flatMap((b) => wordsIn(b.toString('utf8')))));

/** A sidecar without the quotes its marks anchor to; a file that is not JSON stays as it is. */
function unquoted(p: string, text: string): string {
  if (!p.startsWith('.neo/')) return text;
  try {
    return JSON.stringify(JSON.parse(text), (key, value) => (key === 'anchor' ? undefined : value)) ?? '';
  } catch {
    return text;
  }
}

/** How often each word stands in each server file. */
function tallyWords(server: Files): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const [p, bytes] of server) {
    const here = new Map<string, number>();
    for (const word of wordsIn(bytes.toString('utf8'))) here.set(word, (here.get(word) ?? 0) + 1);
    out.set(p, here);
  }
  return out;
}

export function classify(ledger: Ledger, server: Files, kept: Files[], origin: Files = new Map()): Verdict {
  const pages = tallyWords(server);
  const anywhere = union([server]);
  const unquotedWords = new Set([...server].flatMap(([p, b]) => wordsIn(unquoted(p, b.toString('utf8')))));
  const onDevice = union(kept);
  const onRemote = union([origin]);
  const counts: Counts = { written: ledger.written.size, removed: ledger.removed.size, onPage: 0, keptOnServer: 0, keptOnDeviceOnly: 0, lost: 0, keptInOrigin: 0, anchorOnly: 0, duplicatedOnPage: 0 };
  const lost: Owed[] = [];
  const duplicated: Owed[] = [];
  for (const [word, p] of ledger.written) {
    const times = pages.get(p)?.get(word) ?? 0;
    // a removed word may come back, as a merge can bring it, but never twice over
    if (times > 1) duplicated.push({ token: word, path: p });
    if (ledger.removed.has(word)) continue;
    if (times > 0) {
      counts.onPage += 1;
    } else if (anywhere.has(word)) {
      counts.keptOnServer += 1;
      if (!unquotedWords.has(word)) counts.anchorOnly += 1;
    } else if (isOthers(word) && onRemote.has(word)) {
      counts.keptInOrigin += 1;
    } else if (onDevice.has(word)) {
      counts.keptOnDeviceOnly += 1;
    } else {
      counts.lost += 1;
      lost.push({ token: word, path: p });
    }
  }
  counts.duplicatedOnPage = duplicated.length;
  return { counts, lost, duplicated };
}

/** Where each device's copy differs from the server's: paths first as the server has them, then extras. */
export function divergences(server: Files, devices: Record<string, Files>): string[] {
  const out: string[] = [];
  for (const [name, copy] of Object.entries(devices)) {
    for (const [p, bytes] of server) {
      const mine = copy.get(p);
      if (mine === undefined) out.push(`${name} lacks ${p}, which the server has`);
      else if (!mine.equals(bytes)) out.push(`${name} differs from the server at ${p}`);
    }
    for (const p of copy.keys()) if (!server.has(p)) out.push(`${name} has ${p}, which the server lacks`);
  }
  return out;
}
