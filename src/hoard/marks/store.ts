// The marks sidecars, on the main side. One file per chapter that has marks, at
// .neo/<bookId>/chapters/<chId>.json, mirroring the chapter's own path as the spec has
// it, and one per page of the library's trees that has marks, at .neo/marks/<tree>/<path>.json
// with the page's .html kept in the name. A page is named by its id, <tree>/<path>. The window never names a path, a time or an author: it sends ids and words, and
// this file decides the rest.
//
// Each action reads the file afresh, changes it and writes it whole (temporary file,
// fsync, rename), so a mark another device added since the last read is kept, and a
// crash leaves the old file or the new one. Actions on one file wait for each other.
// A file that does not read as the schema says is reported and left alone: no action
// writes over it until someone mends it. Reading never writes.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { HoardMarksV1, Mark, MarkAnchor, MarkKind, MarkState, MarkWho } from '../../generated/hoard-marks-v1.js';
import { validateHoardMarksV1 } from '../../generated/validators.cjs';
import { folderLinkProblem, folderLinkText, oneName } from '../files.ts';
import { idOf, marksOf, PageRefused, parseId } from '../pages/identity.ts';
import { diskWriter, StaleWrite, type LibraryWriter } from '../writer.ts';
import { asksSame, isSuggestion, newMark, reply, transition, type Asked } from './model.ts';
import { hasSwap } from './swap.ts';

type Level = 'error' | 'warn' | 'info' | 'debug';

export interface MarkStoreOptions {
  library: () => string;
  now?: () => Date;
  /**
   * Makes a mark ('m') or reply ('e') id; random when absent. The server makes them from the
   * op's Idempotency-Key, so an add or a reply made again under the same key finds its id
   * already there and is not made twice.
   */
  newId?: (prefix: 'm' | 'e') => string;
  /** The library's last commit, or null. */
  head?: () => Promise<string | null>;
  /** How a sidecar is written; the disk when absent. */
  writer?: LibraryWriter;
  /** Told after every write, so the library's history takes the sidecar. */
  wrote?: (name: string) => void;
  /** Whether the library serves a path (the server's --folders); absent, all of it. */
  serves?: (path: string) => boolean;
  log: (level: Level, message: string, data?: unknown) => void;
}

interface ChapterIds { bookId: string; chId: string }
interface PageTarget { page: string }
/** Where marks live: a chapter of a book, or a page named by its id. */
export type MarkTarget = ChapterIds | PageTarget;

const isPage = (target: MarkTarget): target is PageTarget => 'page' in target;
const labelOf = (target: MarkTarget) => (isPage(target) ? target.page : `${target.bookId}/${target.chId}`);

/**
 * A validated request from the window names its place as page, or as bookId and chId
 * (the schemas allow nothing else); this gives the store the one it was sent.
 */
export function targeted<R extends { page?: string; bookId?: string; chId?: string }>(req: R): Omit<R, 'page' | 'bookId' | 'chId'> & MarkTarget {
  const { page, bookId, chId, ...rest } = req;
  if (page !== undefined) return { ...rest, page };
  if (bookId === undefined || chId === undefined) throw new TypeError('a marks request names a page, or a book and a chapter');
  return { ...rest, bookId, chId };
}

interface Body {
  kind: MarkKind;
  anchor: Omit<MarkAnchor, 'commit'>;
  body?: string;
  proposed?: string;
}
export type AddRequest = MarkTarget & Body;
export type ReplyRequest = MarkTarget & { markId: string; body: string };
export type StateRequest = MarkTarget & { markId: string; state: MarkState; shown?: Asked; on?: string };
/**
 * Nothing was written when one of these is there. `changed`: the mark asks for other words than
 * the ones the writer was shown. `unread`: the file of the page named by `on` does not read as
 * the mark asks.
 */
export interface StateAnswer { marks: Mark[]; changed?: true; unread?: true }

export interface Listed {
  chapters: Record<string, Mark[]>;
  /** Chapters whose sidecar is there but does not read; the log says why. */
  unreadable: string[];
  /** Changes whenever one of the book's marks files does. */
  stamp: string;
}

