// Import into one of the library's two trees of page files, sources/ or wiki/ (pages/):
// each picked Markdown page becomes one HTML page file, named for its title. A source
// page lands in the folder its file had in its vault (`Daily/Ebb.md` is
// sources/Daily/Ebb.html), a wiki page at the top of wiki/, unless the import list
// names a folder. The picks are sorted as picks.ts sorts them, against the pages this
// tree already holds; titles are one to a tree.
//
// Each page's provenance is its sidecar, .neo/pages/<tree>/<path>.json (hoard-page-v1),
// which a rename moves with it (pages/store.ts). The sidecar records the hash the page
// file had when the import wrote it, so a page nobody has changed since is updated in
// place from a newer source, wherever it has been moved to; a changed one gets the new
// source as a page beside it. A provisional sidecar is written before its page, and the
// final one once the page, its attachments and the logs are all written, so an import
// that stops part way leaves a sidecar that no source matches, or one with no page,
// which the next import writes over: importing the same files again finishes the page,
// never takes it as done.
//
// With history kept, an import is two commits: the author's first, with each page that
// is theirs and the author's blocks of the librarian's pages, then the librarian's, with
// the rest.
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { HoardChangeV1 } from '../../generated/hoard-change-v1.js';
import type { Mark } from '../../generated/hoard-marks-v1.js';
import type { HoardPageV1 } from '../../generated/hoard-page-v1.js';
import { validateHoardChangeV1, validateHoardPageV1 } from '../../generated/validators.cjs';
import { key } from '../../librarian/links.ts';
import { appendRecord, parseManifest, serialiseRecord } from '../../librarian/manifest.ts';
import { diskWriter, StaleWrite, type LibraryWriter } from '../writer.ts';
import { anchorAt, anchorPoint } from '../marks/anchor.ts';
import { newMark } from '../marks/model.ts';
import { checkPath, idOf, parseId, titleOf, TREES, type Tree } from '../pages/identity.ts';
import type { PageChange } from '../pages/store.ts';
import { ownerFromFrontmatter } from '../review/owner.ts';
import { copyAttachment } from './attachments.ts';
import { pageHtml, type ConvertedPage } from './convert.ts';
import { HoardIndex, hoardRoot, vaultRoot } from './hoard-manifest.ts';
import { pickKey, sha256, sortPicks, type KnownPage, type Pick, type Picked, type SortedOf, type VerdictOf } from './picks.ts';

type Level = 'error' | 'warn' | 'info' | 'debug';

/** The marks of page files, by page id; the marks store's page half (stage 3) serves it. */
export interface PageMarks {
  list(page: string): Promise<Mark[]>;
  addAll(page: string, marks: Mark[]): Promise<void>;
}

export interface PageImportOptions {
  library: () => string;
  tree: Tree;
  /** Where a page's marks go; without it, a page's marks are counted and left out. */
  marks?: PageMarks;
  now?: () => Date;
  newId?: (prefix: string) => string;
  /** The library's last commit, or null; marks made by an import carry it. */
  head?: () => Promise<string | null>;
  /** Told after the writes, so the library's history takes them. */
  wrote?: (name: string) => void;
  /**
   * Told of each page the import wrote, once, with the page as it was and as the import
   * leaves it. `who` is the librarian only for a wiki page its sidecar makes the librarian's.
   */
  imported?: (change: PageChange) => void | Promise<void>;
  /** Commits the library as it stands, as the author's or the librarian's; resolves once it has landed. */
  commit?: (part: 'author' | 'librarian') => Promise<void>;
  log: (level: Level, message: string, data?: unknown) => void;
  /** Whether a page or an image may be read; absent, any may. */
  mayRead?: (file: string) => boolean;
  /**
   * Given by the server: whether it serves a page. What a sidecar says of one it does not
   * serve is left out, and hoard's manifest is never looked for: it would be read above any
   * path a sidecar names, on a machine the page may not come from.
   */
  serves?: (id: string) => boolean;
  /** How every library file the import writes is written; the disk unless the server's tree is given. */
  writer?: LibraryWriter;
}

/** The page an update or a page beside follows, by its id. */
export type PageVerdict = VerdictOf<{ pageId: string }>;
export type PageSorted = SortedOf<{ pageId: string }>;

