// Import List on the server: the list's text comes in the request, and the pages it names
// are read from one of the server's own checkouts, its hoard clone or its old vault. A
// list path resolves against that checkout. A page is read from the old vault alone: one outside
// the checkout, inside the library, reached by a link, or in the clone and not served is left
// out with why and never read. So is an `images from:` folder; `@old-vault/<folder>` names
// one of the old vault's. A preview writes nothing; an
// applied import sets Ripple watching first (so the pages become jobs), then writes through
// the tree and lands as the author's commit, then the librarian's, as the plugin's does.
import path from 'node:path';
import { validateHoardWikiImportListV1 } from '../src/generated/validators.cjs';
import type { HoardWikiImportListV1 } from '../src/generated/ipc/hoard-wiki-import-list-v1.js';
import { checked } from '../src/hoard/checked.ts';
import type { PageStore } from '../src/hoard/pages/store.ts';
import type { Ripple } from '../src/hoard/ripple/engine.ts';
import { ListError, readImportList, type ImportList, type ListEntry } from '../src/hoard/wiki/import-list.ts';
import { ImportStopped, planImport, runPlan, Targets, type DestPick } from '../src/hoard/wiki/import-run.ts';
import { PageImport, type PageMarks } from '../src/hoard/wiki/page-import.ts';
import type { LibraryWriter } from '../src/hoard/writer.ts';
import { currentDevice, recordingWrites } from './device.ts';
import { StaleWrite } from '../src/hoard/writer.ts';
import { ApiError, toldError } from './errors.ts';
import { realOf, type Served } from './folders.ts';
import { whoFor } from './history/commit.ts';
import { linkOn } from './history/links.ts';
import { deviceName, type History } from './history.ts';
import type { Tree } from './tree.ts';

type Log = (level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown) => void;

export interface ImportSources {
  /** The server's hoard clone, whose folder `library/` is the library. */
  hoard: string;
  /** The old vault's checkout, when the server has one. */
  oldVault?: string;
}

const WHERE = { hoard: 'the hoard checkout', 'old-vault': 'the old vault checkout' } as const;

