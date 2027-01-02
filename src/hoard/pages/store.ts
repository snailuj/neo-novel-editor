// Pages as files, on the main side. The library has a folder at its root for
// each tree (identity.ts), and a page is one .html file in one (subfolders allowed); its title is
// its file name without .html. Every reader (search, the companion, review, the git
// layer) lists and reads pages here.
//
// A listing walks the folders and stats each file, never opening a body, so a library of
// thousands of pages costs a walk. A write lands only while the file still holds what the
// caller read (the rule pages.edit keeps), so a change that arrived from another device
// is never written over. Every refusal is logged; every request names its page by an id
// that identity.ts has checked, so no path leaves its tree.
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { opendir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { validateHoardRenameV1 } from '../../generated/validators.cjs';
import type { HoardMarksV1, Mark } from '../../generated/hoard-marks-v1.js';
import type { HoardRenameV1 } from '../../generated/hoard-rename-v1.js';
import { isHtmlNote, noteBlocks } from '../../librarian/html-note.ts';
import { key } from '../../librarian/links.ts';
import { movedNote, type Reword } from '../../librarian/note-address.ts';
import { booksWithOwnRepo, type AuthorsEdit } from '../../../server/history/commit.ts';
import type { GitLayer, Paired } from '../../../server/history/layer.ts';
import { isGuess } from '../companion/finding.ts';
import type { Anchor } from '../marks/anchor.ts';
import { fileAbove, folderLinkProblem, folderLinkText } from '../files.ts';
import { merge } from '../wiki/note-merge.ts';
import { diskWriter, StaleWrite, type LibraryWriter } from '../writer.ts';
import { checkPath, checkTitle, idOf, isUnread, marksOf, PageRefused, parseId, titleOf, TREES, type PageRef, type Tree } from './identity.ts';
import { editsFor, point, relink, retargeting, rewording, sparing, strays, type WindowEdit } from './rewrite.ts';
import { Titles } from './titles.ts';

type Level = 'error' | 'warn' | 'info' | 'debug';

export interface PageStoreOptions {
  library: () => string;
  /** Takes writes into the library's history; absent, pages are written without it. */
  layer?: Pick<GitLayer, 'wrote'> & {
    /** As GitLayer.around; the server's also takes the files renamed, to keep them in a history whose clone ignores their new places. */
    around<T>(paths: readonly string[], apply: () => Promise<T>, as?: Who, wrote?: (result: T) => boolean, moved?: readonly { from: string; to: string }[], authors?: AuthorsEdit): Promise<Paired<T>>;
  };
  log: (level: Level, message: string, data?: unknown) => void;
  /** How a page, sidecar or note is written, moved or removed; the disk when absent. */
  writer?: LibraryWriter;
  /** Told before each step of a rename, so a test can stop it part way; the step may throw. */
  onStep?: (step: 'journal' | 'move' | 'sidecar' | 'marks' | 'rewrite', file: string) => void;
  /** Whether the library serves a path (the server's --folders); absent, all of it. */
  serves?: (path: string) => boolean;
}

export interface PageEntry {
  id: string;
  tree: Tree;
  path: string;
  title: string;
  size: number;
  /** Milliseconds since the epoch. */
  mtime: number;
}

export interface PageFile extends Omit<PageEntry, 'size' | 'mtime'> {
  html: string;
}

export type Written = { ok: true } | { ok: false; reason: 'missing' | 'stale' };

export type Who = 'author' | 'librarian';

/** One stored page that changed on disk; see PageStore.onChange. */
export interface PageChange {
  /** The page's id after the change. */
  page: string;
  /** For a rename, the id the page had. */
  from?: string;
  kind: 'edit' | 'create' | 'rename' | 'import';
  who: Who;
  /** The page's HTML before the change; empty for a new page. */
  before: string;
  after: string;
}

/** Link edits for one chapter of the open book, for the window to make through the host's `replace`. */
export interface ChapterEdits {
  bookId: string;
  chId: string;
  edits: WindowEdit[];
}

export interface Renamed {
  /** The page's id now. */
  id: string;
  from: string;
  /** Files this call wrote with a link changed, the open book's chapters not among them. */
  rewrittenFiles: number;
  rewrittenLinks: number;
  /** Links to the page that markup splits, which could not be rewritten and were left. */
  skipped: number;
  /** An ordinary HTML note's heading still reads as the old title: it is the writer's words, so it was left. */
  headingLeft: boolean;
  deferred: ChapterEdits[];
}

/** One note that had its links changed. */
type Pointed = Pick<PageChange, 'page' | 'before' | 'after'>;
/** How many of the last changes of links can be undone. */
const POINTED_KEPT = 20;

// The note of a rename in progress; see schemas/hoard-rename-v1.json.
const JOURNAL = '.neo/pages/.rename.json';
/** The note of the last rename that could not be finished, kept to look at. */
const SET_ASIDE = '.neo/pages/.rename-set-aside.json';
// The last renames that finished, so a repeated request can be told it is done already.
const RECORD = '.neo/pages/renames.json';
const RECORD_LENGTH = 50;
const CHAPTER = /^(book-[^/]+)\/chapters\/([^/]+)\.html$/;
// Folders at the library's root whose notes keep the links they have: NEO's own copies, the
// other versions the server saved of notes that clashed (server/settle.ts), and a vault's
// superseded pages, which stay as they were.
const LEFT_AS_THEY_ARE = new Set(['Backups', 'Conflicts', 'Exports', '_deprecated', 'node_modules']);
const sidecarOf = (id: string) => `.neo/pages/${id}.json`;
// A write's base must be the bytes: text decoded from a file that is not UTF-8 does not give them back.
const bytesNow = (file: string): Buffer | null => {
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
};
const readNow = (file: string): string | null => bytesNow(file)?.toString('utf8') ?? null;
// Windows numbers files in 64 bits, more than a plain stat's number holds: two files would round to one, and a rename would move one over the other.
const sameFile = (a: string, b: string) => {
  const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];
  return x.ino === y.ino && x.dev === y.dev;
};

