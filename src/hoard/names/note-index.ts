// What every note says of itself and links to, held in memory for the switcher, the link
// chooser, backlinks and the shade on links that lead nowhere. Built at the first ask.
//
// A walk stats every page and reads only those whose size or time moved, so it also finds
// what a rename rewrote, which the store tells nobody of. A file changed outside the app
// that keeps both its size and its time is therefore not noticed until one of them moves.
//
// A question waits for the first build, and for a walk that a change through the store
// needs. It never waits for a look at the disk that nobody's question needs (refresh).
//
// Where a link leads is not kept with the note: it is looked up at each question, a name
// once for as long as the same notes are there, so it follows notes as they come and go
// without the linking note being read again.
import { setImmediate as nextTurn } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { key, pageName } from '../../librarian/links.ts';
import { askedName, folderFor, namesFile } from '../pages/file-name.ts';
import { isUnread, TREES, UNLINKABLE, type Tree } from '../pages/identity.ts';
import type { PageEntry, PageStore } from '../pages/store.ts';
import { otherNames, titleIndex, type Titled, type TitleIndex } from '../pages/titles.ts';
import { readNote } from './facts.ts';
import { slipsAmong } from './slips.ts';
import { countTags } from './tags.ts';
import type { Backlink, DeadName, DeadNames, DeadNamesAnswer, Names, NamesAnswer, NoteFacts, ReadLink, ReadNote, TagUse, Used, UsedValues } from './types.ts';

export type NoteSource = Pick<PageStore, 'entries' | 'read' | 'onChange' | 'onStopped'>;
type Log = (level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown) => void;

/** Notes read between two turns of the loop: enough to keep the disk busy, few enough to parse in a few milliseconds. */
const BATCH = 16;
/** Properties that are a note's own, so no value of them is worth offering for another. */
const OWN = new Set(['created', 'modified', 'aliases', 'title', 'provenance']);

interface Kept { stamp: string; mtime: number; note: ReadNote }

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const treeOf = (id: string) => id.slice(0, id.indexOf('/')) as Tree;

/** The name a link waits for, without a page's extension; null where no new note could answer it (an address outside the trees). */
function awaited(link: ReadLink): string | null {
  if (link.path === null) return askedName(link.name);
  return (TREES as readonly string[]).includes(treeOf(link.path)) ? askedName(pageName(link.path)) : null;
}

/** Letters of a sentence kept on each side of a link, a word more or less. */
const BESIDE = 120;

/** A sentence without what is far from its link: some have no end. */
function cut(sentence: string, [from, to]: [number, number]): NonNullable<Used['words']> {
  const start = from <= BESIDE ? 0 : from - (/\s(\S.*)$/s.exec(sentence.slice(from - BESIDE, from))?.[1]!.length ?? 0);
  const end = sentence.length - to <= BESIDE ? sentence.length : to + (/^.*\S(?=\s)/s.exec(sentence.slice(to, to + BESIDE))?.[0].length ?? 0);
  const [before, after] = [start ? '\u2026' : '', end < sentence.length ? '\u2026' : ''];
  const moved = before.length - start;
  return { text: before + sentence.slice(start, end) + after, at: [from + moved, to + moved] };
}

/** Which note a name reaches among one set of notes; each name is worked out once. */
class Leads {
  readonly #titles: TitleIndex<Titled>;
  readonly #byName = new Map<string, string | null>();

  constructor(notes: ReadonlyMap<string, Kept>) {
    this.#titles = titleIndex([...notes].map(([id, { note }]) => ({ id, tree: treeOf(id), title: note.title })));
  }

  named(name: string): string | null {
    let to = this.#byName.get(name);
    if (to === undefined) this.#byName.set(name, to = this.#titles.resolve(name)?.id ?? null);
    return to;
  }
}