/** True when `file` is `dir` or below it. Both are absolute. */
function within(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** `file` as a path below `dir`, with `/` between folders. */
const below = (dir: string, file: string) => path.relative(dir, file).split(path.sep).join('/');

/**
 * Why no import may read `file`, a page or an images folder, or null. The library's own files
 * are in already, and of the rest only the old vault's may come in, none through a link. The
 * old vault may hold the clone, whose files are the clone's all the same, however it is spelt.
 */
export function unreadable(file: string, sources: ImportSources, library: string, serves: Served): string | null {
  const unserved = 'the server does not serve it: it serves what --folders (NEO_SERVER_FOLDERS) lists, and no link';
  if (within(library, file)) return file === library || serves(below(library, file)) ? 'it is inside the library' : unserved;
  const { hoard, oldVault } = sources;
  if (within(hoard, file)) return unserved;
  if (!oldVault || !within(oldVault, file)) return 'it is in none of the server\'s checkouts';
  if (linkOn(oldVault, below(oldVault, file)) !== null) return 'a link leads to it';
  return within(realOf(hoard), path.join(realOf(oldVault), below(oldVault, file))) ? unserved : null;
}

/** The list, with every page it names inside `root` and every images folder, that `refusal` has nothing against; the rest are left out, as is a page bound for a tree `serves` leaves out. */
export function confine(list: ImportList, root: string, where: string, log: Log, refusal: (file: string) => string | null, serves: Served): ImportList {
  const why = (file: string) => (within(root, file) ? refusal(file) : `it is outside ${where}`);
  // a whole tree is served or not, so any page name in it answers for it
  const unserved = (to: string) => (!serves(`${to}/page.html`) ? `the server does not serve ${to}/` : null);
  const left = [...list.left];
  const entries: ListEntry[] = [];
  const folders = (lookIn: readonly string[]) => lookIn.filter((folder) => {
    const no = refusal(folder);
    if (no) log('warn', 'wiki.import: a list\'s images folder is left out', { folder, why: no });
    return !no;
  });
  for (const entry of list.entries) {
    const no = why(entry.path) ?? unserved(entry.to);
    // the list's own words, so the writer can find the line
    if (no) left.push({ line: entry.line, path: below(root, entry.path), why: no });
    else entries.push({ ...entry, lookIn: folders(entry.lookIn) });
  }
  return { entries, left, lookIn: folders(list.lookIn) };
}

export interface ServerImport {
  /** What the list would bring in, or (apply) the import itself. */
  run(payload: unknown): Promise<unknown>;
  /** Checks the payload, so a bad one is refused before a job starts; true when it applies. */
  applies(payload: unknown): boolean;
}

export function serverImport(o: {
  sources: ImportSources;
  library: string;
  writer: LibraryWriter;
  history: Pick<History, 'head' | 'commit' | 'keepOut'>;
  tree: Pick<Tree, 'exclusive' | 'standing'>;
  pages: Pick<PageStore, 'announce' | 'list'>;
  marks: PageMarks;
  ripple: Pick<Ripple, 'watch'>;
  /** Why no library file may be read or written now, or null (library.ts). */
  refusal: () => ApiError | null;
  log: Log;
  serves: Served;
}): ServerImport {
  const refusal = (file: string) => unreadable(file, o.sources, o.library, o.serves);
  // The files the running import wrote, with the version each write left, so its commits
  // hold those alone, and only while the disk still holds that version: a write by anything
  // else that lands mid-import, on any file, waits for the next commit, as the author's. Imports run one
  // at a time (the jobs refuse a second), so one pair of records serves. Ripple's cursor is
  // the librarian's, so it waits for the librarian's commit.
  let wrote: { pages: Map<string, string | null>; ripple: Map<string, string | null> } | null = null;
  const targets = new Targets((tree) => new PageImport({
    library: () => o.library,
    tree,
    marks: o.marks,
    imported: (change) => o.pages.announce(change),
    head: () => o.history.head(),
    // the tree tells the history of every write itself
    commit: async (part) => {
      const reason = part === 'author' ? 'import-author' : 'import';
      const writes = wrote ? [...wrote.pages, ...(part === 'author' ? [] : wrote.ripple)] : [];
      await o.tree.exclusive(async () => {
        const paths = await o.tree.standing(writes);
        if (paths.length < writes.length) o.log('info', 'wiki.import: files changed mid-import wait for the author\'s next commit', { paths: writes.filter(([p]) => !paths.includes(p)).map(([p]) => p) });
        if (paths.length) await o.history.commit(reason, { who: whoFor(reason), paths, device: deviceName(currentDevice()) });
      });
    },
    writer: o.writer,
    mayRead: (file) => refusal(file) === null,
    serves: o.serves,
    log: o.log,
  }), () => o.pages.list());

  const read = (payload: unknown): HoardWikiImportListV1 => checked('wiki.import', validateHoardWikiImportListV1, payload);

  return {
    applies: (payload) => read(payload).apply === true,
    async run(payload) {
      const { list: given, from, apply = false } = read(payload);
      const root = from === 'hoard' ? o.sources.hoard : o.sources.oldVault;
      if (!root) throw new ApiError('tool_unavailable', 503, 'the server has no old vault checkout: start it with --old-vault <folder>');
      // The list's folder is the checkout, so its relative paths are the checkout's.
      const name = path.basename(given.name.replace(/\\/g, '/')) || 'list.txt';
      // `images from: @old-vault/<folder>` names a folder of the old vault's checkout, wherever the server keeps it.
      const text = given.text.replace(/^(\s*images from:\s*)@old-vault(?=[/\\]|\s*$)/gim, (_, lead: string) => {
        if (!o.sources.oldVault) throw new ApiError('tool_unavailable', 503, 'the list looks for images in the old vault, and the server has no old vault checkout: start it with --old-vault <folder>');
        return `${lead}${o.sources.oldVault}`;
      });
      let list: ImportList;
      try {
        list = confine(readImportList(path.join(root, name), text), root, WHERE[from], o.log, refusal, o.serves);
      } catch (err) {
        if (err instanceof ListError) throw new ApiError('bad_list', 400, `${given.name}, ${err.message}.`);
        throw err;
      }
      o.log('info', 'wiki.import-list', { list: given.name, from, entries: list.entries.length, left: list.left.length, apply });
      const picks: DestPick[] = list.entries.map(({ path: p, name: n, folder, section, sha, to, lookIn }) => ({ path: p, name: n, folder, section, sha, to, lookIn }));
      const plan = planImport(picks, list.left, targets);
      if (!apply || plan.count === 0) return { count: plan.count, message: plan.message, detail: plan.detail, left: list.left, applied: false };
      const paths = { pages: new Map<string, string | null>(), ripple: new Map<string, string | null>() };
      wrote = paths;
      const release = [o.history.keepOut(paths.pages), o.history.keepOut(paths.ripple)];
      try {
        const watching = await recordingWrites(paths.ripple, () => o.ripple.watch());
        const said = await recordingWrites(paths.pages, () => runPlan(plan, o.log));
        return { ...said, left: list.left, applied: true, ripple: watching ? 'watching' : 'already watching' };
      } catch (err) {
        if (err instanceof ImportStopped) {
          o.log('warn', 'wiki.import.stopped: the import\'s files stay uncommitted until the next commit', { paths: paths.pages.size + paths.ripple.size });
          const said = `The import stopped. ${toldError(err.cause)}${err.landed} What was written stays, and importing the same list again finishes it.`;
          // a server that cannot write now (git stopped in the clone, which a commit refuses in
          // its own words) says so as itself, so the caller knows to wait and retry
          const cause = err.cause instanceof ApiError ? err.cause : o.refusal();
          if (cause && cause.status >= 500) throw new ApiError(cause.code, cause.status, said, cause.extra);
          // a device's write met mid-import: reading afresh takes it in, so it passes on its own
          if (err.cause instanceof StaleWrite) throw new ApiError('stale', 409, said);
          throw new ApiError('import_stopped', 409, said);
        }
        throw err;
      } finally {
        wrote = null;
        for (const r of release) r();
      }
    },
  };
}
