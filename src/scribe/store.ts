// The store: for each recording, under the sha256 of its contents, a record of the work,
// the kept copy, the finished text and a work folder. Nothing outside a work folder is
// ever deleted here.
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { mkdir, open, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { makeSyncDir, renameRetrying, whileLocked, writeFileDurable, type SyncDir } from '../../server/durable.ts';
import type { Log } from '../../server/log.ts';
import type { Damage, Span } from './audio.ts';
import { logText } from './failure.ts';
import type { Photo } from './photo.ts';
import { isLayout } from './pictures.ts';
import { exists, type Output } from './result.ts';
import type { Segment } from './whisper.ts';

/** The note that says a photo is waiting, and every byte of it, by which it is known to be untouched. */
export type WaitNote = Output & { body: string };

export interface Item {
  sha256: string;
  /** The kept copy's suffix, from the first name seen. */
  ext: string;
  /** Every file name these contents have been dropped under. None yet for a kept copy that lost its record and what it was called. */
  names: string[];
  size: number;
  /** When the file was last changed, in ms. */
  modified: number;
  firstSeen: string;
  /** Of the sound that could be read. */
  duration: number | null;
  /** Set when only part of the recording could be read. */
  damage: Damage | null;
  /** Saved before the first piece runs, and never worked out again. */
  plan: Span[] | null;
  /** What was heard in each finished piece, in order, timed from the start of the recording. */
  finished: Segment[][];
  /** Null for a recording, and for a photo until claude has said where its pages are. */
  photo: Photo | null;
  /** When a photo began to wait for claude, in ms, or null when it is not waiting. */
  waiting: number | null;
  waitNote: WaitNote | null;
  /** How many questions claude has been asked for the photo's present step, counted before each is asked. */
  asked?: number;
  tries: number;
  state: 'waiting' | 'done' | 'failed';
  /** The sentence for the failure note. */
  reason: string | null;
  text: Output | null;
  note: Output | null;
}

/** What is known of a dropped file when it is taken. */
export interface Facts { name: string; size: number; modified: number }

export const shortId = (sha256: string) => sha256.slice(0, 12);

/** Settles as `act` does, or fails as soon as the signal aborts: a read from a drive that never answers cannot itself be called off. */
function orStop<T>(act: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return act;
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Error('stopped while reading'));
    signal.addEventListener('abort', stop, { once: true });
    act.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) stop();
  });
}

/** Each chunk is good only until the next one is asked for. */
async function* chunksOf(file: string, signal?: AbortSignal): AsyncGenerator<Buffer> {
  const handle = await orStop(open(file, 'r'), signal);
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const { bytesRead } = await orStop(handle.read(buffer, 0, buffer.length, null), signal);
      if (bytesRead === 0) return;
      yield buffer.subarray(0, bytesRead);
    }
  } finally {
    const closed = handle.close();
    // closing waits for the read, which may never end
    if (signal?.aborted) closed.catch(() => {});
    else await closed;
  }
}

export async function hashFile(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of chunksOf(file, signal)) hash.update(chunk);
  return hash.digest('hex');
}

/** The only way scribe deletes: what it is given must sit directly in a folder named `work`. */
export async function discard(file: string): Promise<void> {
  const resolved = path.resolve(file);
  if (path.basename(path.dirname(resolved)) !== 'work') throw new Error('refusing to delete a file that is not in a work folder');
  // a scanner on Windows can hold a file that was just written
  await whileLocked(() => rm(resolved, { force: true }));
}

async function copyOut(from: string, to: string, signal?: AbortSignal): Promise<void> {
  const target = await open(to, 'w');
  try {
    for await (const chunk of chunksOf(from, signal)) await target.writeFile(chunk);
    await target.sync();
  } finally {
    await target.close();
  }
}

const STATES = ['waiting', 'done', 'failed'];
const nullOr = (value: unknown, test: (v: unknown) => boolean) => value === null || test(value);
const isDamage = (v: unknown) => nullOr((v as Damage | undefined)?.stated, (ms) => typeof ms === 'number');
const isOutput = (v: unknown) => typeof (v as Output | undefined)?.file === 'string' && typeof (v as Output).written === 'boolean' && nullOr((v as Output).made, (made) => typeof made === 'string');