/** Whether a path in the library is outside the trees, the books and the folders whose notes are left alone. */
function isElsewhere(rel: string): boolean {
  const steps = rel.split('/');
  const top = steps[0]!;
  return steps.every((s) => s !== '' && !s.startsWith('.') && !s.includes('\\')) && !(TREES as readonly string[]).includes(top)
    && !top.startsWith('book-') && !LEFT_AS_THEY_ARE.has(top);
}

/** Whether a rename met a page that is gone or a place that is taken, which running it again would only meet again. */
const cannotFinish = (err: unknown): err is PageRefused => err instanceof PageRefused && (err.code === 'missing' || err.code === 'taken');

export class PageStore {
  protected readonly o: PageStoreOptions;
  #tail: Promise<unknown> = Promise.resolve();
  // changes asked for and not done yet
  #waiting = 0;
  // Built on first use and kept by create and rename; list() builds it again, since pages
  // also arrive through sync. Null until then, or after a rename failed part way.
  #titles: Titles<PageEntry> | null = null;
  // counts each write, create and rename as it starts and as it ends: odd while one runs
  #changes = 0;
  // a list set its walk aside (a change ran beside it), so the index may lack a page that
  // came by sync: the next title check walks again, from inside the queue
  #stale = false;
  /** The links last led to other pages, by what undoes them. */
  readonly #pointed = new Map<string, Pointed[]>();
  readonly #listeners = new Set<(change: PageChange) => void>();
  readonly #stopListeners = new Set<() => void>();

