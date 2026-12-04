import fs from 'node:fs';
import path from 'node:path';
import { writeFileDurable } from '../durable.ts';
import type { Log } from '../types.ts';

// The journal: one JSON line per local write the server has not accepted yet, appended and
// fsynced before the write counts as done. An ack line closes every entry of a path up to an id.
// Only the latest entry of a path matters to the sender, since it sends the file as it is now.

export type Op = 'put' | 'delete';
export interface Entry { id: number; op: Op; path: string; at: string }
type Ack = { ack: string; upTo: number };
/** The highest id ever used is kept in the emptied file, so ids keep rising after a compaction. */
type Mark = { next: number };

export interface Journal {
  append(op: Op, p: string): Entry;
  ack(p: string, upTo: number): void;
  /** The latest pending entry of each path, oldest path first. */
  pending(): Map<string, Entry>;
  latest(p: string): Entry | undefined;
  /** Rewrites the file with only what is pending. */
  compact(): void;
}

function appendDurable(file: string, line: string): void {
  const fd = fs.openSync(file, 'a');
  try { fs.writeSync(fd, line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export function openJournal(file: string, log: Log): Journal {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const entries = new Map<string, Entry[]>();
  let next = 1;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
  const lines = text.split('\n');
  lines.forEach((raw, i) => {
    if (raw.trim() === '') return;
    let line: Entry | Ack | Mark;
    try { line = JSON.parse(raw); } catch {
      // only the last line can be torn by a crash; one in the middle means damage worth hearing about
      log('sync journal', `dropped unreadable line ${i + 1} of ${lines.length}${i < lines.length - 1 ? ' (not the last)' : ''}`);
      return;
    }
    if ('ack' in line) {
      const list = entries.get(line.ack)?.filter((e) => e.id > (line as Ack).upTo) ?? [];
      if (list.length) entries.set(line.ack, list); else entries.delete(line.ack);
    } else if ('op' in line) {
      next = Math.max(next, line.id + 1);
      entries.delete(line.path); // keep insertion order = order of the latest write
      entries.set(line.path, [...(entries.get(line.path) ?? []), line]);
    } else if ('next' in line) next = Math.max(next, line.next);
  });
  // a torn last line has no newline: start the next append on a line of its own
  if (text !== '' && !text.endsWith('\n')) appendDurable(file, '\n');

  const journal: Journal = {
    append(op, p) {
      const entry: Entry = { id: next, op, path: p, at: new Date().toISOString() };
      next += 1;
      appendDurable(file, JSON.stringify(entry) + '\n');
      const list = entries.get(p) ?? [];
      entries.delete(p);
      entries.set(p, [...list, entry]);
      return entry;
    },
    ack(p, upTo) {
      const list = entries.get(p);
      if (!list) return;
      appendDurable(file, JSON.stringify({ ack: p, upTo } satisfies Ack) + '\n');
      const rest = list.filter((e) => e.id > upTo);
      if (rest.length) entries.set(p, rest); else entries.delete(p);
    },
    pending() {
      return new Map([...entries].map(([p, list]) => [p, list[list.length - 1]]));
    },
    latest(p) {
      const list = entries.get(p);
      return list?.[list.length - 1];
    },
    compact() {
      const body = [JSON.stringify({ next } satisfies Mark), ...[...entries.values()].flat().map((e) => JSON.stringify(e))];
      writeFileDurable(file, body.join('\n') + '\n');
    },
  };
  return journal;
}