function isPhoto(value: unknown): boolean {
  if (!isLayout(value)) return false;
  const { pages, read, doubtful = [], unmarked = 0, looks = 0 } = value as Photo;
  return Array.isArray(read) && read.length <= pages.length && read.every((text) => typeof text === 'string')
    && Array.isArray(doubtful) && doubtful.every((page) => Number.isInteger(page)) && typeof unmarked === 'number' && typeof looks === 'number';
}
const isWaitNote = (v: unknown) => isOutput(v) && typeof (v as WaitNote).body === 'string';

/** A record written before photos were taken has none of these. */
const photoFieldsFit = (v: Record<string, unknown>) =>
  nullOr(v.photo ?? null, isPhoto) && nullOr(v.waiting ?? null, (ms) => typeof ms === 'number') && nullOr(v.waitNote ?? null, isWaitNote)
  && nullOr(v.asked ?? null, (n) => typeof n === 'number');

const isFacts = (v: unknown): v is Facts => typeof (v as Facts | null)?.name === 'string' && typeof (v as Facts).size === 'number' && typeof (v as Facts).modified === 'number';

/** Whether a parsed record has what the work relies on. */
function isItem(value: unknown, sha256: string): value is Item {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return [
    v.sha256 === sha256,
    typeof v.ext === 'string' && /^[a-z0-9]+$/.test(v.ext),
    Array.isArray(v.names) && v.names.every((name) => typeof name === 'string'),
    typeof v.size === 'number' && typeof v.modified === 'number' && typeof v.firstSeen === 'string',
    nullOr(v.duration, (d) => typeof d === 'number') && nullOr(v.damage, isDamage) && nullOr(v.plan, Array.isArray) && Array.isArray(v.finished),
    typeof v.tries === 'number' && STATES.includes(v.state as string) && nullOr(v.reason, (r) => typeof r === 'string'),
    nullOr(v.text, isOutput) && nullOr(v.note, isOutput),
    photoFieldsFit(v),
  ].every(Boolean);
}

export class Store {
  readonly root: string;
  readonly #log: Log;
  readonly #now: () => number;
  readonly #sync: SyncDir;

  constructor(root: string, log: Log, now: () => number) {
    this.root = root;
    this.#log = log;
    this.#now = now;
    this.#sync = makeSyncDir((level, msg, data) => log(level, msg, { code: data?.code }));
  }

  dir(sha256: string): string { return path.join(this.root, 'items', sha256); }
  work(sha256: string): string { return path.join(this.dir(sha256), 'work'); }
  #takenFile(sha256: string): string { return path.join(this.dir(sha256), 'taken.json'); }
  original(item: Item): string { return path.join(this.dir(item.sha256), `original.${item.ext}`); }

  async load(sha256: string): Promise<Item | null> {
    const file = path.join(this.dir(sha256), 'record.json');
    let text: string;
    try {
      text = await whileLocked(() => readFile(file, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (isItem(parsed, sha256)) return parsed;
    } catch {
      // the parser's message quotes the record, words and all, so it is not passed on
    }
    await this.#setAside(file, sha256);
    return null;
  }

  async #setAside(file: string, sha256: string): Promise<void> {
    let n = 1;
    const aside = () => path.join(path.dirname(file), `record.unreadable-${n}.json`);
    while (await exists(aside())) n += 1;
    await renameRetrying(file, aside());
    await this.#sync(path.dirname(file));
    this.#log('error', 'record.unreadable', { id: shortId(sha256), setAside: path.basename(aside()) });
  }

  /** Oldest first. Trouble with one item is logged and leaves out that one only; `unread` counts them. */
  async list(): Promise<{ items: Item[]; unread: number }> {
    const items: Item[] = [];
    let unread = 0;
    let entries: Dirent[] = [];
    try {
      entries = await whileLocked(() => readdir(path.join(this.root, 'items'), { withFileTypes: true }));
    } catch (e) {
      unread += 1;
      this.#log('error', 'store.unreadable', { error: logText(e) });
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[0-9a-f]{64}$/.test(entry.name)) continue;
      try {
        const item = await this.load(entry.name) ?? await this.#remake(entry.name);
        if (item) items.push(item);
      } catch (e) {
        unread += 1;
        this.#log('error', 'item.unreadable', { id: shortId(entry.name), error: logText(e) });
      }
    }
    items.sort((a, b) => a.firstSeen.localeCompare(b.firstSeen) || a.sha256.localeCompare(b.sha256));
    return { items, unread };
  }

