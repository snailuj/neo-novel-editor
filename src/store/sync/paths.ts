import path from 'node:path';
import { StoreError } from '../types.ts';
import { noteBeside } from './notes.ts';

// Library paths on the wire and in sync state: relative, forward slashes, NFC (the server's rules).
// What lives only on this device never travels: the sync state itself, the old local git repo,
// backups, exports, the error log, the catalog (rebuilt per device, in its own language), temp
// files, iCloud placeholders, and the spare a JSON write keeps for recovery (`*.json.bak`, each
// device's own, rewritten on every save). An HTML `.bak` holds words a conflict kept, so it travels.
// `.making/` holds a book still being written.
// Compared folded, since a Mac or Windows disk would take `.Neo-Sync/` for `.neo-sync/`.
const DEVICE_ONLY_TOP = new Set(['.neo-sync', '.git', '.making', 'backups', 'exports', 'neo-errors.log', '_catalog.txt']);

/**
 * A server may serve only some names at the top of its library, and says which in /v1/state:
 * `INDEX.html` a file, `lore/` a folder, `book-*` and a slash every folder whose name begins so. Undefined:
 * it said none, so it serves everything. Any other answer throws: a list taken wrongly could
 * send what the writer keeps from the server.
 */
export function readFolders(said: unknown): string[] | undefined {
  if (said === undefined) return undefined;
  const readable = Array.isArray(said) && said.length > 0 && said.every((f) => typeof f === 'string' && /^[^/*]+(\*?\/)?$/.test(f));
  if (!readable) throw new Error(`not a list of folders this version reads: ${JSON.stringify(said)}`);
  return said;
}

/** Whether `folders` holds `p`, by the server's own rules (server/folders.ts there): exact case, names at the top only. */
function serves(folders: readonly string[], p: string): boolean {
  if (!p.includes('/')) return folders.includes(p);
  const top = p.slice(0, p.indexOf('/') + 1);
  return folders.some((f) => (f.endsWith('*/') ? top.startsWith(f.slice(0, -2)) : f === top));
}

/** `p` with its name at the top, or the part of it the list gives, spelled as `folders` has it, when that differs by case only. */
export function inListsCase(p: string, folders: readonly string[]): string {
  const top = p.split('/')[0];
  for (const f of folders) {
    const name = f.replace(/\*?\/$/, '');
    const same = f.endsWith('*/') ? top.slice(0, name.length) : top;
    if (f.endsWith('/') === p.includes('/') && foldKey(same) === foldKey(name)) return name + p.slice(same.length);
  }
  return p;
}

/**
 * Whether `p` travels: it is a library path, no device-only one, and in the server's list when there
 * is one. What is kept for a note goes only when the note does, since a comment quotes its page.
 */
export function isSynced(p: string, folders?: readonly string[]): boolean {
  if (p === '' || p.includes('\\') || p.includes('\0') || p.includes(':')) return false;
  const parts = p.split('/');
  if (parts.some((s) => s === '' || s === '.' || s === '..')) return false;
  if (DEVICE_ONLY_TOP.has(parts[0].toLowerCase())) return false;
  const name = parts[parts.length - 1];
  return !(name.endsWith('.tmp') || name.endsWith('.icloud') || name.endsWith('.json.bak') || name === '.DS_Store')
    && (folders === undefined || (serves(folders, p) && serves(folders, noteBeside(p) ?? p)));
}

// What other programs keep in a library, compared folded: Obsidian, Syncthing and Windows.
const LEFTOVER_FOLDERS = new Set(['.obsidian', '.trash', '.stfolder', '.stversions']);
const LEFTOVER_FILES = new Set(['thumbs.db', 'desktop.ini']);
/** Whether `p` is another program's and no word of the writer's, so nobody has to hear that it stays here. It travels like any other file where the server lists it. */
export function isLeftover(p: string): boolean {
  const parts = p.toLowerCase().split('/');
  return LEFTOVER_FILES.has(parts[parts.length - 1]) || parts.some((s) => LEFTOVER_FOLDERS.has(s));
}

/** The file in the local copy for a synced path. A path that is not synced is refused, so a server can never name a file outside the copy. */
export function localPath(root: string, p: string): string {
  if (!isSynced(p)) throw new StoreError('bad_name', `not a library path: ${JSON.stringify(p)}`);
  return path.join(root, ...p.split('/'));
}

/** The synced path of a file under the root, NFC with forward slashes. */
export function wirePath(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/').normalize('NFC');
}

/** Equal for two paths that a disk that ignores case takes for one (as server/paths.ts foldKey). */
export function foldKey(p: string): string {
  return p.normalize('NFC').toUpperCase().toLowerCase();
}
