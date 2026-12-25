// A clone of a synthetic vault with its remote and one other clone, served by a list of folders or
// as one library folder, for the tests of what the sync does with files on and off the list.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { git, openWithHistory, pushFrom, syncHoard } from './history-support.ts';
import type { Hoard } from './hoard.ts';
import { LIST, UNSERVED, write } from './vault.ts';

export type Clone = Hoard & { remote: string; other: string };
export type Lib = Awaited<ReturnType<typeof openWithHistory>>;
export type Mode = 'a list' | 'a library folder';

export const LINES = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n';
export const SECRET = 'SECRET-WORDS';
export const by = (who: string) => LINES.replace('two', `two ${who}`);
export const seedAll = (top: string) => { git(top, 'add', '-A'); git(top, 'commit', '-q', '-m', 'by hand'); };
export const text = (h: Clone, rel: string) => readFileSync(path.join(h.repo, rel), 'utf8');
export const head = (repo: string, ref = 'HEAD') => git(repo, 'rev-parse', ref).trim();
/** Every file below a folder of the clone, or none where it is not there. */
export const below = (h: Clone, rel: string) => (existsSync(path.join(h.repo, rel)) ? (readdirSync(path.join(h.repo, rel), { recursive: true }) as string[]).map((p) => p.split(path.sep).join('/')).sort() : []);
export const files = (h: Clone, rel: string) => below(h, rel).filter((p) => /[^/]\.\w+$/.test(p));
export const logged = (l: Lib, msg: string) => l.lines.filter((x) => x.msg.startsWith(msg)).map((x) => JSON.stringify(x)).join('\n');

/** A clone with `seed` pulled from its remote, and how a page below it is spelt from the clone's top. */
export function clone(t: TestContext, mode: Mode, seed: Record<string, string> = {}): { h: Clone; at: string; open(): Promise<Lib> } {
  const h = syncHoard(t);
  const list = mode === 'a list';
  const at = list ? '' : 'library/';
  pushFrom(h.other, { ...UNSERVED, ...Object.fromEntries(Object.entries({ 'lore/a.html': LINES, ...seed }).map(([p, words]) => [`${at}${p}`, words])) }, 'a vault');
  git(h.repo, 'pull', '-q', 'origin', 'main');
  if (list) h.library = '';
  return { h, at, open: () => openWithHistory(t, h, { syncSeconds: 300, ...(list ? { folders: listFolders(LIST) } : {}) }) };
}

/** Both sides change `file`, the server's by a commit made by hand. */
export function clash(h: Clone, file: string): void {
  write(h.repo, file, by('server'));
  git(h.repo, 'commit', '-q', '-m', 'by hand', '--', file);
  pushFrom(h.other, { [file]: by(SECRET) });
}
