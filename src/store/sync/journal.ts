import fs from 'node:fs';
import path from 'node:path';
import { writeFileDurable } from '../durable.ts';
import type { Log } from '../types.ts';

// The journal: one JSON line per local write the server has not accepted yet, appended and
// fsynced before the write counts as done. An ack line closes every entry of a path up to an id.
// Only the latest entry of a path matters to the sender, since it sends the file as it is now.
// A version line records the server version a file's bytes matched (sent, or pulled): the index
// that holds it is saved lazily, so after a crash the lines written since its last save put it back.

export type Op = 'put' | 'delete';
/**
 * `base` on a delete: the server version the deleted file was based on, as known when it was
 * deleted. The index that knows it is saved lazily, so a crash can lose it; the journal cannot.
 * `after` on a delete: another path that now holds the deleted file's words. The delete is not
 * sent while that path has an entry of its own waiting.
 */
export interface Entry { id: number; op: Op; path: string; at: string; base?: string | null; after?: string }
type Ack = { ack: string; upTo: number };
/** `by`: a pull's line is written before the file, so it counts only once the file matches; a send's means the server has the bytes. */
type Ver = { ver: string; version: string; id: number; by: 'pull' | 'send' };
/** Written before a send goes out: if its reply is lost, a later stale answer naming this version is this device's own send. */
type Sending = { sending: string; version: string; id: number };
/** The highest id ever used is kept in the emptied file, so ids keep rising after a compaction. */
type Mark = { next: number };

export interface Journal {
  append(op: Op, p: string, base?: string | null, after?: string): Entry;
  ack(p: string, upTo: number): void;
  /** The latest pending entry of each path, oldest path first. */
  pending(): Map<string, Entry>;
  latest(p: string): Entry | undefined;
  /** Records that the local bytes of `p` are (or, for a pull, are about to be) the server's `version`. */
  seen(p: string, version: string, by: 'pull' | 'send'): void;
  /** The latest version line of each path read when the journal was opened, with its id. */
  versions(): Map<string, { version: string; id: number; by: 'pull' | 'send' }>;
  /** Records a send about to go out. */
  sending(p: string, version: string): void;
  /** Whether this device sent `version` of `p`, since the journal last compacted away its entries. */
  sent(p: string, version: string): boolean;
  /** The file has grown well past what is pending: compact once the index holds every version line. */
  due(): boolean;
  /** The id the next line will take: lines from here on are newer than anything saved before. */
  nextId(): number;
  /** Rewrites the file with only what is pending. Version lines go, so the index is saved first. */
  compact(): void;
}

function appendDurable(file: string, line: string): void {
  const fd = fs.openSync(file, 'a');
  try { fs.writeSync(fd, line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export function openJournal(file: string, log: Log, { beforeCompact }: { beforeCompact?: () => void } = {}): Journal {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // only the latest entry of each path is kept: an ack closes it when its id is covered
  const entries = new Map<string, Entry>();
  const versions = new Map<string, { version: string; id: number; by: 'pull' | 'send' }>();
  const sends = new Map<string, Set<string>>();
  const noteSend = (p: string, v: string) => { let s = sends.get(p); if (!s) sends.set(p, s = new Set()); s.add(v); };
  let lines = 0;
  let next = 1;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
  const raws = text.split('\n');
  raws.forEach((raw, i) => {
    if (raw.trim() === '') return;
    let line: Entry | Ack | Mark | Ver | Sending;
    try { line = JSON.parse(raw); } catch {
      // only the last line can be torn by a crash; one in the middle means damage worth hearing about
      log('sync journal', `dropped unreadable line ${i + 1} of ${raws.length}${i < raws.length - 1 ? ' (not the last)' : ''}`);
      return;
    }
    lines += 1;
    if ('ack' in line) {
      if ((entries.get(line.ack)?.id ?? Infinity) <= line.upTo) entries.delete(line.ack);
    } else if ('op' in line) {
      next = Math.max(next, line.id + 1);
      entries.delete(line.path); // keep insertion order = order of the latest write
      entries.set(line.path, line);
    } else if ('ver' in line) {
      next = Math.max(next, line.id + 1);
      versions.set(line.ver, { version: line.version, id: line.id, by: line.by ?? 'send' });
    } else if ('sending' in line) {
      next = Math.max(next, line.id + 1);
      noteSend(line.sending, line.version);
    } else if ('next' in line) next = Math.max(next, line.next);
  });
  // a torn last line has no newline: start the next append on a line of its own
  if (text !== '' && !text.endsWith('\n')) appendDurable(file, '\n');

  // many saves while offline, or many pulls while one path stays pending: keep the file near the size of what is pending
  const big = () => lines > 1000 && lines > 4 * (entries.size + sends.size);
  /** An entry or ack may compact at once; a version line waits for the caller (`due`), whose index may not hold it yet. */
  function line(text: string, compactNow: boolean): void {
    appendDurable(file, text + '\n');
    lines += 1;
    if (compactNow && big()) journal.compact();
  }

  const journal: Journal = {
    append(op, p, base, after) {
      const entry: Entry = { id: next, op, path: p, at: new Date().toISOString(), ...(base === undefined ? {} : { base }), ...(after === undefined ? {} : { after }) };
      next += 1;
      entries.delete(p);
      entries.set(p, entry);
      line(JSON.stringify(entry), true);
      return entry;
    },
    ack(p, upTo) {
      const entry = entries.get(p);
      if (!entry || entry.id > upTo) return;
      entries.delete(p);
      line(JSON.stringify({ ack: p, upTo } satisfies Ack), true);
    },
    seen(p, version, by) {
      const id = next;
      next += 1;
      line(JSON.stringify({ ver: p, version, id, by } satisfies Ver), false);
    },
    sending(p, version) {
      const id = next;
      next += 1;
      noteSend(p, version);
      line(JSON.stringify({ sending: p, version, id } satisfies Sending), false);
    },
    sent: (p, version) => sends.get(p)?.has(version) ?? false,
    due: big,
    versions: () => new Map(versions),
    nextId: () => next,
    pending() {
      return new Map(entries);
    },
    latest(p) {
      return entries.get(p);
    },
    compact() {
      beforeCompact?.();
      versions.clear();
      // a send's record outlives the compaction while its path is pending: its reply may be the one lost
      for (const p of sends.keys()) if (!entries.has(p)) sends.delete(p);
      const kept = [...sends].flatMap(([p, vs]) => [...vs].map((version) => JSON.stringify({ sending: p, version, id: next - 1 } satisfies Sending)));
      const body = [JSON.stringify({ next } satisfies Mark), ...kept, ...[...entries.values()].map((e) => JSON.stringify(e))];
      writeFileDurable(file, body.join('\n') + '\n');
      lines = body.length;
    },
  };
  return journal;
}
