// Which notes changed lately, when, and by whom: the front page's list, and the order of Ctrl+O.
//
// The library's history says when (server/history/note-times.ts), because a sync gives every
// file it writes a new date. A note whose newest change is the librarian's takes one of three
// places, the newest three (of one commit's, the first by name); every other note stands where the writer last changed it, so one
// large run of the librarian's neither fills the list nor empties it. A library with no history, or
// one that cannot be read, goes by its files' dates, and nobody is named; so does a note that only
// the cut end of a shallow copy knows. A template is no note: it is not listed and takes no place,
// though the writer's own change to one is dated like any other page's.
//
// A question is answered from memory, and followed by a look for what a sync or another program
// changed. Only the first waits for one, or the first after a look that failed. A change made
// through the store counts at once.
import type { NoteTimes, Times } from '../../../server/history/note-times.ts';
import { isUnread } from './identity.ts';
import type { PageChange, PageStore } from './store.ts';

export interface LatelyNote { id: string; at: number; by: 'writer' | 'librarian' | null }

type Log = (level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown) => void;

const PLACES = 10;
const LIBRARIANS = 3;

const newestFirst = (a: LatelyNote, b: LatelyNote) => b.at - a.at || (a.id < b.id ? -1 : 1);

function move<T>(map: Map<string, T> | undefined, from: string, to: string): void {
  const held = map?.get(from);
  if (held === undefined) return;
  map!.delete(from);
  map!.set(to, held);
}

export class Lately {
  readonly #store: Pick<PageStore, 'entries' | 'has' | 'onChange'>;
  readonly #read: () => Promise<NoteTimes | null>;
  readonly #ready: Promise<unknown>;
  readonly #log: Log;
  /** Every note's file date, by id. */
  #files = new Map<string, number>();
  #history: NoteTimes | null = null;
  /** Changes made through the store since the start, which the history has later or not at all. */
  readonly #told = new Map<string, Times>();
  /** Those told of while a look runs, which it may have passed by. */
  #meanwhile: [PageChange, number][] = [];
  #looking: Promise<void> | null = null;
  #sound = false;
  #placed: readonly LatelyNote[] | null = null;
  /** What `dates` last answered, and the order it was made from. */
  #dates: { of: readonly LatelyNote[]; at: ReadonlyMap<string, number> } | null = null;

  /** `read` gives null where the library has no history; `ready` settles once that is known. */
  constructor(store: Pick<PageStore, 'entries' | 'has' | 'onChange'>, read: () => Promise<NoteTimes | null>, ready: Promise<unknown>, log: Log) {
    this.#store = store;
    this.#read = read;
    this.#ready = ready.catch(() => {}); // its own caller tells of it
    this.#log = log;
    store.onChange((change) => {
      const now = Date.now();
      if (this.#looking) this.#meanwhile.push([change, now]);
      this.#take(change, now);
    });
  }

  async list(): Promise<LatelyNote[]> {
    if (this.#sound) this.look().catch(() => {}); // logged there, and the next question waits for one that works
    else await this.look();
    const notes: LatelyNote[] = [];
    for (const note of this.#order()) {
      if (notes.length === PLACES) break;
      if (!isUnread(note.id) && this.#store.has(note.id)) notes.push(note);
    }
    return notes;
  }

  /** When each note changed, by the same rule, for another list to go by; null until the history is read, and where there is none. The same map as before while nothing moved. */
  dates(): ReadonlyMap<string, number> | null {
    if (!this.#history) return null;
    const of = this.#order();
    if (this.#dates?.of !== of) {
      const next = new Map(of.map((note) => [note.id, note.at]));
      const was = this.#dates?.at;
      const same = was?.size === next.size && [...next].every(([id, at]) => was.get(id) === at);
      this.#dates = { of, at: same ? was : next };
    }
    return this.#dates.at;
  }

  /** Looks at the files and the history again; one look at a time. */
  look(): Promise<void> {
    this.#looking ??= this.#look().finally(() => { this.#looking = null; });
    return this.#looking;
  }

  async #look(): Promise<void> {
    const start = performance.now();
    this.#meanwhile = [];
    try {
      await this.#ready;
      const files = new Map<string, number>();
      for await (const { id, mtime } of this.#store.entries()) files.set(id, Math.round(mtime));
      this.#history = await this.#read().catch((err: unknown) => {
        this.#log('error', 'pages.lately: the history could not be read, so the notes go by what was known, or by their files\' dates', String(err));
        return this.#history;
      });
      this.#files = files;
      for (const [change, at] of this.#meanwhile) this.#take(change, at);
      this.#placed = null;
      this.#sound = true;
      this.#log('debug', 'pages.lately', { notes: files.size, history: this.#history !== null, ms: Math.round(performance.now() - start) });
    } catch (err) {
      this.#sound = false;
      this.#log('warn', 'pages.lately: when the notes changed could not be read', String(err));
      throw err;
    }
  }

  #take({ page, from, kind, who }: PageChange, at: number): void {
    this.#placed = null;
    if (kind === 'rename') {
      for (const map of [this.#files, this.#told, this.#history?.times]) move<unknown>(map, from!, page);
      return;
    }
    this.#files.set(page, at);
    this.#told.set(page, { ...this.#told.get(page), [who === 'librarian' ? 'librarian' : 'writer']: at });
  }

  /** Every note that has a place, newest first. */
  #order(): readonly LatelyNote[] {
    this.#placed ??= (this.#history && this.#byHistory(this.#history) || [...this.#files].map(([id, at]) => ({ id, at, by: null }))).sort(newestFirst);
    return this.#placed;
  }

  /** Null when the history knows none of the notes, as where git is told to leave them out. */
  #byHistory({ times, open }: NoteTimes): LatelyNote[] | null {
    const known = [...this.#files].map(([id, date]) => {
      const newest = (who: keyof Times) => Math.max(times.get(id)?.[who] ?? 0, this.#told.get(id)?.[who] ?? 0);
      return { id, date, cut: newest('cut'), librarian: newest('librarian'), writer: Math.max(newest('writer'), open.has(id) ? date : 0) };
    });
    const theirs = new Set(known.filter((n) => !isUnread(n.id) && n.librarian > 0 && n.librarian >= n.writer).sort((a, b) => b.librarian - a.librarian || (a.id < b.id ? -1 : 1)).slice(0, LIBRARIANS));
    const placed = known.filter((n) => n.writer > 0 || n.cut > 0 || theirs.has(n)).map((n): LatelyNote => {
      const by = theirs.has(n) ? 'librarian' : n.writer > 0 ? 'writer' : null;
      // committed a while after it was saved, so an older date of the file's is the nearer one
      return { id: n.id, at: Math.min(n[by ?? 'cut'], n.date), by };
    });
    return placed.length ? placed : null;
  }
}