  get #writer(): LibraryWriter {
    return this.o.writer ?? diskWriter;
  }

  constructor(options: PageStoreOptions) {
    this.o = options;
  }

  /** Whether a path, or a page id, is part of the library as served. */
  serves(rel: string): boolean {
    return this.o.serves?.(rel) ?? true;
  }

  protected file(ref: PageRef): string {
    return path.join(this.o.library(), ref.tree, ...ref.path.split('/'));
  }

  /**
   * The page's file, refused when its real path leaves its tree. checkPath keeps `..` out
   * of a path, but a symlinked folder or file inside a tree can still lead out of it. For
   * a file not there yet, the nearest folder that is decides; a dangling link is refused.
   */
  protected inside(ref: PageRef): string {
    if (!this.serves(idOf(ref))) throw new PageRefused('unsafe', `${idOf(ref)} is not a page path: the server does not serve it`);
    const file = this.file(ref);
    const problem = folderLinkProblem(this.o.library(), ref.tree, file);
    if (problem) throw new PageRefused('unsafe', `${idOf(ref)} is not a page path: ${folderLinkText(problem, ref.tree)}`);
    const blocker = fileAbove(path.join(this.o.library(), ref.tree), ref.path);
    if (blocker) throw new PageRefused('unsafe', `${idOf(ref)} is not a page path: ${blocker} is a file, not a folder`);
    return file;
  }

  /** Whether a page's file is there now, served and not beyond a link. */
  has(id: string): boolean {
    try {
      return lstatSync(this.inside(parseId(id)), { throwIfNoEntry: false })?.isFile() ?? false;
    } catch (err) {
      if (err instanceof PageRefused) return false;
      throw err;
    }
  }

  /** Runs one request, logging it if it is refused. */
  protected async op<T>(name: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof PageRefused) this.o.log('warn', 'pages.refused', { op: name, code: err.code, reason: err.message });
      throw err;
    }
  }

  /** Every page, one at a time, in no set order. Reads no body. */
  async *entries(): AsyncGenerator<PageEntry> {
    for (const tree of TREES) {
      const problem = folderLinkProblem(this.o.library(), tree, path.join(this.o.library(), tree));
      if (problem === 'root') this.o.log('warn', `pages: ${folderLinkText(problem, tree)}, so its pages are left out`);
      else yield* this.#walk(tree, '');
    }
  }

  async *#walk(tree: Tree, rel: string): AsyncGenerator<PageEntry> {
    const dir = path.join(this.o.library(), tree, ...(rel ? rel.split('/') : []));
    let handle;
    try {
      handle = await opendir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.o.log('warn', `pages: ${dir} does not list, so its pages are left out`, String(err));
      return;
    }
    try {
      for await (const d of handle) {
        if (d.name.startsWith('.')) continue;
        const at = rel ? `${rel}/${d.name}` : d.name;
        if (d.isSymbolicLink()) {
          this.o.log('debug', `pages: ${path.join(dir, d.name)} is a link, so it is not followed`);
        } else if (d.isDirectory()) {
          yield* this.#walk(tree, at);
        } else if (d.isFile() && d.name.endsWith('.html') && this.serves(`${tree}/${at}`)) {
          try {
            const s = await stat(path.join(dir, d.name));
            yield { id: `${tree}/${at}`, tree, path: at, title: titleOf(at), size: s.size, mtime: s.mtimeMs };
          } catch (err) {
            this.o.log('warn', `pages: ${path.join(dir, d.name)} does not stat, so it is left out`, String(err));
          }
        }
      }
    } catch (err) {
      this.o.log('warn', `pages: ${dir} stopped listing part way`, String(err));
    }
  }

  async #scan(): Promise<PageEntry[]> {
    const pages: PageEntry[] = [];
    for await (const page of this.entries()) pages.push(page);
    return pages.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async #index(): Promise<Titles<PageEntry>> {
    this.#titles ??= new Titles(await this.#scan());
    return this.#titles;
  }

  // The index a title is checked against; called only in the queue, so no change runs beside its walk.
  #checked(): Promise<Titles<PageEntry>> {
    if (this.#stale) {
      this.#stale = false;
      this.#titles = null;
    }
    return this.#index();
  }

  async list(): Promise<PageEntry[]> {
    const start = performance.now();
    const at = this.#changes;
    const pages = await this.#scan();
    const titles = new Titles(pages);
    // a walk that a change ran beside may miss it, so the index the change kept stays
    if (at % 2 === 0 && at === this.#changes) this.#titles = titles;
    else this.#stale = true;
    for (const group of titles.duplicates) this.o.log('warn', 'pages: these pages share one title, so a link reaches only the first', group.map((p) => p.id));
    this.o.log('info', 'pages.list', { pages: pages.length, ms: Math.round(performance.now() - start) });
    return pages;
  }

  /** The page a link target names, wiki first; undefined if none. */
  async resolve(target: string): Promise<PageEntry | undefined> {
    return (await this.#index()).resolve(target);
  }

  read(id: string): Promise<PageFile | null> {
    return this.op('read', async () => {
      const ref = parseId(id);
      // as a page that is not there, which every caller handles
      if (!this.serves(id)) return null;
      const html = await readFile(this.inside(ref), 'utf8').catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT' || err.code === 'EISDIR') return null;
        throw err;
      });
      // asked again, as a pull can put a link in its place while it is read
      return html === null || !this.serves(id) ? null : { id, tree: ref.tree, path: ref.path, title: titleOf(ref.path), html };
    });
  }

  /**
   * Tells `fn` of each write, create and rename that changed a page's bytes, once, from
   * inside the queue after the file holds the new text. A listener that throws is logged
   * and the save goes on. Returns the way to stop listening.
   */
  onChange(fn: (change: PageChange) => void): () => void {
    this.#listeners.add(fn);
    return () => { this.#listeners.delete(fn); };
  }

  /** Tells `fn` when a rename threw, since pages may have moved or changed by then that onChange said nothing of. `fn` must not throw. */
  onStopped(fn: () => void): () => void {
    this.#stopListeners.add(fn);
    return () => { this.#stopListeners.delete(fn); };
  }

  /**
   * Tells the listeners of a change made outside the store, such as an import's page
   * files, once the queue has run what came before it.
   */
  announce(change: PageChange): Promise<void> {
    return this.#serial(async () => { this.#emit(change); });
  }

  #emit(change: PageChange): void {
    this.o.log('info', 'pages.change', { page: change.page, from: change.from, kind: change.kind, who: change.who, listeners: this.#listeners.size });
    for (const fn of [...this.#listeners]) {
      try {
        fn(change);
      } catch (err) {
        this.o.log('error', 'pages.change.listener-failed', { page: change.page, kind: change.kind, why: String(err) });
      }
    }
  }

  write(id: string, before: string, after: string, who: Who = 'author'): Promise<Written> {
    return this.#serial(() => this.op('write', async () => {
      const ref = parseId(id);
      const refuse = (reason: 'missing' | 'stale'): Written => {
        this.o.log('warn', 'pages.write.refused', { id, reason });
        return { ok: false, reason };
      };
      if (!this.serves(id)) return refuse('missing');
      const file = this.inside(ref);
      const now = await readFile(file, 'utf8').catch(() => null);
      if (now === null) return refuse('missing');
      if (now !== before) return refuse('stale');
      // a page nobody changed is not rewritten: synced libraries would see it move
      if (after !== now) {
        try {
          await this.#writer.write(file, after, now);
        } catch (err) {
          // a device saved the page between the read above and this write
          if (err instanceof StaleWrite) return refuse('stale');
          throw err;
        }
        this.o.layer?.wrote(ref.tree);
      }
      this.o.log('info', 'pages.write', { id, bytes: Buffer.byteLength(after), changed: after !== now });
      if (after !== now) this.#emit({ page: id, kind: 'edit', who, before: now, after });
      return { ok: true };
    }));
  }

  create(tree: Tree, pagePath: string, html: string, who: Who = 'author'): Promise<PageEntry> {
    return this.#serial(() => this.op('create', async () => {
      const ref = parseId(`${tree}/${checkPath(pagePath)}`);
      const title = checkTitle(ref.path);
      this.inside(ref);
      const index = await this.#checked();
      const clash = index.taken(ref.tree, title);
      if (clash || existsSync(this.file(ref))) {
        throw new PageRefused('taken', `${JSON.stringify(title)} is already a page in ${ref.tree}${clash ? ` (${clash.id})` : ''}`);
      }
      try {
        await this.#writer.write(this.file(ref), html, null);
      } catch (err) {
        if (err instanceof StaleWrite) throw new PageRefused('taken', `${JSON.stringify(title)} was made in ${ref.tree} by another device just now`);
        throw err;
      }
      this.o.layer?.wrote(ref.tree);
      const s = await stat(this.file(ref));
      const made: PageEntry = { id: idOf(ref), tree: ref.tree, path: ref.path, title, size: s.size, mtime: s.mtimeMs };
      index.add(made);
      this.o.log('info', 'pages.create', { id: made.id, bytes: s.size });
      this.#emit({ page: made.id, kind: 'create', who, before: '', after: html });
      return made;
    }));
  }

  // Writes, creates and renames run one at a time: each reads the library the last one
  // left, so a write cannot land between a rename's read of a file and its rewrite.
  /** Whether a change is on its way to disk. */
  get busy(): boolean {
    return this.#waiting > 0;
  }

  /** Resolves once every change asked for so far has landed or failed. */
  async settled(): Promise<void> {
    await this.#tail;
  }

  #serial<T>(run: () => Promise<T>): Promise<T> {
    this.#waiting++;
    const next = this.#tail.then(async () => {
      this.#changes++;
      try {
        return await run();
      } finally {
        this.#changes++;
        this.#waiting--;
      }
    });
    this.#tail = next.catch(() => {});
    return next;
  }

  /**
   * Renames or moves a page inside its tree, and rewrites every link that resolves to it
   * ([[Old]], [[Old|alias]], [[Old#^id]], [[Old#Heading]], and the embed ![[Old]]) to the
   * new title, in pages of every tree and in the chapters of every NEO book. Which links
   * resolve to it is decided as titles.ts decides, so a wiki page shadowing a source of
   * the same title takes its links and the source's rename touches none. A new title held
   * in another tree is refused, since taking it would move that page's links.
   *
   * Under the writer's rename, the words of a link that leads to the page follow it too
   * where they are exactly the old title or its short name (rewording). Any other words stay,
   * and so do all of them under the librarian's rename.
   *
   * The chapters of `openBookId` are not written, since the window saves its own copy of
   * them; their edits come back in `deferred`. Everything else is one commit credited to
   * the author. The plan is written to .neo/pages/.rename.json first, so a rename that
   * stops part way is finished by calling it again, or by recover() when NEO starts. One
   * that can no longer be finished, since the page went or its new place was taken
   * meanwhile, is set aside and refused, so it never stands in the way of another.
   */
  rename(id: string, newPath: string, openBookId: string | null, who: Who = 'author'): Promise<Renamed> {
    return this.#serial(() => this.op('rename', async () => this.#forgetOnFailure(async () => {
      const start = performance.now();
      const from = parseId(id);
      const to = parseId(`${from.tree}/${checkPath(newPath)}`);
      this.inside(from);
      this.inside(to);
      const pending = await this.#journal();
      if (pending) {
        const finished = await this.#finishLeft(pending, openBookId, start, who);
        if (finished && pending.from === id && pending.to === idOf(to)) return finished;
      }
      // a repeat of a rename that finished, say a request sent again: the page is already there
      if (id !== idOf(to) && !existsSync(this.file(from)) && existsSync(this.file(to)) && this.#lastRenameOf(id) === idOf(to)) {
        this.o.log('info', 'pages.rename.done-already', { from: id, to: idOf(to) });
        return { id: idOf(to), from: id, rewrittenFiles: 0, rewrittenLinks: 0, skipped: 0, headingLeft: false, deferred: [] };
      }
      if (id === idOf(to)) {
        if (!existsSync(this.file(from))) throw new PageRefused('missing', `${id} is not a page`);
        return { id, from: id, rewrittenFiles: 0, rewrittenLinks: 0, skipped: 0, headingLeft: false, deferred: [] };
      }
      return this.#finish(await this.#plan(from, to, who), openBookId, start, who);
    })));
  }

  // A rename that fails part way leaves the trees in a state the index cannot follow.
  async #forgetOnFailure<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      for (const fn of this.#stopListeners) fn();
      if (!(err instanceof PageRefused)) this.#titles = null;
      throw err;
    }
  }

  /** Finishes a rename NEO stopped in the middle of; null when none is waiting, or it can no longer be finished. */
  recover(openBookId: string | null): Promise<Renamed | null> {
    return this.#serial(async () => {
      const pending = await this.#journal();
      if (!pending) return null;
      this.o.log('warn', 'pages.rename: finishing a rename that was left part way', { from: pending.from, to: pending.to });
      return this.#forgetOnFailure(() => this.#finishLeft(pending, openBookId, performance.now()));
    });
  }

  async #journal(): Promise<HoardRenameV1 | null> {
    const file = path.join(this.o.library(), JOURNAL);
    const text = await readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') this.o.log('error', `pages: ${file} does not read, so no rename is finished`, String(err));
      return null;
    });
    if (text === null) return null;
    try {
      const data: unknown = JSON.parse(text);
      if (validateHoardRenameV1(data)) {
        const unsafe = this.#unsafeIn(data);
        // a note written before the list, or by NEO on the whole library, can name a file outside it
        if (!unsafe) return { ...data, files: data.files.filter((rel) => this.serves(rel)) };
        this.o.log('warn', `pages: ${file} is not a safe rename note, so it is ignored`, { path: unsafe });
        return null;
      }
      this.o.log('error', `pages: ${file} is not a rename note, so no rename is finished`, validateHoardRenameV1.errors);
    } catch (err) {
      this.o.log('error', `pages: ${file} does not parse, so no rename is finished`, String(err));
    }
    return null;
  }

  // The note is a file anyone can write, so each path in it must be one a rename could have
  // planned: from and to pages of one tree, and each file a page or a chapter. Gives the
  // first path that is not, or null.
  #unsafeIn(plan: HoardRenameV1): string | null {
    const page = (id: string): PageRef | null => {
      try {
        const ref = parseId(id);
        this.inside(ref);
        return ref;
      } catch {
        return null;
      }
    };
    const [from, to] = [page(plan.from), page(plan.to)];
    if (!from) return plan.from;
    if (!to || to.tree !== from.tree) return plan.to;
    const chapter = (rel: string) => CHAPTER.test(rel) && !rel.split('/').includes('..');
    const elsewhere = (rel: string) => rel.endsWith('.html') && isElsewhere(rel)
      && !(rel.includes('/') && folderLinkProblem(this.o.library(), rel.slice(0, rel.indexOf('/')), path.join(this.o.library(), ...rel.split('/'))));
    return plan.files.find((rel) => !chapter(rel) && !page(rel) && !elsewhere(rel)) ?? null;
  }

  // Checks the request and finds the files that hold a link to rewrite. Writes nothing.
  async #plan(from: PageRef, to: PageRef, who: Who): Promise<HoardRenameV1> {
    const [id, newId] = [idOf(from), idOf(to)];
    let index = await this.#checked();
    // a page that arrived through sync since the last list
    if (!index.has(id) && existsSync(this.file(from))) {
      this.#titles = null;
      index = await this.#index();
    }
    if (!index.has(id)) throw new PageRefused('missing', `${id} is not a page`);
    // a page deleted, say by sync, since the titles were walked
    if (!existsSync(this.file(from))) {
      this.#titles = null;
      throw new PageRefused('missing', `${id} is no longer on disk`);
    }
    const oldTitle = titleOf(from.path);
    const newTitle = checkTitle(to.path);
    const clash = index.taken(to.tree, newTitle, id);
    if (clash) throw new PageRefused('taken', `${JSON.stringify(newTitle)} is already a page in ${to.tree} (${clash.id})`);
    // a file that arrived by sync since the titles were walked; a case-only rename on a
    // case-folding disk finds its own file there, which is no clash
    if (existsSync(this.file(to)) && !sameFile(this.file(from), this.file(to))) {
      throw new PageRefused('taken', `${newId} is already a file on disk`);
    }
    // what a deleted page left under its id would stop the move half way, every time it is retried
    for (const [folder, mine, theirs] of [['.neo/pages', sidecarOf(id), sidecarOf(newId)], ['.neo/marks', marksOf(id), marksOf(newId)]] as const) {
      const [here, there] = [path.join(this.o.library(), ...mine.split('/')), path.join(this.o.library(), ...theirs.split('/'))];
      // #moveFile refuses these too, right before it moves; this is the early refusal, before a note is written
      for (const file of [here, there]) this.#contained(folder, file);
      if (existsSync(there) && !(existsSync(here) && sameFile(here, there))) throw new PageRefused('taken', `${theirs} is left over from an earlier page of that name`);
    }
    const plan: HoardRenameV1 = { version: 1, from: id, to: newId, files: [], at: new Date().toISOString() };
    // A wiki page takes the links of a source of its title, so a new title another tree
    // holds would re-point that page's links without anyone asking.
    if (key(newTitle) !== key(oldTitle)) {
      const held = index.elsewhere(to.tree, newTitle);
      if (held) throw new PageRefused('other-tree', `${JSON.stringify(newTitle)} is already a page in another tree (${held.id}), and taking it would move that page's links`);
    }
    // Links reach the page only if it is the one their title resolves to.
    const holder = index.resolve(oldTitle)?.id;
    if (newTitle !== oldTitle && holder !== id) this.o.log('info', 'pages.rename: another page holds this title, so no link is rewritten', { id, holder });
    const retarget = newTitle !== oldTitle && holder === id ? retargeting(oldTitle, newTitle) : null;
    plan.titles = retarget !== null;
    plan.words = who === 'author';
    const files = await this.#filesToRewrite({ id, newId, retarget, reword: this.#rewordFor(plan) });
    plan.files = files.map((rel) => (rel === id ? newId : rel)).sort();
    return plan;
  }

  // The files whose links a rename changes, from one walk of the library: those whose
  // [[links]] `retarget` changes (none when it is null), and the ordinary HTML notes that
  // link to the page by its address, which a rename and a move both change.
  async #filesToRewrite(links: Parameters<typeof relink>[2]): Promise<string[]> {
    const files: string[] = [];
    for await (const rel of this.#linkFiles()) {
      if (!this.serves(rel)) continue;
      const html = await readFile(path.join(this.o.library(), rel), 'utf8').catch(() => null);
      if (html === null) continue;
      const out = relink(rel, html, links);
      if (out.rewritten) files.push(rel);
      if (out.skipped) this.o.log('warn', `pages.rename: ${out.skipped} link(s) in ${rel} are split by markup, so they are left`, { id: links.id });
    }
    return files;
  }

  /** The marks that wait on a page or a chapter. */
  #waitingOn(rel: string): Mark[] {
    const chapter = CHAPTER.exec(rel);
    if (!chapter && !(TREES as readonly string[]).includes(rel.split('/')[0]!)) return [];
    const file = chapter ? `.neo/${chapter[1]}/chapters/${chapter[2]}.json` : marksOf(rel);
    const text = readNow(path.join(this.o.library(), ...file.split('/')));
    if (text === null) return [];
    try {
      const { marks } = JSON.parse(text) as HoardMarksV1;
      return marks.filter(({ state }) => state === 'open' || state === 'flagged');
    } catch (err) {
      this.o.log('warn', `pages: ${file} does not read, so a comment on words that are renamed or a link that is pointed may lose its place`, String(err));
      return [];
    }
  }

  /** The words that the open comments on a page or a chapter quote. A guess at a name that no one answered holds none: the librarian leaves one on most of them. */
  #quotesOn(rel: string): string[] {
    return this.#waitingOn(rel).filter((mark) => mark.anchor.exact && !(isGuess(mark) && mark.thread.length === 1)).map(({ anchor }) => anchor.exact);
  }

  /** Where the marks that wait on a page or a chapter are. */
  #anchorsOn(rel: string): Anchor[] {
    return this.#waitingOn(rel).map(({ anchor }) => anchor);
  }

  /** How a plan's rename rewords the links of a file, which goes by any of the names `at`; null where it keeps their words. */
  #rewordFor({ from, to, words }: HoardRenameV1, ...at: string[]): Reword | null {
    return words ? sparing(rewording(titleOf(from), titleOf(to)), at.flatMap((rel) => this.#quotesOn(rel))) : null;
  }

  // Ordinary HTML notes the library keeps outside the trees (an index at its root, a folder
  // of daily notes), which can link to a page by its address.
  async *#notesElsewhere(rel: string): AsyncGenerator<string> {
    const dir = path.join(this.o.library(), ...rel.split('/'));
    const found = await readdir(dir, { withFileTypes: true }).catch((err: unknown) => {
      this.o.log('warn', `pages: ${dir} does not list, so its links are not looked at`, String(err));
      return [];
    });
    for (const d of found) {
      const at = rel ? `${rel}/${d.name}` : d.name;
      if (d.isFile() ? !d.name.endsWith('.html') : !d.isDirectory()) continue;
      if (!isElsewhere(at)) continue;
      if (d.isDirectory()) yield* this.#notesElsewhere(at);
      else yield at;
    }
  }

  /** Every page file, chapter file and note outside the trees that can hold a link, as paths relative to the library. */
  async *#linkFiles(): AsyncGenerator<string> {
    for await (const page of this.entries()) yield page.id;
    yield* this.#notesElsewhere('');
    const library = this.o.library();
    const books = await readdir(library, { withFileTypes: true }).catch(() => []);
    for (const book of books.filter((d) => d.isDirectory() && d.name.startsWith('book-')).map((d) => d.name).sort()) {
      let chapters;
      try {
        chapters = await opendir(path.join(library, book, 'chapters'));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.o.log('warn', `pages: ${book}/chapters does not list, so its links are not looked at`, String(err));
        continue;
      }
      for await (const d of chapters) if (d.isFile() && d.name.endsWith('.html')) yield `${book}/chapters/${d.name}`;
    }
  }

  // Refuses a file whose path goes through a link that leaves `folder` (a path in the library).
  #contained(folder: string, file: string): void {
    const problem = folderLinkProblem(this.o.library(), folder, file);
    if (problem) throw new PageRefused('unsafe', `${path.relative(this.o.library(), file)} is not a path under ${folder}: ${folderLinkText(problem, folder)}`);
  }

  #rel(file: string): string {
    return path.relative(this.o.library(), file).split(path.sep).join('/');
  }

  #takenAt(from: string, to: string): PageRefused {
    return new PageRefused('taken', `${this.#rel(to)} is already there, so ${this.#rel(from)} is not moved onto it`);
  }

  // The move follows links, so each end is checked against the folder the file belongs to right
  // before it, whether the rename is new or a note left by a stopped one is finished: a link
  // changed since the plan was made must not carry the file out of the library. A refusal leaves
  // the note in place and escalates, so the rename is finished once the link is put right.
  async #moveFile(from: string, to: string, folder: string): Promise<boolean> {
    try {
      this.#contained(folder, from);
      this.#contained(folder, to);
    } catch (err) {
      if (err instanceof PageRefused) this.o.log('error', 'pages.rename: a move goes through a link that leaves its folder, so nothing is moved and the note is kept', { from, to, folder, reason: err.message });
      throw err;
    }
    const [src, dst] = [existsSync(from), existsSync(to)];
    if (!src && dst) return false; // an earlier run moved it
    if (!src) throw new PageRefused('missing', `${this.#rel(from)} was deleted or moved elsewhere before it could be moved to ${this.#rel(to)}`);
    if (dst && !sameFile(from, to)) throw this.#takenAt(from, to);
    await this.#writer.move(from, to);
    return true;
  }

  // Moves the page itself. An ordinary HTML note's own addresses are relative to its folder,
  // so one that changes folder is written whole at its new place before the old file goes: a
  // run stopped between the two leaves both, and the next finds the new one as it should be.
  // Each step names the bytes it was worked out on, so words another device saves in the note
  // meanwhile are read and taken along, never removed or written over.
  async #movePage(plan: HoardRenameV1): Promise<void> {
    const { tree } = parseId(plan.from);
    const [from, to] = [this.file(parseId(plan.from)), this.file(parseId(plan.to))];
    const changesFolder = path.posix.dirname(plan.from) !== path.posix.dirname(plan.to);
    let made: string | null = null;
    const step = async (): Promise<void> => {
      const html = readNow(from);
      if (html !== null && isHtmlNote(html) && changesFolder && !(existsSync(to) && sameFile(from, to))) {
        this.#contained(tree, from);
        this.#contained(tree, to);
        const next = movedNote(html, plan.from, plan.to, this.#rewordFor(plan, plan.from, plan.to));
        const there = readNow(to);
        if (there !== null && there !== next && there !== made) throw this.#takenAt(from, to);
        if (there !== next) await this.#writer.write(to, next, there);
        made = next;
        await this.#writer.remove(from, html);
        return;
      }
      await this.#moveFile(from, to, tree);
      const now = readNow(to);
      if (now === null || changesFolder || !isHtmlNote(now)) return;
      const next = movedNote(now, plan.from, plan.to, this.#rewordFor(plan, plan.from, plan.to));
      if (next !== now) await this.#writer.write(to, next, now);
    };
    await this.#untilFresh(plan, step);
  }

  /**
   * Leads every link that waits for the name `name` in the notes `uses` to the page `id`, by its
   * title or its address: `uses` has the addresses each note waits at. What a link shows stays,
   * and so do the marks on it: a note is left where one would go to other words.
   * A note that is written over at that moment, or does not write, is left and logged, and the
   * rest are done, as one commit of the author's. `undo` is what unpoint takes, the caller's own
   * where it gives one, or null when nothing changed. `recorded` says whether the history has it.
   */
  point(name: string, id: string, uses: ReadonlyMap<string, readonly string[]>, undo: string = randomUUID()): Promise<{ notes: number; undo: string | null; recorded: boolean }> {
    return this.#serial(() => this.op('point', async () => {
      const index = await this.#checked();
      if (isUnread(id) || index.resolve(titleOf(id))?.id !== id) throw new PageRefused('missing', `there is no note at ${id} that a link by its title reaches`);
      // a note of the name that came since is where its links lead now
      const { done, recorded } = index.resolve(name) ? { done: [], recorded: true } : await this.#rewrite([...uses.keys()], (rel, html) => {
        const out = point(rel, html, { name, to: id, paths: uses.get(rel)! }, this.#anchorsOn(rel));
        if (out.skipped) this.o.log('warn', `pages.point: ${out.skipped} link(s) in ${rel} are left: ${out.strays ? 'a mark would go to other words' : 'markup stands in the way'}`, { name });
        return out.html;
      });
      this.o.log('info', 'pages.point', { name, id, uses: uses.size, notes: done.length });
      if (!done.length) return { notes: 0, undo: null, recorded };
      this.#pointed.set(undo, done);
      for (const old of [...this.#pointed.keys()].slice(0, -POINTED_KEPT)) this.#pointed.delete(old);
      return { notes: done.length, undo, recorded };
    }));
  }

  /** Gives the links that a point() changed back to where they led. A note that was typed in since keeps what was typed; one whose links were changed since is left, and can be tried again. `known` is false for a change that was never made, or was made before NEO was closed. */
  unpoint(undo: string): Promise<{ notes: number; left: number; known: boolean; recorded: boolean }> {
    return this.#serial(() => this.op('unpoint', async () => {
      const pointed = this.#pointed.get(undo);
      if (!pointed) return { notes: 0, left: 0, known: false, recorded: true };
      const were = new Map(pointed.map((was) => [was.page, was]));
      const { done, recorded } = await this.#rewrite([...were.keys()], (rel, html) => {
        const { before, after } = were.get(rel)!;
        const back = merge(after, before, html);
        if (back === html) were.delete(rel);
        // a mark made since would go to other words with the link as it was
        return back === null || this.#anchorsOn(rel).some(strays(html, back)) ? html : back;
      });
      for (const { page } of done) were.delete(page);
      this.#pointed.set(undo, [...were.values()]);
      this.o.log('info', 'pages.unpoint', { notes: done.length, left: were.size });
      return { notes: done.length, left: were.size, known: true, recorded };
    }));
  }

  /** Writes each page as `now` has it, those that differ, in one commit of the author's, and tells of them. Throws only when none was written: `recorded` is false where the commit failed after. */
  async #rewrite(ids: readonly string[], now: (rel: string, html: string) => string): Promise<{ done: Pointed[]; recorded: boolean }> {
    let failed: unknown;
    const done: Pointed[] = [];
    const run = async () => {
      for (const page of ids) {
        try {
          const file = this.inside(parseId(page));
          const before = await readFile(file, 'utf8');
          const after = now(page, before);
          if (after === before) continue;
          await this.#writer.write(file, after, before);
          done.push({ page, before, after });
        } catch (err) {
          const gone = (err as NodeJS.ErrnoException).code === 'ENOENT';
          if (!(err instanceof StaleWrite)) failed = gone ? new PageRefused('missing', `\u201c${titleOf(page)}\u201d was renamed, moved or deleted since`) : err;
          this.o.log('warn', 'pages.point.left', { page, why: String(err) });
        }
      }
    };
    let recorded = true;
    try {
      await (this.o.layer ? this.o.layer.around(ids, run, 'author', () => done.length > 0, undefined, 'page-links') : run());
    } catch (err) {
      if (!done.length) throw err;
      recorded = false;
      this.o.log('error', 'pages.point: the notes are changed, and the history did not take it', { notes: done.length, why: String(err) });
    }
    if (!done.length && failed) throw failed;
    for (const change of done) this.#emit({ ...change, kind: 'edit', who: 'author' });
    return { done, recorded };
  }

  // Runs a step of a rename again, from what is on disk now, while other writes get in before it.
  async #untilFresh(plan: HoardRenameV1, step: () => Promise<unknown>): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await step();
        return;
      } catch (err) {
        if (!(err instanceof StaleWrite) || attempt >= 5) throw err;
        this.o.log('info', 'pages.rename.stale: a file changed while it moved, so it is read again', { from: plan.from, to: plan.to, file: err.message, attempt });
      }
    }
  }

  // Moves what belongs to a renamed page, its sidecar or its marks. One already at the new id
  // was made there after the page moved, so it stays, and so does the old: the rename goes on,
  // because its links matter more than a file nothing would merge.
  async #moveCompanion(plan: HoardRenameV1, fromRel: string, toRel: string, folder: string): Promise<void> {
    const [from, to] = [fromRel, toRel].map((rel) => path.join(this.o.library(), ...rel.split('/'))) as [string, string];
    await this.#untilFresh(plan, async () => {
      if (!existsSync(from)) return;
      if (existsSync(to) && !sameFile(from, to)) {
        this.o.log('warn', 'pages.rename.left-behind', { file: fromRel, reason: `${toRel} is already there` });
        return;
      }
      await this.#moveFile(from, to, folder);
    });
  }

  // Whether a renamed note's heading still reads as its old title.
  #headingLeft(plan: HoardRenameV1): boolean {
    const [was, is] = [titleOf(plan.from), titleOf(plan.to)];
    const html = was === is ? null : readNow(this.file(parseId(plan.to)));
    return html !== null && isHtmlNote(html) && noteBlocks(html).find((b) => b.kind === 'h1')?.text.trim() === was;
  }

  /** Finishes a rename an earlier run left; null when it can no longer be finished and is set aside. */
  async #finishLeft(plan: HoardRenameV1, openBookId: string | null, start: number, who: Who = 'author'): Promise<Renamed | null> {
    try {
      return await this.#finish(plan, openBookId, start, who);
    } catch (err) {
      if (cannotFinish(err)) return null;
      throw err;
    }
  }

  // Keeps the note of a rename that can no longer be finished under another name, so that no
  // later run takes it up again. A stop between the two steps sets it aside again.
  async #setAside(plan: HoardRenameV1, why: PageRefused): Promise<void> {
    const abs = (rel: string) => path.join(this.o.library(), ...rel.split('/'));
    await this.#writer.write(abs(SET_ASIDE), `${JSON.stringify(plan, null, 2)}\n`);
    await this.#writer.remove(abs(JOURNAL));
    this.o.log('warn', 'pages.rename.set-aside', { from: plan.from, to: plan.to, code: why.code, reason: why.message, note: SET_ASIDE });
    this.o.layer?.wrote(parseId(plan.from).tree);
  }

  // Carries out a plan, however much of it an earlier run did, and commits it as the author's.
  async #finish(plan: HoardRenameV1, openBookId: string | null, start: number, who: Who = 'author'): Promise<Renamed> {
    const library = this.o.library();
    const own = booksWithOwnRepo(library);
    const there = (rel: string) => existsSync(path.join(library, ...rel.split('/')));
    // The paths the commit names. git refuses a path it has never heard of that is not on
    // disk, so a source already moved by an earlier run, or a sidecar that never was, is left out.
    const named = new Set<string>([plan.to]);
    if (plan.from !== plan.to) {
      if (there(plan.from)) named.add(plan.from);
      if (there(sidecarOf(plan.from))) named.add(sidecarOf(plan.from));
      if (there(sidecarOf(plan.from)) || there(sidecarOf(plan.to))) named.add(sidecarOf(plan.to));
      if (there(marksOf(plan.from))) named.add(marksOf(plan.from));
      if (there(marksOf(plan.from)) || there(marksOf(plan.to))) named.add(marksOf(plan.to));
    }
    for (const rel of plan.files) if (rel === plan.to || there(rel)) named.add(rel);
    // a note left by a stopped run is committed with the writer's pending work first; its removal belongs to this commit
    if (there(JOURNAL)) named.add(JOURNAL);
    if (plan.from !== plan.to) named.add(RECORD);
    const inOwnRepo = (rel: string) => own.some((b) => rel.startsWith(`${b}/`));
    // a move refused part way leaves the page where the index does not have it
    const run = () => this.#execute(plan, openBookId).catch((err: unknown) => { this.#titles = null; throw err; });
    const abs = (rel: string) => path.join(library, ...rel.split('/'));
    const was = readNow(abs(plan.from));
    const moved = [(id: string) => id, sidecarOf, marksOf].map((of) => ({ from: of(plan.from), to: of(plan.to) }));
    let result: Renamed;
    try {
      result = this.o.layer ? (await this.o.layer.around([...named].filter((rel) => !inOwnRepo(rel)), run, 'author', undefined, moved)).result : await run();
    } catch (err) {
      if (cannotFinish(err)) await this.#setAside(plan, err);
      throw err;
    }
    this.#track(plan.from, plan.to);
    // a repeat of a rename an earlier run moved has no old text left to give
    if (plan.from !== plan.to) {
      const now = readNow(abs(plan.to)) ?? '';
      this.#emit({ page: plan.to, from: plan.from, kind: 'rename', who, before: was ?? now, after: now });
    }
    const ms = Math.round(performance.now() - start);
    this.o.log('info', 'pages.rename', {
      from: plan.from, to: plan.to, files: result.rewrittenFiles, links: result.rewrittenLinks, deferred: result.deferred.length, skipped: result.skipped, ms,
    });
    return result;
  }

  /** The renames recorded as finished, oldest first; empty when the record is missing or unreadable. */
  #finished(text = readNow(path.join(this.o.library(), RECORD))): { from: string; to: string }[] {
    const file = path.join(this.o.library(), RECORD);
    if (text === null) return [];
    try {
      const data: unknown = JSON.parse(text);
      if (Array.isArray(data) && data.every((r) => typeof r?.from === 'string' && typeof r?.to === 'string')) return data as { from: string; to: string }[];
    } catch {
      // logged below
    }
    this.o.log('warn', `pages: ${file} is not a record of renames, so it is started again`);
    return [];
  }

  /** Where the last finished rename of `id` took it, if one is recorded. */
  #lastRenameOf(id: string): string | undefined {
    return this.#finished().findLast((r) => r.from === id)?.to;
  }

  /**
   * The names a page had before its renames, the latest first, as far back as the record goes. A
   * name that another page has now is that page's.
   */
  namesBefore(id: string): string[] {
    const names: string[] = [];
    for (const r of this.#finished().toReversed()) if (r.to === (names.at(-1) ?? id)) names.push(r.from);
    const file = (name: string) => path.join(this.o.library(), ...name.split('/'));
    // where a folder takes capitals for small letters, the old name still finds the page itself
    const taken = (name: string) => existsSync(file(name)) && !(existsSync(file(id)) && sameFile(file(name), file(id)));
    return names.filter((name) => name !== id && !taken(name));
  }

  // Moves a renamed page in the index, if one is built.
  #track(from: string, to: string): void {
    if (!this.#titles) return;
    const ref = parseId(to);
    this.#titles.remove(from);
    try {
      const s = statSync(this.file(ref));
      this.#titles.add({ id: to, tree: ref.tree, path: ref.path, title: titleOf(ref.path), size: s.size, mtime: s.mtimeMs });
    } catch (err) {
      this.o.log('warn', `pages: ${to} does not stat after its rename, so the titles are walked again`, String(err));
      this.#titles = null;
    }
  }

  async #execute(plan: HoardRenameV1, openBookId: string | null): Promise<Renamed> {
    const library = this.o.library();
    const abs = (rel: string) => path.join(library, ...rel.split('/'));
    const step = this.o.onStep;
    const result: Renamed = { id: plan.to, from: plan.from, rewrittenFiles: 0, rewrittenLinks: 0, skipped: 0, headingLeft: false, deferred: [] };
    step?.('journal', JOURNAL);
    await this.#writer.write(abs(JOURNAL), `${JSON.stringify(plan, null, 2)}\n`, bytesNow(abs(JOURNAL)));
    step?.('move', plan.from);
    if (plan.from !== plan.to) await this.#movePage(plan);
    // a page made here, not imported, has no sidecar; one already moved by an earlier run is not there to move
    if (plan.from !== plan.to && existsSync(abs(sidecarOf(plan.from)))) {
      step?.('sidecar', abs(sidecarOf(plan.from)));
      await this.#moveCompanion(plan, sidecarOf(plan.from), sidecarOf(plan.to), '.neo/pages');
    }
    // the page's marks follow it; the same rule as its sidecar, so a run that stopped after either is finished by the next
    if (plan.from !== plan.to && existsSync(abs(marksOf(plan.from)))) {
      step?.('marks', abs(marksOf(plan.from)));
      await this.#moveCompanion(plan, marksOf(plan.from), marksOf(plan.to), '.neo/marks');
    }
    result.headingLeft = this.#headingLeft(plan);
    const byTitle = retargeting(titleOf(parseId(plan.from).path), titleOf(parseId(plan.to).path));
    const links = { id: plan.from, newId: plan.to, retarget: plan.titles === false ? null : byTitle };
    for (const rel of plan.files) {
      const html = await readFile(abs(rel), 'utf8').catch(() => null);
      if (html === null) {
        this.o.log('warn', `pages.rename: ${rel} is gone, so its links are not rewritten`);
        continue;
      }
      const chapter = CHAPTER.exec(rel);
      const reword = this.#rewordFor(plan, rel);
      if (chapter && chapter[1] === openBookId) {
        const edits = editsFor(html, byTitle, reword);
        if (edits.length) result.deferred.push({ bookId: chapter[1], chId: chapter[2]!, edits });
        continue;
      }
      const out = relink(rel, html, { ...links, reword });
      result.skipped += out.skipped;
      if (out.html === html) continue;
      step?.('rewrite', rel);
      // another device, or an editor outside NEO, may have written the file since it was read
      if (readNow(abs(rel)) !== html) {
        this.o.log('warn', 'pages.rename.changed', { file: rel, reason: 'the file changed after the rename read it, so its links are left' });
        continue;
      }
      try {
        await this.#writer.write(abs(rel), out.html, html);
      } catch (err) {
        if (!(err instanceof StaleWrite)) throw err;
        this.o.log('warn', 'pages.rename.changed', { file: rel, reason: 'the file changed after the rename read it, so its links are left' });
        continue;
      }
      result.rewrittenFiles++;
      result.rewrittenLinks += out.rewritten;
    }
    if (plan.from !== plan.to) {
      await this.#untilFresh(plan, async () => {
        const was = bytesNow(abs(RECORD));
        const record = [...this.#finished(was?.toString('utf8') ?? null).filter((r) => r.from !== plan.from), { from: plan.from, to: plan.to }].slice(-RECORD_LENGTH);
        await this.#writer.write(abs(RECORD), `${JSON.stringify(record, null, 2)}\n`, was);
      });
    }
    await this.#writer.remove(abs(JOURNAL));
    for (const tree of new Set([parseId(plan.from).tree, parseId(plan.to).tree])) this.o.layer?.wrote(tree);
    return result;
  }
}