  /** A kept copy whose record is lost waits again: its dropped file may be gone, and then nothing else would bring it back. */
  async #remake(sha256: string): Promise<Item | null> {
    const names = await readdir(this.dir(sha256));
    const ext = names.map((name) => /^original\.([a-z0-9]+)$/.exec(name)?.[1]).find((found) => found !== undefined);
    if (ext === undefined) return null;
    const { size, mtimeMs } = await stat(path.join(this.dir(sha256), `original.${ext}`));
    const taken = await this.#taken(sha256);
    const item = this.#fresh(sha256, ext, taken ?? { size, modified: Math.round(mtimeMs) });
    if (taken) item.names.push(taken.name);
    await this.save(item);
    this.#log('warn', 'record.remade', { id: shortId(sha256), named: taken !== null });
    return item;
  }

  /** What was known of the file when it was taken, or null if that is lost too. */
  async #taken(sha256: string): Promise<Facts | null> {
    let text: string;
    try {
      text = await whileLocked(() => readFile(this.#takenFile(sha256), 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (isFacts(parsed)) return parsed;
    } catch {
      // the parser's message quotes the file's name, so it is not passed on
    }
    this.#log('warn', 'taken.unreadable', { id: shortId(sha256) });
    return null;
  }

  #fresh(sha256: string, ext: string, { size, modified }: Omit<Facts, 'name'>): Item {
    return {
      sha256, ext, names: [], size, modified, firstSeen: new Date(this.#now()).toISOString(),
      duration: null, damage: null, plan: null, finished: [], photo: null, waiting: null, waitNote: null, tries: 0, state: 'waiting', reason: null, text: null, note: null,
    };
  }

  async save(item: Item): Promise<void> {
    await writeFileDurable(path.join(this.dir(item.sha256), 'record.json'), `${JSON.stringify(item, null, 1)}\n`, this.#sync);
  }

  /** Empties an item's work folder. */
  async clearWork(sha256: string): Promise<void> {
    const work = this.work(sha256);
    if (!await exists(work)) return;
    for (const name of await readdir(work)) await discard(path.join(work, name));
  }

  /** The finished text, kept here as well as beside the recording. */
  async saveText(sha256: string, text: string): Promise<void> {
    await writeFileDurable(path.join(this.dir(sha256), 'text.txt'), text, this.#sync);
  }

  /** Once there is a text the reading is over, whatever becomes of the writing beside the recording. */
  hasText(sha256: string): Promise<boolean> {
    return exists(path.join(this.dir(sha256), 'text.txt'));
  }

  readText(sha256: string): Promise<string> {
    return readFile(path.join(this.dir(sha256), 'text.txt'), 'utf8');
  }

  /**
   * Takes a dropped file whose contents hash to `sha256`: the copy is in place and checked
   * before there is a record, so an item always has its recording.
   */
  async keep(source: string, sha256: string, facts: Facts, signal?: AbortSignal): Promise<Item> {
    const known = await this.load(sha256);
    const item = known ?? this.#fresh(sha256, path.extname(facts.name).slice(1).toLowerCase(), facts);
    const copied = await this.#copy(source, item, facts, signal);
    if (item.names.length === 0) Object.assign(item, { size: facts.size, modified: facts.modified });
    const renamed = !item.names.includes(facts.name);
    if (renamed) item.names.push(facts.name);
    if (!known || renamed) await this.save(item);
    if (copied) this.#log('info', 'item.taken', { id: shortId(sha256), bytes: item.size });
    return item;
  }

  async #copy(source: string, item: Item, facts: Facts, signal?: AbortSignal): Promise<boolean> {
    const target = this.original(item);
    if (await exists(target)) return false;
    const work = this.work(item.sha256);
    await mkdir(work, { recursive: true });
    const part = path.join(work, 'original.part');
    const started = Date.now();
    await copyOut(source, part, signal);
    if (await hashFile(part, signal) !== item.sha256) {
      await discard(part);
      throw new Error('the copy does not match the file it was taken from');
    }
    // ahead of the copy, so that a copy left without a record can still be told by its name
    await writeFileDurable(this.#takenFile(item.sha256), `${JSON.stringify(facts)}\n`, this.#sync);
    await renameRetrying(part, target);
    await this.#sync(this.dir(item.sha256));
    this.#log('debug', 'item.copied', { id: shortId(item.sha256), bytes: item.size, ms: Date.now() - started });
    return true;
  }
}

export async function openStore(root: string, log: Log, now: () => number): Promise<Store> {
  await mkdir(path.join(root, 'items'), { recursive: true });
  return new Store(root, log, now);
}