export class MarkFileError extends Error {
  readonly file: string;
  constructor(file: string, why: string) {
    super(`${file} cannot be read as marks (${why}); it is left as it is until it is mended`);
    this.name = 'MarkFileError';
    this.file = file;
  }
}

const chaptersDir = (library: string, bookId: string) => path.join(library, '.neo', oneName(bookId, 'bookId'), 'chapters');

export function sidecarPath(library: string, bookId: string, chId: string): string {
  return path.join(chaptersDir(library, bookId), `${oneName(chId, 'chId')}.json`);
}

/** A page's sidecar; throws PageRefused for an id that is not a safe page id. */
export function pageSidecarPath(library: string, page: string): string {
  return path.join(library, ...marksOf(page).split('/'));
}

const fileOf = (library: string, target: MarkTarget) =>
  isPage(target) ? pageSidecarPath(library, target.page) : sidecarPath(library, target.bookId, target.chId);

function stampOf(dir: string): string {
  const files = (existsSync(dir) ? readdirSync(dir).sort() : []).flatMap((name) => {
    const at = name.endsWith('.json') ? statSync(path.join(dir, name), { throwIfNoEntry: false }) : undefined;
    return at ? [`${name}:${at.ino}:${at.mtimeMs}:${at.size}`] : [];
  });
  return files.join('|');
}

