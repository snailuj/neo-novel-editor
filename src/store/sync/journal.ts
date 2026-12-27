import fs from 'node:fs';
import path from 'node:path';
import { appendLineDurable, writeFileDurable } from '../durable.ts';
import type { Log } from '../types.ts';

// The journal: one JSON line per local write the server has not accepted yet, appended and
// fsynced before the write counts as done. An ack line closes every entry of a path up to an id.
// Only the latest entry of a path matters to the sender, since it sends the file as it is now.
// A version line records the server version a file's bytes matched (sent, or pulled): the index
// that holds it is saved lazily, so after a crash the lines written since its last save put it back.

export type Op = 'put' | 'delete';
/**
 * `base`: the server version the written or deleted file was based on, as known when that was
 * done. The index that knows it is saved lazily, so a crash can lose it; the journal cannot.
 * `after` on a delete: another path that now holds the deleted file's words. The delete is not
 * sent while that path has an entry of its own waiting. `asked` on a delete: it has gone out, and
 * this is a server seq from before that at which the file was at `base` (null: not known).
 */
export interface Entry { id: number; op: Op; path: string; at: string; base?: string | null; after?: string; asked?: number | null }
type Asked = { asked: string; id: number; seq: number | null };
type Ack = { ack: string; upTo: number };
/**
 * `by`: a pull's line is written before the file, so it counts only once the file matches; a send's
 * means the server has the bytes. `upTo` on a send's: in the same step the open save ends and the
 * entries it covered close. `version` null: the server has no such file. `seq`: the server's seq
 * when it had this version, when that is newer than the last pull.
 */
type Ver = { ver: string; version: string | null; id: number; by: 'pull' | 'send'; upTo?: number; seq?: number };
export type SeenVersion = Pick<Ver, 'version' | 'id' | 'by' | 'seq'>;
/**
 * A save on its way: one path, one base, one exact body, under one id (`key`, the Idempotency-Key).
 * Its bytes are kept beside the journal under that id. Until a final answer it is the only save of
 * its path that goes out. `upTo`: the entry whose bytes it holds. `seq`: a server seq at which the
 * file was at `base`; null when that is not known. `over`: the version of an earlier save on the
 * same base that was given up with no final answer, for this one with newer text. `refused`: every
 * try so far was refused, so nothing of it is on the server; not noted for a try cut off by a crash.
 */
export interface OpenSave { key: string; version: string; base: string | null; upTo: number; seq: number | null; over?: string; refused?: true }
type Sending = OpenSave & { sending: string; id: number };
/** The open save of a path ended with nothing written on the server. */
type Unsent = { unsent: string };
/** The highest id ever used is kept in the emptied file, so ids keep rising after a compaction. */
type Mark = { next: number };

export interface Journal {
  append(op: Op, p: string, base?: string | null, after?: string): Entry;
  ack(p: string, upTo: number): void;
  /** The latest pending entry of each path, oldest path first. */
  pending(): Map<string, Entry>;
  latest(p: string): Entry | undefined;
  /** Records that the local bytes of `p` are (or, for a pull, are about to be) the server's `version`. */
  seen(p: string, version: string, by: 'pull' | 'send', seq?: number): void;
  /** The version lines of each path read when the journal was opened, oldest first. */
  versions(): Map<string, SeenVersion[]>;
  /** Has the pending delete of `p` wait for `after` instead. */
  waitFor(p: string, after: string): void;
  /** Records that the pending delete of `p` is about to go out. */
  asking(p: string, seq: number | null): void;
  /** Records a save about to go out. */
  sending(p: string, save: OpenSave): void;
  /** The save of `p` that has no final answer yet. */
  openSave(p: string): OpenSave | undefined;
  openSaves(): OpenSave[];
  /** The open save landed: it ends, what it covered closes, and the file here is based on `version` (null: the server has it no more). */
  landed(p: string, version: string | null, upTo: number, seq?: number): void;
  /** The open save ended with nothing written. */
  unsent(p: string): void;
  /** The file has grown well past what is pending: compact once the index holds every version line. */
  due(): boolean;
  /** The id the next line will take: lines from here on are newer than anything saved before. */
  nextId(): number;
  /** Rewrites the file with only what is pending. Version lines go, so the index is saved first. */
  compact(): void;
}