export class NoteIndex {
  readonly #source: NoteSource;
  readonly #log: Log;
  readonly #changedAt: () => ReadonlyMap<string, number> | null;
  /** What it last gave. */
  #dates: ReadonlyMap<string, number> | null = null;
  /** The names no note answers to, as they were last worked out. */
  #dead: DeadNames | null = null;
  /** By id, in the order of the ids. */
  #notes: ReadonlyMap<string, Kept> = new Map();
  /** Made at the first question after a note came or went; an edit moves no name. */
  #leads: Leads | null = null;
  // begins at the time, so a window that outlives a restart of the server never takes the new count for its own
  #revision = Date.now();
  #built = false;
  /** A question needs a walk that has not begun: the first build, or one for a change through the store. */
  #dirty = true;
  /** Pages the store told of, read again whatever their stamp says. */
  #told = new Set<string>();
  /** The last walk a question needed. One that fails leaves #dirty set, so nothing waits on it twice. */
  #needed: Promise<unknown> = Promise.resolve();
  /** A question waits for a walk behind the one that runs. */
  #waiting = false;
  #tail: Promise<unknown> = Promise.resolve();
  #queued: Promise<void> | null = null;

  /** `changedAt` says when each note changed, and gives the same map while nothing moved (pages/lately.ts); null leaves the files' own dates. */
  constructor(source: NoteSource, log: Log, changedAt: () => ReadonlyMap<string, number> | null = () => null) {
    this.#source = source;
    this.#log = log;
    this.#changedAt = changedAt;
    source.onChange((change) => {
      this.#dirty = true;
      this.#told.add(change.page);
    });
    // what a stopped rename moved and rewrote is told by nobody
    source.onStopped(() => { this.#dirty = true; });
  }

  /** Looks at the disk again, for what was changed outside the store. No question waits for it, and one that fails leaves the answers as they were. */
  refresh(): Promise<void> {
    // a walk not yet begun will see everything this caller wants seen
    if (!this.#queued) {
      const walk = this.#tail.then(() => {
        this.#queued = null;
        const needed = this.#dirty;
        const run = this.#walk(needed);
        if (needed) this.#needed = run;
        return run;
      });
      this.#tail = walk.catch(() => {});
      // one that gave way did not see it all, so its caller waits for the walk it gave way to
      this.#queued = walk.then((whole) => (whole ? undefined : this.refresh()));
    }
    return this.#queued;
  }

