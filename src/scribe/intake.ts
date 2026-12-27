// The drop folder: which files are recordings, and which of them have stopped changing
// and can be taken into the store. It only ever reads there.
import type { Stats } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Log } from '../../server/log.ts';
import { hashFile, type Store } from './store.ts';

/** A file must show the same size and time at two looks this far apart. */
const SETTLED_MS = 30_000;
/** Nothing else is done while a file is read, so one that takes this long is worth a word. */
const SLOW_MS = 5 * 60_000;

/** A dropped recording that is in the store. */
export interface Present { name: string; sha256: string }
export interface Look {
  present: Present[];
  /** How many files are not yet taken, those that cannot be read among them. */
  ripening: number;
  /** Every file in the folder, or null while the folder itself cannot be read. */
  names: ReadonlySet<string> | null;
}
export interface Intake { look: (now: number) => Promise<Look> }

interface Seen { size: number; mtimeMs: number; since: number; sha256: string | null }

/** What other programs leave in a folder while they work. */
const temporary = (name: string) => /^(~\$|\.tmp)|\.(tmp|part|crdownload)$|^desktop\.ini$/i.test(name);

const errorText = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e as Error).message;

/** Null when there is no such file. Only this call may say so: a sync program's file can be listed and still not be found when it is opened. */
async function factsOf(file: string): Promise<Stats | null> {
  try {
    return await lstat(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

export function createIntake(drop: string, suffixes: readonly string[], store: Store, log: Log, signal: AbortSignal, hash: (file: string, signal?: AbortSignal) => Promise<string> = hashFile): Intake {
  const seen = new Map<string, Seen>();
  const warned = new Set<string>();
  // The text and failure notes scribe writes beside a recording.
  const ownNote = new RegExp(`\\.(${suffixes.join('|')})(\\.failed)?( \\(\\d+\\))?\\.txt$`, 'i');

  function recording(name: string): boolean {
    if (temporary(name) || ownNote.test(name)) return false;
    const suffix = path.extname(name).slice(1).toLowerCase();
    if (suffixes.includes(suffix)) return true;
    if (!warned.has(suffix)) {
      warned.add(suffix);
      log('warn', 'file.unknown-type', { suffix });
    }
    return false;
  }

  async function timed<T>(name: string, reading: Promise<T>): Promise<T> {
    const timer = setTimeout(() => { log('warn', 'file.slow-read', { file: name, minutes: SLOW_MS / 60_000 }); }, SLOW_MS);
    try {
      return await reading;
    } finally {
      clearTimeout(timer);
    }
  }

  /** `waiting` until it is in the store; `gone` when there is no such file any more. */
  async function one(name: string, now: number): Promise<Present | 'waiting' | 'gone'> {
    const file = path.join(drop, name);
    try {
      const facts = await factsOf(file);
      if (!facts) return 'gone';
      const { size, mtimeMs } = facts;
      let last = seen.get(name);
      if (!last || last.size !== size || last.mtimeMs !== mtimeMs) {
        last = { size, mtimeMs, since: now, sha256: null };
        seen.set(name, last);
      }
      if (now - last.since < SETTLED_MS) return 'waiting';
      last.sha256 ??= await timed(name, hash(file, signal));
      await timed(name, store.keep(file, last.sha256, { name, size, modified: Math.round(mtimeMs) }, signal));
      return { name, sha256: last.sha256 };
    } catch (e) {
      if (signal.aborted) return 'waiting';
      const last = seen.get(name);
      if (last) last.sha256 = null;
      // A file a sync program has not fetched yet fails like this. It is not the recording's fault.
      log('warn', 'file.not-taken', { file: name, error: errorText(e) });
      return 'waiting';
    }
  }

  async function files(): Promise<string[] | null> {
    try {
      const entries = await readdir(drop, { withFileTypes: true });
      return entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
    } catch (e) {
      log('error', 'drop.unreadable', { error: errorText(e) });
      return null;
    }
  }

  return {
    async look(now) {
      const names = await files();
      if (!names) return { present: [], ripening: 0, names: null };
      const result: Look = { present: [], ripening: 0, names: new Set(names) };
      const there = new Set<string>();
      for (const name of names.filter(recording)) {
        if (signal.aborted) return result;
        const got = await one(name, now);
        if (got === 'gone') continue;
        there.add(name);
        if (got === 'waiting') result.ripening += 1;
        else result.present.push(got);
      }
      for (const name of seen.keys()) if (!there.has(name)) seen.delete(name);
      return result;
    },
  };
}