export function openJournal(file: string, log: Log, { beforeCompact }: { beforeCompact?: () => void } = {}): Journal {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // only the latest entry of each path is kept: an ack closes it when its id is covered
  const entries = new Map<string, Entry>();
  const versions = new Map<string, SeenVersion[]>();
  const saves = new Map<string, OpenSave>();
  const close = (p: string, upTo: number) => {
    if ((entries.get(p)?.id ?? Infinity) <= upTo) entries.delete(p);
    if ((saves.get(p)?.upTo ?? Infinity) <= upTo) saves.delete(p);
  };
  let lines = 0;
  let next = 1;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
  const raws = text.split('\n');
  raws.forEach((raw, i) => {
    if (raw.trim() === '') return;
    let line: Entry | Ack | Mark | Ver | Sending | Unsent | Asked;
    try { line = JSON.parse(raw); } catch {
      // a crash tears the last line, a full disk any line
      log('sync journal', `dropped unreadable line ${i + 1} of ${raws.length}${i < raws.length - 1 ? ' (not the last)' : ''}`);
      return;
    }
    lines += 1;
    if ('ack' in line) {
      close(line.ack, line.upTo);
    } else if ('op' in line) {
      next = Math.max(next, line.id + 1);
      entries.delete(line.path); // keep insertion order = order of the latest write
      entries.set(line.path, line);
    } else if ('asked' in line) {
      const entry = entries.get(line.asked);
      if (entry?.id === line.id) entry.asked = line.seq;
    } else if ('ver' in line) {
      next = Math.max(next, line.id + 1);
      versions.set(line.ver, [...(versions.get(line.ver) ?? []), { version: line.version, id: line.id, by: line.by, seq: line.seq }]);
      if (line.upTo !== undefined) close(line.ver, line.upTo);
    } else if ('sending' in line) {
      next = Math.max(next, line.id + 1);
      saves.set(line.sending, { key: line.key, version: line.version, base: line.base, upTo: line.upTo, seq: line.seq ?? null, ...(line.over === undefined ? {} : { over: line.over }), ...(line.refused ? { refused: true } : {}) });
    } else if ('unsent' in line) {
      saves.delete(line.unsent);
    } else if ('next' in line) next = Math.max(next, line.next);
  });

  // many saves while offline, or many pulls while one path stays pending: keep the file near the size of what is pending
  const big = () => lines > 1000 && lines > 4 * (entries.size + saves.size);
  /** An entry or ack may compact at once; a version line waits for the caller (`due`), whose index may not hold it yet. */
  function line(text: string, compactNow: boolean): void {
    appendLineDurable(file, text);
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
      close(p, upTo);
      line(JSON.stringify({ ack: p, upTo } satisfies Ack), true);
    },
    seen(p, version, by, seq) {
      const id = next;
      next += 1;
      line(JSON.stringify({ ver: p, version, id, by, seq } satisfies Ver), false);
    },
    waitFor(p, after) {
      const entry = entries.get(p);
      if (!entry) return;
      entry.after = after;
      line(JSON.stringify(entry), false);
    },
    asking(p, seq) {
      const entry = entries.get(p);
      if (!entry) return;
      entry.asked = seq;
      line(JSON.stringify({ asked: p, id: entry.id, seq } satisfies Asked), false);
    },
    sending(p, save) {
      const id = next;
      next += 1;
      saves.set(p, save);
      line(JSON.stringify({ sending: p, ...save, id } satisfies Sending), false);
    },
    openSave: (p) => saves.get(p),
    openSaves: () => [...saves.values()],
    landed(p, version, upTo, seq) {
      const id = next;
      next += 1;
      close(p, upTo);
      line(JSON.stringify({ ver: p, version, id, by: 'send', upTo, seq } satisfies Ver), false);
    },
    unsent(p) {
      if (!saves.delete(p)) return;
      line(JSON.stringify({ unsent: p } satisfies Unsent), false);
    },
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
      const kept = [...saves].map(([p, save]) => JSON.stringify({ sending: p, ...save, id: next - 1 } satisfies Sending));
      const body = [JSON.stringify({ next } satisfies Mark), ...kept, ...[...entries.values()].map((e) => JSON.stringify(e))];
      writeFileDurable(file, body.join('\n') + '\n');
      lines = body.length;
    },
  };
  return journal;
}