  /** Settles once the answers hold every change the store made before now. */
  async #current(): Promise<void> {
    if (this.#dirty) {
      this.#waiting = true;
      await this.refresh();
    } else await this.#needed;
  }

  async #htmlOf(id: string): Promise<string | null> {
    try {
      return (await this.#source.read(id))?.html ?? null;
    } catch (err) {
      this.#log('warn', 'pages.names: a note does not read, so it is left out', { id, why: String(err) });
      return null;
    }
  }

  /** Reads the notes that are due into `next`, until `givesWay` says to stop. */
  async #read(due: readonly PageEntry[], next: Map<string, Kept>, givesWay: () => boolean): Promise<void> {
    for (let i = 0; i < due.length && !givesWay(); i += BATCH) {
      if (i) await nextTurn();
      await Promise.all(due.slice(i, i + BATCH).map(async (page) => {
        const html = await this.#htmlOf(page.id);
        if (html === null) return;
        try {
          next.set(page.id, { stamp: `${page.mtime}:${page.size}`, mtime: page.mtime, note: readNote(page.id, html) });
        } catch (err) {
          this.#log('warn', 'pages.names: a note does not parse, so it is left out', { id: page.id, why: String(err) });
        }
      }));
    }
  }

  /** Walks the library. False when it gave way to a walk that a question waits for, and so changed nothing. */
  async #walk(needed: boolean): Promise<boolean> {
    const start = performance.now();
    const told = this.#told;
    this.#told = new Set();
    this.#dirty = false;
    this.#waiting = false;
    const givesWay = () => !needed && this.#waiting;
    const next = new Map<string, Kept>();
    const due: PageEntry[] = [];
    try {
      for await (const page of this.#source.entries()) {
        if (givesWay()) return false;
        const was = this.#notes.get(page.id);
        if (was?.stamp === `${page.mtime}:${page.size}` && !told.has(page.id)) next.set(page.id, was);
        else due.push(page);
      }
      await this.#read(due, next, givesWay);
    } catch (err) {
      if (needed) this.#dirty = true;
      for (const id of told) this.#told.add(id);
      throw err;
    }
    if (givesWay()) return false;
    const changed = this.#keep(next);
    this.#log('info', this.#built ? 'pages.names.refresh' : 'pages.names.build',
      { notes: next.size, read: due.length, changed, ms: Math.round(performance.now() - start) });
    this.#built = true;
    return true;
  }

  /** Takes what a walk found for the answers from now on; whether it differs from what was held. */
  #keep(next: ReadonlyMap<string, Kept>): boolean {
    const sameIds = next.size === this.#notes.size && [...next.keys()].every((id) => this.#notes.has(id));
    const same = (id: string, kept: Kept) => this.#notes.get(id) === kept || isDeepStrictEqual(this.#notes.get(id), kept);
    if (sameIds && [...next].every(([id, kept]) => same(id, kept))) return false;
    this.#notes = new Map([...next].sort(([a], [b]) => byText(a, b)));
    if (!sameIds) this.#leads = null;
    this.#revision++;
    return true;
  }

  #named(name: string): string | null {
    this.#leads ??= new Leads(this.#notes);
    return this.#leads.named(name);
  }

  /** The note a link leads to. An address is taken exactly: another case, folder or extension of a note's own leads nowhere. */
  #to(link: ReadLink): string | null {
    if (link.path === null) return this.#named(link.name);
    return this.#notes.has(link.path) ? link.path : null;
  }

  /** The names, or the revision alone when it is still the one the caller has. */
  names(): Promise<Names>;
  names(since: number | undefined): Promise<NamesAnswer>;
  async names(since?: number): Promise<NamesAnswer> {
    await this.#current();
    const dates = this.#changedAt();
    if (dates !== this.#dates) this.#revision++;
    this.#dates = dates;
    const revision = this.#revision;
    if (since === revision) return { revision };
    const rows = [...this.#notes].map(([id, { mtime, note }]) =>
      ({ id, title: note.title, folder: note.folder, aliases: note.aliases, words: note.words, mtime: dates ? dates.get(id) ?? 0 : mtime }));
    return { revision, rows };
  }

  async facts(id: string): Promise<NoteFacts | null> {
    await this.#current();
    const note = this.#notes.get(id)?.note;
    return note ? { ...note, id, links: note.links.map((link) => ({ ...link, to: this.#to(link) })) } : null;
  }

  /** The other notes that link to `id`, by title. A template's link is a blank's, and no mention. */
  async backlinks(id: string): Promise<Backlink[]> {
    await this.#current();
    const found: Backlink[] = [];
    for (const [from, { note }] of this.#notes) {
      const here = from === id || isUnread(from) ? [] : note.links.filter((l) => this.#to(l) === id);
      if (!here.length) continue;
      const sentences = here.flatMap((l) => (l.sentence === null ? [] : [{ text: l.sentence, at: l.at! }]));
      found.push({ id: from, title: note.title, folder: note.folder, topic: here.some((l) => l.kind === 'topic'), sentences });
    }
    // the notes come by id, and a sort keeps the order of equals
    return found.sort((a, b) => byText(a.title, b.title));
  }

  /** The values notes hold, property by property; a note counts once for a value it repeats, and a template not at all. */
  async values(): Promise<UsedValues> {
    await this.#current();
    const found = new Map<string, Map<string, number>>();
    for (const [id, { note }] of this.#notes) {
      if (isUnread(id)) continue;
      for (const [property, values] of Object.entries(note.values)) {
        if (!values.length || OWN.has(property.split('.', 1)[0]!)) continue;
        let counts = found.get(property);
        if (!counts) found.set(property, counts = new Map());
        for (const value of new Set(values)) counts.set(value, (counts.get(value) ?? 0) + 1);
      }
    }
    return Object.fromEntries([...found].map(([property, counts]) => [property,
      [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || byText(a.value, b.value))]));
  }

  /** The tags notes have, a template's left out, each with the number of notes a search for it finds. */
  async tags(): Promise<TagUse[]> {
    await this.#current();
    return countTags([...this.#notes].flatMap(([id, { note }]) => (isUnread(id) ? [] : [note.values])));
  }

  /** The other names that one note alone goes by, which open that note (noteLinks in wiki/note-edit.ts). */
  #otherNames(): Set<string> {
    const by = otherNames([...this.#notes].map(([id, { note }]) => ({ id, aliases: note.aliases })));
    return new Set([...by].flatMap(([at, one]) => (one ? [at] : [])));
  }

  /** Every link that waits for a note, with the name it waits for and that name's key. A template's are a blank's, and wait for none. */
  *#deadLinks(): Generator<{ from: string; note: ReadNote; link: ReadLink; name: string; at: string }> {
    const others = this.#otherNames();
    for (const [from, { note }] of this.#notes) {
      if (isUnread(from)) continue;
      for (const link of note.links) {
        const name = this.#to(link) === null ? awaited(link) : null;
        // an address can miss a note whose name is there: the address is wrong, the name is not dead
        const at = name && key(name);
        if (name && at && !others.has(at) && this.#named(name) === null) yield { from, note, link, name, at };
      }
    }
  }

  /** Every name that is used and that no note answers to, those in the most notes first; or the revision alone when it is still the one the caller has. */
  deadNames(): Promise<DeadNames>;
  deadNames(since: number | undefined): Promise<DeadNamesAnswer>;
  async deadNames(since?: number): Promise<DeadNamesAnswer> {
    await this.#current();
    const revision = this.#revision;
    if (since === revision) return { revision };
    if (this.#dead?.revision !== revision) this.#dead = { revision, names: this.#listDead() };
    return this.#dead;
  }

  /** The notes whose links wait for a name, each with the addresses it has for it. */
  async waiting(name: string): Promise<Map<string, string[]>> {
    await this.#current();
    const uses = new Map<string, string[]>();
    for (const { from, link, at } of this.#deadLinks()) {
      if (at !== key(name)) continue;
      const paths = uses.get(from) ?? [];
      if (link.path !== null && !paths.includes(link.path)) paths.push(link.path);
      uses.set(from, paths);
    }
    return uses;
  }

  #listDead(): DeadName[] {
    const found = new Map<string, DeadName>();
    for (const { from, note, link, name, at } of this.#deadLinks()) {
      let dead = found.get(at);
      if (!dead) {
        dead = { name, count: 0, notes: [], file: namesFile(name), used: { id: from, title: note.title, words: null }, near: [], start: { title: name } };
        found.set(at, dead);
      }
      dead.count++;
      if (dead.notes.at(-1) !== from) dead.notes.push(from);
      if (!dead.used.words && link.sentence) dead.used = { id: from, title: note.title, words: cut(link.sentence, link.at!) };
      const folder = link.path === null || dead.start.folder ? null : folderFor(link.path);
      if (folder) dead.start = { title: name, folder };
    }
    // a link is pointed at a note by its title, which has to reach it
    const reached = [...this.#notes].filter(([id, { note }]) => !isUnread(id) && !UNLINKABLE.test(note.title) && this.#named(note.title) === id);
    const near = slipsAmong(reached.map(([id, { note }]) => ({ id, title: note.title, aliases: note.aliases })));
    for (const dead of found.values()) if (!dead.file) dead.near = near(dead.name.slice(dead.name.lastIndexOf('/') + 1));
    return [...found].sort(([a, x], [b, y]) => y.notes.length - x.notes.length || y.count - x.count || byText(a, b)).map(([, dead]) => dead);
  }
}
