// The persisted index: `state.json` in the state folder, outside the library and outside
// git. `version: null` is a tombstone, kept so `changes` can report deletes.
//
// Every accepted change rewrites the whole file. At a few thousand paths that is a few
// hundred KB per change; an append-only log is the fix if that ever matters.
import { mkdir, readFile, realpath, rename } from 'node:fs/promises';
import path from 'node:path';
import { writeFileDurable, type SyncDir } from './durable.ts';
import type { Log } from './log.ts';

export interface Entry { version: string | null; seq: number }
/** `epoch` names one life of the index: a client that sees a different one must resync from 0. */
export interface PersistedState {
  /**
   * 2 for the index of a list, which a server from before lists sets aside as one it cannot
   * read: it would take the index for its library folder's and tell every device of deletes.
   */
  format: 1 | 2; epoch: string; seq: number; entries: Record<string, Entry>;
  /** What the index was built for, the library's name and any list; absent in one saved before this was recorded. */
  scope?: string;
}

const FILE = 'state.json';

function valid(x: unknown): x is PersistedState {
  if (typeof x !== 'object' || x === null) return false;
  const s = x as Partial<PersistedState>;
  if ((s.format !== 1 && s.format !== 2) || typeof s.epoch !== 'string' || s.epoch === '' || !Number.isInteger(s.seq) || (s.seq as number) < 0) return false;
  if (typeof s.entries !== 'object' || s.entries === null) return false;
  return Object.values(s.entries).every((e) => (
    typeof e === 'object' && e !== null && Number.isInteger(e.seq) && e.seq >= 0 && e.seq <= (s.seq as number)
    && (e.version === null || typeof e.version === 'string')));
}

/** The saved state, or null when there is none or it cannot be read (an unreadable file is moved aside, never deleted). */
export async function loadState(dir: string, log: Log): Promise<PersistedState | null> {
  const file = path.join(dir, FILE);
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (valid(parsed)) return parsed;
  } catch { /* fall through to the aside path */ }
  const aside = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  await rename(file, aside);
  log('warn', 'state.corrupt', { file, movedTo: aside });
  return null;
}

/** What a start serves: the library's name and any list as one text, and whether there is a list. */
export interface Scope { said: string; listed: boolean }

/** Whether what was kept under the scope `kept` holds for `now`. What was kept without one was one folder's. */
export const sameScope = (kept: string | undefined, now: Scope): boolean => kept === now.said || (kept === undefined && !now.listed);

/**
 * The saved state when it was built for what this start serves, else null, which starts a new
 * epoch with an empty index: carried over, whatever is no longer served would reach every
 * device as a delete.
 */
export function builtFor(saved: PersistedState | null, scope: Scope, log: Log): PersistedState | null {
  if (saved === null || sameScope(saved.scope, scope)) return saved;
  log('warn', 'state.folders_changed', { was: saved.scope ?? 'one folder', now: scope.said });
  return null;
}

export async function saveState(dir: string, state: PersistedState, sync: SyncDir): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFileDurable(path.join(dir, FILE), JSON.stringify(state), sync);
}

async function resolveExisting(p: string): Promise<string> {
  try {
    return await realpath(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(p) === p) throw e;
    return path.join(await resolveExisting(path.dirname(p)), path.basename(p));
  }
}

/** The state folder must not sit in the repo: git would see it, and the library's own writes would race it. */
export async function assertOutsideRepo(state: string, repo: string): Promise<void> {
  const rel = path.relative(await resolveExisting(path.resolve(repo)), await resolveExisting(path.resolve(state)));
  if (rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))) {
    throw new Error(`state folder ${state} is inside the repo ${repo}; give a folder outside it`);
  }
}
