// A page edited by its id (pages.edit), and the librarian's pages named by id
// (review.owners). The librarian's edit goes through asLibrarian.
//
// The librarian's change sits between two commits (GitLayer.around): what the writer had
// pending is committed as theirs, then the page as the librarian's. When the pre-commit
// gate refuses that commit, the page is put back as it was, so the change is in neither
// the history nor the file. The writer's own change is left to the next checkpoint, as
// their typing is.
//
// The librarian writes only a page that its sidecar, or its own properties, make the
// librarian's (ownerOf): never one of an author's tree, never an author-owned page. It suggests on those instead (marks).
import { existsSync } from 'node:fs';
import { opendir } from 'node:fs/promises';
import path from 'node:path';
import { GateRefused, type Finding } from '../../../server/history/gate.ts';
import type { GitLayer } from '../../../server/history/layer.ts';
import { AUTHOR_TREES, parseId, type Tree, VAULT_TREES } from '../pages/identity.ts';
import type { PageStore } from '../pages/store.ts';
import { ownerOf } from './owner.ts';

/** What a librarian edit asks of the history. */
export type EditLayer = Pick<GitLayer, 'around' | 'release' | 'held'> & {
  /**
   * The paths of a refused edit, not all of them put back. A history that can take the edit's own words
   * off a page does so at its next commit, and holds the page no longer. Without this they stay held.
   */
  handOver?(paths: readonly string[]): Promise<void>;
};

type Log = (level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown) => void;

export type Refusal = 'missing' | 'stale' | 'owned';

export type Written =
  | { ok: true }
  | { ok: false; reason: Refusal }
  | { ok: false; reason: 'refused'; findings: Finding[] }
  | { ok: false; reason: 'held' };

export type Edited = Written;

/**
 * Runs `swap` (which writes `paths` and returns why it could not, or null) between the
 * librarian's two commits. A path the gate already holds is refused with 'held' before
 * anything is written: putting a refused edit back frees its paths, which must not free a
 * hold that was there first (the writer's refused text would then be committed as theirs).
 * A gate refusal calls `restore` and answers 'refused'; any
 * other error goes on. A restored file is released from the gate's hold; after a `restore`
 * that throws, the files are handed over to the history, and the error goes on.
 */
export async function asLibrarian(
  o: { layer: EditLayer; log: Log },
  label: string,
  subject: Record<string, unknown>,
  paths: readonly string[],
  swap: () => Promise<Refusal | null>,
  restore: () => void | Promise<void>,
): Promise<Written> {
  const already = o.layer.held(paths);
  if (already.length) {
    o.log('warn', `${label}: the library check still holds the page from an earlier refusal, so the librarian does not edit it until the writer saves it`, { ...subject, held: already });
    return { ok: false, reason: 'held' };
  }
  try {
    const { result: refused, after } = await o.layer.around(paths, swap, 'librarian', (refusal) => refusal === null);
    if (refused) return { ok: false, reason: refused };
    o.log('info', label, { ...subject, as: 'librarian', commit: after });
    return { ok: true };
  } catch (err) {
    if (!(err instanceof GateRefused)) throw err;
    try {
      await restore();
    } catch (late) {
      await o.layer.handOver?.(paths).catch((err: unknown) => { o.log('error', `${label}: the refused files stay held`, { ...subject, message: String(err) }); });
      throw late;
    }
    await o.layer.release(paths); // the gate holds a refused file until the writer saves it; put back, it is theirs again
    o.log('warn', `${label}: the library check refused the librarian's change, so the page is as it was`, { ...subject, findings: err.findings });
    return { ok: false, reason: 'refused', findings: err.findings };
  }
}

export interface PageEdit {
  /** The page's id, <tree>/<path>. */
  page: string;
  /** The page's HTML as the caller read it. */
  before: string;
  /** The page's HTML with the change. */
  after: string;
  as: 'librarian' | 'author';
}

export interface PageEditorOptions {
  library(): string;
  store: Pick<PageStore, 'write'>;
  layer: EditLayer;
  log: Log;
  /** Whether the library serves a path (the server's --folders); absent, all of it. */
  serves?: (path: string) => boolean;
}

