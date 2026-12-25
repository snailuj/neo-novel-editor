// What every note says of itself and links to, held in memory for the switcher, the link
// chooser, backlinks and the shade on links that lead nowhere. Built at the first ask.
//
// A walk stats every page and reads only those whose size or time moved, so it also finds
// what a rename rewrote, which the store tells nobody of. Where a link leads is not kept
// with the note: it is worked out over the whole set, so it follows notes as they come
// and go without the linking note being read again.
import { setImmediate as nextTurn } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { key, pageName } from '../../librarian/links.ts';
import { TREES, type Tree } from '../pages/identity.ts';
import type { PageEntry, PageStore } from '../pages/store.ts';
import { titleIndex } from '../pages/titles.ts';
import { readNote } from './facts.ts';
import type { Backlink, DeadName, Names, NoteFacts, NoteLink, ReadLink, ReadNote } from './types.ts';

export type NoteSource = Pick<PageStore, 'entries' | 'read' | 'onChange'>;
type Log = (level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown) => void;

/** Notes read between two turns of the loop: enough to keep the disk busy, few enough to parse in a few milliseconds. */
const BATCH = 16;
const FILE = /\.(?:avif|bmp|gif|heic|jpe?g|pdf|png|svg|tiff?|webp)$/i;

interface Kept { stamp: string; mtime: number; note: ReadNote }

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const treeOf = (id: string) => id.slice(0, id.indexOf('/')) as Tree;

/** The name a link waits for, or null where no new note could answer it (an address outside the trees). */
function awaited(link: ReadLink): string | null {
  if (link.path === null) return link.name;
  return (TREES as readonly string[]).includes(treeOf(link.path)) ? pageName(link.path) : null;
}

export class NoteIndex {
  readonly #source: NoteSource;
  readonly #log: Log;
  #notes: ReadonlyMap<string, Kept> = new Map();
  /** Where each note's links lead, worked out at the first ask after a change. */
  #resolved: ReadonlyMap<string, NoteLink[]> | null = null;
  // begins at the time, so a window that outlives a restart of the server never takes the new count for its own
  #revision = Date.now();
  #built = false;
  #dirty = true;
  /** Pages the store told of, read again whatever their stamp says. */
  #told = new Set<string>();
  #latest: Promise<void> = Promise.resolve();
  #tail: Promise<unknown> = Promise.resolve();
  #queued: Promise<void> | null = null;

  constructor(source: NoteSource, log: Log) {
    this.#source = source;
    this.#log = log;
    source.onChange((change) => {
      this.#dirty = true;
      this.#told.add(change.page);
    });
  }

  /** Looks at the disk again, for what was changed outside the store. */
  refresh(): Promise<void> {
    this.#dirty = false;
    // a walk not yet begun will see everything this caller wants seen
    if (!this.#queued) {
      this.#queued = this.#tail.then(() => {
        this.#queued = null;
        return this.#walk();
      });
      this.#tail = this.#queued.catch(() => {});
    }
    this.#latest = this.#queued;
    return this.#latest;
  }

  #current(): Promise<void> {
    return this.#dirty ? this.refresh() : this.#latest;
  }

  async #htmlOf(id: string): Promise<string | null> {
    try {
      return (await this.#source.read(id))?.html ?? null;
    } catch (err) {
      this.#log('warn', 'pages.names: a note does not read, so it is left out', { id, why: String(err) });
      return null;
    }
  }

  async #read(due: readonly PageEntry[], into: Map<string, Kept>): Promise<void> {
    for (let i = 0; i < due.length; i += BATCH) {
      if (i) await nextTurn();
      await Promise.all(due.slice(i, i + BATCH).map(async (page) => {
        const html = await this.#htmlOf(page.id);
        if (html === null) return;
        try {
          into.set(page.id, { stamp: `${page.mtime}:${page.size}`, mtime: page.mtime, note: readNote(page.id, html) });
        } catch (err) {
          this.#log('warn', 'pages.names: a note does not parse, so it is left out', { id: page.id, why: String(err) });
        }
      }));
    }
  }

  async #walk(): Promise<void> {
    const start = performance.now();
    const told = this.#told;
    this.#told = new Set();
    const next = new Map<string, Kept>();
    const due: PageEntry[] = [];
    try {
      for await (const page of this.#source.entries()) {
        const was = this.#notes.get(page.id);
        if (was?.stamp === `${page.mtime}:${page.size}` && !told.has(page.id)) next.set(page.id, was);
        else due.push(page);
      }
      await this.#read(due, next);
    } catch (err) {
      this.#dirty = true;
      for (const id of told) this.#told.add(id);
      throw err;
    }
    const same = next.size === this.#notes.size && [...next].every(([id, kept]) => isDeepStrictEqual(this.#notes.get(id), kept));
    if (!same) {
      this.#notes = next;
      this.#resolved = null;
      this.#revision++;
    }
    this.#log('info', this.#built ? 'pages.names.refresh' : 'pages.names.build',
      { notes: next.size, read: due.length, changed: !same, ms: Math.round(performance.now() - start) });
    this.#built = true;
  }

  #links(): ReadonlyMap<string, NoteLink[]> {
    if (this.#resolved) return this.#resolved;
    const titles = titleIndex([...this.#notes].map(([id, { note }]) => ({ id, tree: treeOf(id), title: note.title })));
    const leads = (link: ReadLink) => {
      if (link.path === null) return titles.resolve(link.name)?.id ?? null;
      return this.#notes.has(link.path) ? link.path : null;
    };
    this.#resolved = new Map([...this.#notes.keys()].sort(byText)
      .map((id) => [id, this.#notes.get(id)!.note.links.map((link) => ({ ...link, to: leads(link) }))]));
    return this.#resolved;
  }

  async names(): Promise<Names> {
    await this.#current();
    const rows = [...this.#notes].sort(([a], [b]) => byText(a, b)).map(([id, { mtime, note }]) =>
      ({ id, title: note.title, folder: note.folder, aliases: note.aliases, words: note.words, mtime }));
    return { revision: this.#revision, rows };
  }

  async facts(id: string): Promise<NoteFacts | null> {
    await this.#current();
    const kept = this.#notes.get(id);
    return kept ? { ...kept.note, id, links: this.#links().get(id)! } : null;
  }

  /** The other notes that link to `id`, by title. */
  async backlinks(id: string): Promise<Backlink[]> {
    await this.#current();
    const found: Backlink[] = [];
    for (const [from, links] of this.#links()) {
      const here = from === id ? [] : links.filter((l) => l.to === id);
      if (!here.length) continue;
      const { title, folder } = this.#notes.get(from)!.note;
      const sentences = here.flatMap((l) => (l.sentence === null ? [] : [{ text: l.sentence, at: l.at! }]));
      found.push({ id: from, title, folder, topic: here.some((l) => l.kind === 'topic'), sentences });
    }
    return found.sort((a, b) => byText(a.title, b.title) || byText(a.id, b.id));
  }

  /** Every name no note answers to, the most used first. */
  async deadNames(): Promise<DeadName[]> {
    await this.#current();
    const found = new Map<string, DeadName>();
    for (const [from, links] of this.#links()) {
      for (const link of links) {
        const name = link.to === null ? awaited(link) : null;
        if (name === null) continue;
        let dead = found.get(key(name));
        if (!dead) found.set(key(name), dead = { name, count: 0, notes: [], file: FILE.test(name) });
        dead.count++;
        if (dead.notes.at(-1) !== from) dead.notes.push(from);
      }
    }
    return [...found].sort(([a, x], [b, y]) => y.count - x.count || byText(a, b)).map(([, dead]) => dead);
  }
}