export interface PageApplied {
  tree: Tree;
  imported: { page: string; name: string }[];
  updated: { page: string; name: string }[];
  marks: number;
  /** Marks the pages brought that had nowhere to go (no page marks store yet). */
  marksLeft: number;
  keptAsText: number;
  attachments: number;
  missing: string[];
}

// A title becomes the target of a [[link]], which the grammar ends at ] | # or ^ (pages/store.ts).
/** The source hash of a provisional sidecar: no file's SHA-256 is this. */
const UNFINISHED = '0'.repeat(64);
const UNLINKABLE = /[[\]|#^\p{Cc}]/u;

// The folders a source page keeps: its file's, from its vault's root; none for a file
// outside a vault or in a folder no page path can hold.
function originFolder(file: string): string | null {
  const root = vaultRoot(file);
  if (!root) return null;
  const rel = path.relative(root, path.dirname(path.resolve(file)));
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep);
  return parts.some((p) => p === '' || p.startsWith('.') || /[\\\0]/.test(p)) ? null : parts.join('/');
}

export class PageImport {
  readonly #o: PageImportOptions;
  #running = false;

  constructor(options: PageImportOptions) {
    this.#o = options;
  }

  get tree(): Tree {
    return this.#o.tree;
  }

  get #writer(): LibraryWriter {
    return this.#o.writer ?? diskWriter;
  }

  get #library(): string {
    return this.#o.library();
  }

  #abs(rel: string): string {
    return path.join(this.#library, ...rel.split('/'));
  }

  #sidecarOf(id: string): string {
    return `.neo/pages/${id}.json`;
  }

  // Every .json under a folder of .neo/pages, as paths below it.
  #walk(dir: string, rel = ''): string[] {
    let entries;
    try {
      entries = readdirSync(path.join(dir, ...(rel ? rel.split('/') : [])), { withFileTypes: true });
    } catch {
      return [];
    }
    return entries.flatMap((e) => {
      if (e.name.startsWith('.')) return [];
      const at = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) return this.#walk(dir, at);
      return e.isFile() ? [at] : [];
    });
  }

  #hoardOf(file: string): string | null {
    return this.#o.serves ? null : hoardRoot(file);
  }

  // The pages of a tree with a sidecar, but for one a crash left before its page.
  #recorded(tree: Tree): string[] {
    return this.#walk(this.#abs(`.neo/pages/${tree}`))
      .filter((rel) => rel.endsWith('.html.json'))
      .map((rel) => `${tree}/${rel.slice(0, -'.json'.length)}`)
      .filter((id) => existsSync(this.#abs(id)) && this.#o.serves?.(id) !== false);
  }

  // What the tree holds: the newest page for each source, every title and source name
  // (by link key), and each page's sidecar; and hoard's roots, from the sources of the
  // pages of both trees.
  #known(): { bySource: Map<string, KnownPage<string> & { imported: string }>; names: Set<string>; hoards: Set<string>; sidecars: Map<string, HoardPageV1> } {
    const bySource = new Map<string, KnownPage<string> & { imported: string }>();
    const names = new Set<string>();
    const hoards = new Set<string>();
    const sidecars = new Map<string, HoardPageV1>();
    for (const rel of this.#walk(this.#abs(this.#o.tree))) if (rel.endsWith('.html')) names.add(key(titleOf(rel)));
    const rootOf = new Map<string, string | null>();
    for (const tree of TREES) {
      for (const id of this.#recorded(tree)) {
        const file = this.#abs(this.#sidecarOf(id));
        try {
          const page = JSON.parse(readFileSync(file, 'utf8')) as unknown;
          if (!validateHoardPageV1(page)) {
            this.#o.log('warn', `pages.import: the page sidecar ${file} is not one`, validateHoardPageV1.errors);
            continue;
          }
          const dir = path.dirname(page.source.path);
          if (!rootOf.has(dir)) rootOf.set(dir, this.#hoardOf(page.source.path));
          const root = rootOf.get(dir);
          if (root) hoards.add(root);
          if (tree !== this.#o.tree) continue;
          sidecars.set(id, page);
          const k = pickKey({ path: page.source.path, sections: page.source.sections ?? [] });
          const was = bySource.get(k);
          if (!was || was.imported <= page.imported) bySource.set(k, { at: id, title: titleOf(id), sha256: page.source.sha256, imported: page.imported });
          names.add(key(page.source.name));
        } catch (err) {
          this.#o.log('warn', `pages.import: the page sidecar ${file} does not read`, String(err));
        }
      }
    }
    return { bySource, names, hoards, sidecars };
  }

  // Why a name cannot be a page's title in this tree, or null when it can.
  #refuseName(name: string): string | null {
    if (name.trim() === '' || name !== name.trim() || UNLINKABLE.test(name) || name.startsWith('.') || /[\\/]/.test(name)) {
      return `"${name}" cannot be a page title: it is empty, starts with a dot, has spaces at an end, or holds a slash or one of [ ] | # ^. Name it with -> in an import list`;
    }
    return null;
  }

  // The page id a new page takes: the folder the list named, else (for a source) its
  // vault folder, else the tree's top.
  #placeOf(p: Picked): string {
    const folder = p.folder ?? (this.#o.tree === 'sources' ? originFolder(p.path) : null);
    return idOf({ tree: this.#o.tree, path: checkPath(folder ? `${folder}/${p.name}.html` : `${p.name}.html`) });
  }

  /** What importing these files or list entries would do. Reads; never writes. */
  sort(picks: readonly (string | Pick)[]): PageSorted {
    return this.#sort(picks);
  }

  // `judged` is given the text of each page a verdict was made from, by its id.
  #sort(picks: readonly (string | Pick)[], judged = new Map<string, string>()): PageSorted {
    const { bySource, names, hoards, sidecars } = this.#known();
    // a list that takes hoard's pages along with an old vault's says where hoard is
    for (const pick of picks) {
      const root = this.#hoardOf(typeof pick === 'string' ? pick : pick.path);
      if (root) hoards.add(root);
    }
    const verdicts = sortPicks(picks, {
      bySource,
      names,
      hoard: hoards.size ? HoardIndex.read(hoards, this.#o.log) : null,
      untouched: (id: string) => {
        const side = sidecars.get(id);
        if (side?.written === undefined || !existsSync(this.#abs(id))) return false;
        const text = readFileSync(this.#abs(id), 'utf8');
        judged.set(id, text);
        const now = sha256(text);
        return now === side.written || now === side.writing;
      },
      where: (pageId: string) => ({ pageId }),
      refuseName: (name) => this.#refuseName(name),
      mayRead: this.#o.mayRead,
      day: this.#now().slice(0, 10),
      blockId: () => this.#id('b'),
    });
    return { verdicts, picks: [...picks].map((x) => (typeof x === 'string' ? { path: x } : x)) };
  }

  /** Imports the new and updated pages of a sort, sorting them again first. Refuses while another import runs. */
  async apply(sorted: PageSorted): Promise<PageApplied> {
    if (this.#running) throw new Error('An import is already running.');
    this.#running = true;
    try {
      return await this.#apply(sorted);
    } finally {
      this.#running = false;
    }
  }

  async #apply(sorted: PageSorted): Promise<PageApplied> {
    type Act = Extract<PageVerdict, { kind: 'new' | 'update' | 'beside' }>;
    const acts = (v: PageVerdict): v is Act => v.kind === 'new' || v.kind === 'update' || v.kind === 'beside';
    const wanted = new Set(sorted.verdicts.filter(acts).map(pickKey));
    const base = this.#o.head ? await this.#o.head() : null;
    const judged = new Map<string, string>();
    const fresh = this.#sort(sorted.picks ?? sorted.verdicts.filter(acts).map((v) => ({ path: v.path })), judged);
    const picked = fresh.verdicts.filter(acts).filter((v) => wanted.has(pickKey(v)));
    const tree = this.#o.tree;
    const applied: PageApplied = { tree, imported: [], updated: [], marks: 0, marksLeft: 0, keptAsText: 0, attachments: 0, missing: [] };
    if (picked.length === 0) return applied;
    const manifestFile = this.#abs('.neo/manifest.jsonl');
    const changesFile = this.#abs('.neo/changes.jsonl');
    const logsRead = { manifest: existsSync(manifestFile) ? readFileSync(manifestFile, 'utf8') : null, changes: existsSync(changesFile) ? readFileSync(changesFile, 'utf8') : null };
    let records = logsRead.manifest === null ? [] : parseManifest(logsRead.manifest);
    const changesBefore = logsRead.changes ?? '';
    const at = this.#now();

    // An update keeps its page's place; a page beside another goes in its folder.
    const placed = picked.map((p) => {
      if (p.kind === 'update') return p.pageId;
      if (p.kind === 'new') return this.#placeOf(p);
      const dir = parseId(p.pageId).path.split('/').slice(0, -1).join('/');
      return idOf({ tree, path: checkPath(dir ? `${dir}/${p.name}.html` : `${p.name}.html`) });
    });
    // What each file holds (null: absent), so each write lands only over what was read and a
    // device's write meanwhile is refused as StaleWrite, never written over. A page is held as
    // the text its verdict was made from: only an update has a page there.
    const held = new Map<string, string | null>(picked.map((p, n) => [this.#abs(placed[n]!), p.kind === 'update' ? judged.get(p.pageId)! : null]));
    const read = (file: string): string | null => {
      if (!held.has(file)) held.set(file, existsSync(file) ? readFileSync(file, 'utf8') : null);
      return held.get(file)!;
    };
    const write = async (file: string, text: string) => {
      if (read(file) === text) return; // already so: a write would only raise the seq
      await this.#writer.write(file, text, read(file));
      held.set(file, text);
    };
    // A page whose import stopped after its change was logged and its record kept lacks only
    // its final sidecar: it is finished as it stands, never written anew, which would log it
    // twice. The change and the record are that import's when they carry its time, which the
    // provisional sidecar keeps; an earlier import's change of the same page does not count.
    const loggedAt = new Map<string, string>();
    for (const l of changesBefore.split('\n')) {
      try {
        const c = JSON.parse(l) as { page?: unknown; kind?: unknown; at?: unknown };
        if (typeof c.page === 'string' && typeof c.at === 'string') loggedAt.set(`${c.page}\0${c.at}`, String(c.kind));
      } catch { /* a line that does not read names no change */ }
    }
    const finishing = picked.map((p, n): { side: HoardPageV1; kind: string } | null => {
      const id = placed[n]!;
      if (p.kind !== 'update' || read(this.#abs(id)) === null) return null;
      let side: HoardPageV1;
      try { side = JSON.parse(read(this.#abs(this.#sidecarOf(id))) ?? '') as HoardPageV1; } catch { return null; }
      const kind = loggedAt.get(`${id}\0${side.imported}`);
      const now = sha256(read(this.#abs(id))!);
      if (!kind || side.source?.sha256 !== UNFINISHED || side.written !== now) return null;
      const kept = records.some((r) => r.src === p.path && r.dest === id && r.src_sha256 === p.sha256 && r.file_sha256 === now && r.ingested_at === side.imported);
      return kept ? { side, kind } : null;
    });
    for (const [n, left] of finishing.entries()) {
      if (!left) continue;
      const id = placed[n]!;
      const { writing: _, ...done } = { ...left.side, source: { ...left.side.source, sha256: picked[n]!.sha256 } };
      await write(this.#abs(this.#sidecarOf(id)), `${JSON.stringify(done, null, 2)}\n`);
      (left.kind === 'page-imported' ? applied.imported : applied.updated).push({ page: id, name: picked[n]!.name });
      this.#o.log('info', 'pages.import: finished a page an earlier import stopped on', { page: id });
    }
    const pages = picked.filter((_p, n) => !finishing[n]);
    const ids = placed.filter((_p, n) => !finishing[n]);
    if (pages.length === 0) return applied;
    // what each page holds now, so an update is announced as a change from it
    const was = ids.map((id) => read(this.#abs(id)) ?? '');
    const sidecars = pages.map((page): HoardPageV1 => {
      const sidecar: HoardPageV1 = {
        version: 1,
        source: { path: page.path, name: page.name, sha256: page.sha256, ...(page.sections.length ? { sections: page.sections as [string, ...string[]] } : {}) },
        frontmatter: page.page.frontmatter,
        written: sha256(page.page.html),
        imported: at,
      };
      if (!validateHoardPageV1(sidecar)) throw new TypeError(`pages.import: refusing to write a page sidecar: ${JSON.stringify(validateHoardPageV1.errors)}`);
      return sidecar;
    });
    // An update of a page whose first import stopped before its change was logged is
    // still that page's import: its sidecar is provisional and no change names it.
    const logged = new Set(changesBefore.split('\n').flatMap((l) => {
      try { return [(JSON.parse(l) as { page?: unknown }).page]; } catch { return []; }
    }));
    const firstImport = pages.map((p, n) => {
      if (p.kind !== 'update') return true;
      try {
        const was = JSON.parse(readFileSync(this.#abs(this.#sidecarOf(ids[n]!)), 'utf8')) as { source?: { sha256?: unknown } };
        return was.source?.sha256 === UNFINISHED && !logged.has(ids[n]);
      } catch {
        return false;
      }
    });
    // With history kept, a page first holds only the author's blocks (or all of it, when the
    // author owns it), committed before the librarian's are added.
    const first = pages.map((page) => (this.#o.commit && ownerFromFrontmatter(page.page.frontmatter) !== 'author' ? pageHtml(page.page.blocks, 'author') : page.page.html));
    // Each sidecar is provisional until its page holds its final text: its source hash
    // matches no file, and `written` is the page as it is now, so an import that stops part
    // way is taken up again as an update rather than seen as already done.
    // `written` is the page as it is (the first text, for a page not yet there) and `writing`
    // the text the import puts there next; the sidecar moves on before each page write, so a
    // stop anywhere leaves the page holding one of the two.
    const provisional = async (n: number, next: string) => {
      const file = this.#abs(ids[n]!);
      const now = read(file);
      // a page that is no longer the one judged gets no sidecar that could make it the librarian's
      if ((existsSync(file) ? readFileSync(file, 'utf8') : null) !== now) throw new StaleWrite(file);
      return write(this.#abs(this.#sidecarOf(ids[n]!)), `${JSON.stringify({
        ...sidecars[n]!, source: { ...sidecars[n]!.source, sha256: UNFINISHED }, written: sha256(now ?? first[n]!), writing: sha256(next),
      } satisfies HoardPageV1, null, 2)}\n`);
    };
    for (const n of pages.keys()) await provisional(n, first[n]!);
    if (this.#o.commit) {
      for (const n of pages.keys()) await write(this.#abs(ids[n]!), first[n]!);
      this.#o.wrote?.(tree);
      this.#o.wrote?.('.neo');
      await this.#o.commit('author');
    }
    const changes: HoardChangeV1[] = [];
    const missing = new Set<string>();
    for (const [n, page] of pages.entries()) {
      const id = ids[n]!;
      await provisional(n, page.page.html);
      await write(this.#abs(id), page.page.html);
      await this.#announce(id, was[n]!, page.page.html, ownerFromFrontmatter(page.page.frontmatter));
      // still provisional, now naming the page as it stands, until the logs are written too
      await write(this.#abs(this.#sidecarOf(id)), `${JSON.stringify({ ...sidecars[n]!, source: { ...sidecars[n]!.source, sha256: UNFINISHED } }, null, 2)}\n`);
      const made = this.#marks(page.page, base, at);
      if (this.#o.marks) {
        // An update keeps every mark there and adds only the source's marks it lacks.
        const had = page.kind === 'update' ? await this.#o.marks.list(id) : [];
        const sameMark = (a: Mark, b: Mark) => a.kind === b.kind && a.anchor.exact === b.anchor.exact
          && a.proposed === b.proposed && a.thread[0]?.body === b.thread[0]?.body;
        const marks = made.filter((m) => !had.some((h) => sameMark(h, m)));
        await this.#o.marks.addAll(id, marks);
        applied.marks += marks.length;
      } else if (made.length) {
        applied.marksLeft += made.length;
        this.#o.log('warn', 'pages.import: no page marks store yet, so these marks are left out', { page: id, marks: made.length });
      }
      applied.keptAsText += page.page.keptAsText;
      for (const found of page.attachments) {
        const copy = await copyAttachment(this.#library, tree, found.file, this.#writer);
        records = appendRecord(records, {
          src: found.file, dest: copy.dest, method: 'verbatim', src_sha256: copy.sha256, file_sha256: copy.sha256, ingested_at: at,
        }).records;
        if (!copy.copied) continue;
        applied.attachments++;
        changes.push({ version: 1, at, kind: 'attachment-imported', page: id, dest: copy.dest, src: found.file });
      }
      for (const target of page.missing) missing.add(target);
      // A record of this source and page with another file hash (a retry wrote the page anew) is not a duplicate.
      const record = { src: page.path, dest: id, method: page.sections.length ? 'split' as const : 'converted' as const, src_sha256: page.sha256, file_sha256: sidecars[n]!.written!, ingested_at: at };
      const recorded = records.some((r) => r.src === record.src && r.dest === record.dest && r.src_sha256 === record.src_sha256 && r.file_sha256 === record.file_sha256);
      if (!recorded) records = appendRecord(records, record, { dedupe: false }).records;
      const fresh = firstImport[n];
      changes.push({ version: 1, at, kind: fresh ? 'page-imported' : 'page-updated', page: id, dest: id, src: page.path });
      (fresh ? applied.imported : applied.updated).push({ page: id, name: page.name });
    }

    held.set(manifestFile, logsRead.manifest);
    await write(manifestFile, records.map(serialiseRecord).join(''));
    for (const c of changes) if (!validateHoardChangeV1(c)) throw new TypeError(`pages.import: refusing to log a change: ${JSON.stringify(validateHoardChangeV1.errors)}`);
    const separator = changesBefore && !changesBefore.endsWith('\n') ? '\n' : '';
    held.set(changesFile, logsRead.changes);
    await write(changesFile, changesBefore + separator + changes.map((c) => `${JSON.stringify(c)}\n`).join(''));
    // Only now is each page done: its sidecar names its source.
    for (const n of pages.keys()) await write(this.#abs(this.#sidecarOf(ids[n]!)), `${JSON.stringify(sidecars[n], null, 2)}\n`);

    applied.missing = [...missing];
    this.#o.log('info', 'pages.import', {
      tree, pages: applied.imported.length, updated: applied.updated.length, marks: applied.marks, marksLeft: applied.marksLeft,
      keptAsText: applied.keptAsText, attachments: applied.attachments, missing: applied.missing.length,
    });
    this.#o.wrote?.(tree);
    this.#o.wrote?.('.neo');
    await this.#o.commit?.('librarian');
    return applied;
  }

  // A callback that fails is logged: the page is written, and the import goes on.
  async #announce(id: string, before: string, after: string, owner: 'author' | 'librarian'): Promise<void> {
    if (!this.#o.imported || before === after) return;
    const who = this.#o.tree === 'wiki' && owner === 'librarian' ? 'librarian' : 'author';
    try {
      await this.#o.imported({ page: id, kind: 'import', who, before, after });
      this.#o.log('debug', 'pages.import.announced', { page: id, who });
    } catch (err) {
      this.#o.log('error', 'pages.import: announcing the page failed, so the page is written without it', { page: id, why: String(err) });
    }
  }

  #marks(page: ConvertedPage, commit: string | null, at: string): Mark[] {
    return page.marks.map((m) => newMark({
      id: this.#id('m'),
      kind: m.kind,
      anchor: m.kind === 'insertion'
        ? anchorPoint(page.paragraphs, { pIdx: m.pIdx, off: m.off }, commit)
        : anchorAt(page.paragraphs, { pIdx: m.pIdx, off: m.off, len: m.len }, commit),
      body: m.body,
      proposed: m.proposed,
      who: m.who,
      at: m.at ?? at,
    }));
  }

  #now(): string {
    return (this.#o.now?.() ?? new Date()).toISOString();
  }

  #id(prefix: string): string {
    if (this.#o.newId) return this.#o.newId(prefix);
    // a block's id is short, as Obsidian's are, since a citation carries it
    if (prefix === 'b') return randomBytes(4).toString('hex').slice(0, 6);
    return `${prefix}-${Date.now().toString(36)}-${randomBytes(4).toString('hex').slice(0, 6)}`;
  }
}