export async function editPage(o: PageEditorOptions, ask: PageEdit): Promise<Edited> {
  const { page, before, after } = ask;
  parseId(page);
  let landed = false;
  const write = async (): Promise<Refusal | null> => {
    const written = await o.store.write(page, before, after, ask.as);
    landed = written.ok;
    return written.ok ? null : written.reason;
  };
  if (ask.as === 'author') {
    const refused = await write();
    if (refused) return { ok: false, reason: refused };
    o.log('info', 'pages.edit', { page, as: 'author' });
    return { ok: true };
  }
  const owned = async (): Promise<boolean> => {
    if (await ownerOf(o.library(), page, o.log, o.serves) === 'librarian') return true;
    o.log('warn', 'pages.edit: the librarian writes only its own pages, so the page is as it was', { page });
    return false;
  };
  // Cheap early refusal, so a page that is not the librarian's never pauses checkpoints.
  if (!await owned()) return { ok: false, reason: 'owned' };
  // The owner is read again right before the write: the sidecar can turn author while around
  // pauses checkpoints and commits the writer's pending work, and the librarian must not
  // write, or commit, a page that is the author's when the write happens.
  const swap = async (): Promise<Refusal | null> => (await owned() ? write() : 'owned');
  const restore = async (): Promise<void> => {
    if (!landed) return; // refused before it was written
    const put = await o.store.write(page, after, before, 'librarian');
    if (put.ok) return;
    // The page is no longer what the swap wrote, so the refused text may still be on disk.
    o.log('error', 'pages.edit: the refused librarian change could not be put back', { page, reason: put.reason });
    throw new Error(`pages.edit: could not put ${page} back after the library check refused the change (${put.reason})`);
  };
  return asLibrarian(o, 'pages.edit', { page }, [page], swap, restore);
}

const CHUNK = 64;

/** Those of `pages` that are the librarian's. */
export async function librarianAmong(library: string, pages: readonly string[], log: Log, serves?: (path: string) => boolean): Promise<string[]> {
  const found: string[] = [];
  for (let i = 0; i < pages.length; i += CHUNK) {
    const chunk = pages.slice(i, i + CHUNK);
    const owners = await Promise.all(chunk.map((p) => ownerOf(library, p, log, serves)));
    chunk.forEach((p, n) => { if (owners[n] === 'librarian') found.push(p); });
  }
  return found;
}

async function* filesEnding(dir: string, rel: string, suffix: '.html' | '.html.json'): AsyncGenerator<string> {
  let entries;
  try {
    entries = await opendir(path.join(dir, rel));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  const names: { name: string; dir: boolean }[] = [];
  for await (const e of entries) names.push({ name: e.name, dir: e.isDirectory() });
  for (const { name, dir: isDir } of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const next = rel ? `${rel}/${name}` : name;
    if (isDir) yield* filesEnding(dir, next, suffix);
    else if (name.endsWith(suffix) && !name.startsWith('.')) yield next.slice(0, next.length - suffix.length + '.html'.length);
  }
}

/**
 * The librarian's pages in one tree. In NEO's own trees a page without a sidecar is the
 * author's, so the sidecars are the whole answer; a notes vault's pages say whose they are
 * themselves, so each is read. One whose page is gone, or that does not read, is left out.
 */
export async function librarianInTree(library: string, tree: Tree, log: Log, serves?: (path: string) => boolean): Promise<string[]> {
  if (AUTHOR_TREES.has(tree)) return [];
  const inPages = VAULT_TREES.has(tree);
  const dir = inPages ? path.join(library, tree) : path.join(library, '.neo', 'pages', tree);
  const ids: string[] = [];
  for await (const rel of filesEnding(dir, '', inPages ? '.html' : '.html.json')) {
    const id = `${tree}/${rel}`;
    try {
      parseId(id);
    } catch {
      log('warn', `review: ${id} is not a page id, so it is not the librarian's`);
      continue;
    }
    if (existsSync(path.join(library, tree, ...rel.split('/')))) ids.push(id);
  }
  return librarianAmong(library, ids, log, serves);
}
