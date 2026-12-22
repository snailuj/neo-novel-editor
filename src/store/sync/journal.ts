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
 */
export interface Entry { id: number; op: Op; path: string; at: string; base?: string | null }
type Ack = { ack: string; upTo: number };
type Ver = { ver: string; version: string; id: number };
/** The highest id ever used is kept in the emptied file, so ids keep rising after a compaction. */
type Mark = { next: number };

export interface Journal {
  append(op: Op, p: string, base?: string | null): Entry;
  ack(p: string, upTo: number): void;
  /** The latest pending entry of each path, oldest path first. */
  pending(): Map<string, Entry>;
  latest(p: string): Entry | undefined;
  /** Records that the local bytes of `p` are the server's `version` now. */
  seen(p: string, version: string): void;
  /** The latest version line of each path read when the journal was opened, with its id. */
  versions(): Map<string, { version: string; id: number }>;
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
  const versions = new Map<string, { version: string; id: number }>();
  let lines = 0;
  let next = 1;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
  const raws = text.split('\n');
  raws.forEach((raw, i) => {
    if (raw.trim() === '') return;
    let line: Entry | Ack | Mark | Ver;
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
      versions.set(line.ver, { version: line.version, id: line.id });
    } else if ('next' in line) next = Math.max(next, line.next);
  });
  // a torn last line has no newline: start the next append on a line of its own
  if (text !== '' && !text.endsWith('\n')) appendDurable(file, '\n');

  const journal: Journal = {
    append(op, p, base) {
      const entry: Entry = { id: next, op, path: p, at: new Date().toISOString(), ...(base === undefined ? {} : { base }) };
      next += 1;
      appendDurable(file, JSON.stringify(entry) + '\n');
      lines += 1;
      entries.delete(p);
      entries.set(p, entry);
      // many saves while offline: keep the file near the size of what is pending
      if (lines > 1000 && lines > 4 * entries.size) journal.compact();
      return entry;
    },
    ack(p, upTo) {
      const entry = entries.get(p);
      if (!entry || entry.id > upTo) return;
      appendDurable(file, JSON.stringify({ ack: p, upTo } satisfies Ack) + '\n');
      lines += 1;
      entries.delete(p);
    },
    seen(p, version) {
      appendDurable(file, JSON.stringify({ ver: p, version, id: next } satisfies Ver) + '\n');
      next += 1;
      lines += 1;
    },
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
      const body = [JSON.stringify({ next } satisfies Mark), ...[...entries.values()].map((e) => JSON.stringify(e))];
      writeFileDurable(file, body.join('\n') + '\n');
      lines = body.length;
    },
  };
  return journal;
}