export function randomId(prefix: 'm' | 'e'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class MarkStore {
  readonly #o: MarkStoreOptions;
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(options: MarkStoreOptions) {
    this.#o = options;
  }

  /** Whether the book's marks files are as they were when a listBook answer took this stamp. */
  unchangedSince(bookId: string, stamp: string): boolean {
    return stampOf(chaptersDir(this.#o.library(), bookId)) === stamp;
  }

  /** Every chapter's marks in a book. A page is read with list(). */
  async listBook(bookId: string): Promise<Listed> {
    const dir = chaptersDir(this.#o.library(), bookId);
    const stamp = stampOf(dir); // taken first: a change while the files are read shows in the next stamp
    const out: Listed = { chapters: {}, unreadable: [], stamp };
    if (!existsSync(dir)) return out;
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.json')) continue;
      const chId = name.slice(0, -'.json'.length);
      try {
        out.chapters[chId] = this.#read(path.join(dir, name)).marks;
      } catch (err) {
        if (!(err instanceof MarkFileError)) throw err;
        out.unreadable.push(chId);
      }
    }
    return out;
  }

  #unserved(target: MarkTarget): boolean {
    return isPage(target) && this.#o.serves?.(target.page) === false;
  }

  // The file a change writes. A page the library does not serve is one that is not there.
  #fileOf(target: MarkTarget): string {
    const file = fileOf(this.#o.library(), target);
    if (this.#unserved(target)) throw new PageRefused('missing', `${labelOf(target)} is not a page: the server does not serve it`);
    return file;
  }

  /** One page's marks, after any write to it queued before; throws MarkFileError for a file that does not read. */
  async list(page: string): Promise<Mark[]> {
    const file = pageSidecarPath(this.#o.library(), page);
    if (this.#unserved({ page })) return [];
    return this.#queued(file, async () => this.#read(file).marks);
  }

  /** One chapter's marks, after any write to it queued before; throws MarkFileError for a file that does not read. */
  async chapter(bookId: string, chId: string): Promise<Mark[]> {
    const file = sidecarPath(this.#o.library(), bookId, chId);
    return this.#queued(file, async () => this.#read(file).marks);
  }

  async add(req: AddRequest, who: MarkWho): Promise<{ id: string; marks: Mark[] }> {
    const file = this.#fileOf(req);
    // Made once, outside the retries, so a re-run of the op makes the same id however many it met.
    const id = this.#id('m');
    return this.#queued(file, () => this.#retrying(file, async () => {
      const { data, raw } = this.#load(file);
      const commit = this.#o.head ? await this.#o.head() : null;
      // An id the store has seen is a re-run of an add that landed (see MarkStoreOptions.newId).
      if (data.marks.some((m) => m.id === id)) {
        this.#o.log('info', 'marks.add: the mark is there already, so the add is not made again', { file, id });
        return { id, marks: data.marks };
      }
      const mark = newMark({
        id, kind: req.kind, anchor: { ...req.anchor, commit }, body: req.body, proposed: req.proposed, who, at: this.#now(),
      });
      const marks = [...data.marks, mark];
      if (isPage(req)) this.#pageStillThere(req.page);
      await this.#write(file, marks, { action: 'add', id, kind: req.kind }, raw);
      return { id, marks };
    }));
  }

  /** Marks made elsewhere (an import), added after the chapter's or the page's own. */
  async addAll(page: string, made: Mark[]): Promise<void>;
  async addAll(bookId: string, chId: string, made: Mark[]): Promise<void>;
  async addAll(first: string, second: string | Mark[], third?: Mark[]): Promise<void> {
    const [target, made] = typeof second === 'string' ? [{ bookId: first, chId: second }, third ?? []] : [{ page: first }, second];
    const file = this.#fileOf(target);
    await this.#queued(file, () => this.#retrying(file, async () => {
      if (made.length === 0) return;
      const { data, raw } = this.#load(file);
      if (isPage(target)) this.#pageStillThere(first);
      await this.#write(file, [...data.marks, ...made], { action: 'add-all', marks: made.length }, raw);
    }));
  }

  async reply(req: ReplyRequest, who: MarkWho): Promise<{ marks: Mark[] }> {
    const id = this.#id('e');
    return this.#change(req, (mark) => this.#reply(mark, { id, who, at: this.#now(), body: req.body }), 'reply');
  }

  async setState(req: StateRequest, who: MarkWho): Promise<StateAnswer> {
    const { shown, on } = req;
    let why: 'changed' | 'unread' | null = null;
    const answer = await this.#change(req, (mark) => {
      why = null; // the change is made again when the file was written meanwhile
      if (shown !== undefined && !asksSame(mark, shown)) why = 'changed';
      else if (on !== undefined && !hasSwap(this.#pageText(req, on), mark)) why = 'unread';
      return why || mark.state === req.state ? mark : transition(mark, req.state, who, this.#now(), on);
    }, `state:${req.state}`);
    return why ? { ...answer, [why]: true } : answer;
  }

  /**
   * A reviewer's verdict on a suggestion: the change of state and, when there is one, the
   * reviewer's reason as a comment in its thread, in one write.
   */
  async review(req: StateRequest, who: MarkWho, note?: string): Promise<{ marks: Mark[] }> {
    const id = note === undefined ? null : this.#id('e');
    return this.#change(req, (mark) => {
      if (!isSuggestion(mark.kind)) throw new RangeError(`${req.markId} is a ${mark.kind}, not a suggestion`);
      const at = this.#now();
      // A mark already in the verdict's state is a re-run of a verdict that landed.
      const moved = mark.state === req.state ? mark : transition(mark, req.state, who, at);
      return id === null || note === undefined ? moved : this.#reply(moved, { id, who, at, body: note });
    }, `review:${req.state}`);
  }

  async #change(req: MarkTarget & { markId: string }, change: (mark: Mark) => Mark, action: string): Promise<{ marks: Mark[] }> {
    const file = this.#fileOf(req);
    return this.#queued(file, () => this.#retrying(file, async () => {
      const { data, raw } = this.#load(file);
      const i = data.marks.findIndex((m) => m.id === req.markId);
      if (i === -1) throw new RangeError(`no mark ${req.markId} in ${labelOf(req)}`);
      const marks = data.marks.slice();
      marks[i] = change(marks[i]);
      if (marks[i] === data.marks[i]) {
        this.#o.log('info', 'marks: the change is there already, so nothing is written', { file, action, id: req.markId });
        return { marks };
      }
      await this.#write(file, marks, { action, id: req.markId }, raw);
      return { marks };
    }));
  }

  /** The page a mark was read on, as its file has it; nothing for one that has no file, or that the library does not serve. */
  #pageText(target: MarkTarget, on: string): string {
    const page = isPage(target) ? idOf(parseId(target.page)) : `${oneName(target.bookId, 'bookId')}/chapters/${oneName(on, 'chId')}.html`;
    const file = path.join(this.#o.library(), ...page.split('/'));
    return this.#o.serves?.(page) !== false && existsSync(file) ? readFileSync(file, 'utf8') : '';
  }

  #queued<T>(file: string, run: () => Promise<T>): Promise<T> {
    const before = this.#queues.get(file) ?? Promise.resolve();
    const next = before.then(run, run);
    const settled = next.catch(() => {});
    this.#queues.set(file, settled);
    settled.then(() => { if (this.#queues.get(file) === settled) this.#queues.delete(file); }, () => {});
    return next;
  }

  // Page marks live under .neo/marks, and a link in that folder could lead a read or a write
  // out of the library. Like a page file (PageStore.inside), the real path of the nearest part
  // that exists must stay inside it. A chapter's sidecar is not under it and is not looked at.
  #contained(file: string): void {
    const problem = folderLinkProblem(this.#o.library(), '.neo/marks', file);
    if (!problem) return;
    this.#o.log('warn', 'marks.refused', { file, reason: problem });
    throw new PageRefused('unsafe', `${file} is not a marks path: ${folderLinkText(problem, '.neo/marks')}`);
  }

  // add() waits for head() between reading the marks and writing them (addAll() may wait in the
  // queue behind such a write). A rename that moves
  // the page and its marks file in that wait would have this write recreate the old file, so
  // the mark would stay under an id that is no longer a page. A rename moves the page file
  // first and nothing awaits between this check and the write, so a page that is still here
  // when the write starts is one whose marks file has not been moved either.
  #pageStillThere(page: string): void {
    const ref = parseId(page);
    if (existsSync(path.join(this.#o.library(), ref.tree, ...ref.path.split('/')))) return;
    this.#o.log('warn', 'marks.refused', { page, reason: 'the page is gone, say renamed, so a mark added to it would be left under its old id' });
    throw new PageRefused('missing', `${page} is not a page, so no mark is added to it`);
  }

  // A change reads, changes and writes; a device's write that lands between the read and the
  // write makes the write stale, so the change starts again on what is there now.
  async #retrying<T>(file: string, run: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await run();
      } catch (err) {
        if (!(err instanceof StaleWrite) || attempt >= 5) throw err;
        this.#o.log('info', 'marks.stale: the file changed between the read and the write, so the change is made again', { file, attempt });
      }
    }
  }

  #read(file: string): HoardMarksV1 {
    return this.#load(file).data;
  }

  /** The marks, and the text they were read from (null: no file), for the write's base. */
  #load(file: string): { data: HoardMarksV1; raw: string | null } {
    this.#contained(file);
    if (!existsSync(file)) return { data: { version: 1, marks: [] }, raw: null };
    let data: unknown;
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
      data = JSON.parse(raw);
    } catch (err) {
      throw this.#unreadable(file, err instanceof Error ? err.message : String(err));
    }
    if (!validateHoardMarksV1(data)) {
      const why = (validateHoardMarksV1.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
      throw this.#unreadable(file, why);
    }
    return { data, raw };
  }

  #unreadable(file: string, why: string): MarkFileError {
    const err = new MarkFileError(file, why);
    this.#o.log('error', `marks: ${err.message}`, { file });
    return err;
  }

  async #write(file: string, marks: Mark[], trace: Record<string, unknown>, base: string | null): Promise<void> {
    this.#contained(file);
    const data: HoardMarksV1 = { version: 1, marks };
    if (!validateHoardMarksV1(data)) throw new TypeError(`marks: refusing to write ${file}: ${JSON.stringify(validateHoardMarksV1.errors)}`);
    await (this.#o.writer ?? diskWriter).write(file, `${JSON.stringify(data, null, 2)}\n`, base);
    this.#o.log('debug', 'marks.write', { file, marks: marks.length, ...trace });
    this.#o.wrote?.('.neo');
  }

  /**
   * A reply, unless the thread holds its id already: a re-run of a reply that landed. The id
   * is made by the caller before its retries, so each attempt and each re-run uses the same one.
   */
  #reply(mark: Mark, entry: Parameters<typeof reply>[1]): Mark {
    return mark.thread.some((e) => e.id === entry.id) ? mark : reply(mark, entry);
  }

  #now(): string {
    return (this.#o.now?.() ?? new Date()).toISOString();
  }

  #id(prefix: 'm' | 'e'): string {
    return (this.#o.newId ?? randomId)(prefix);
  }
}
