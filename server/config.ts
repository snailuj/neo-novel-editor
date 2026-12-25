// Server configuration from flags, then environment, then defaults. It refuses what would
// expose the library (a wildcard bind) or damage it (no git work tree, state inside it).
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ApiError } from './errors.ts';
import { listFolders, type Folders } from './folders.ts';
import type { Identity } from './history/commit.ts';
import { isWorkTree, topLevel } from './git.ts';
import { checkPath, foldKey } from './paths.ts';
import { assertOutsideRepo } from './state.ts';

export interface Config {
  repo: string; library: string; host: string; port: number; state: string; uv: string;
  /** What of the clone's top is served, when a list is given; `library` is then ''. */
  folders?: Folders;
  /** The commit author; null takes the clone's git config. */
  author: Identity | null;
  /** The librarian's commits carry this, and blame knows its lines by the email. */
  librarian: Identity;
  /** Seconds without a write before the library is committed. */
  idleSeconds: number;
  /** Seconds between pulls and pushes; 0 turns the sync off. */
  syncSeconds: number;
  /** The old vault's checkout, which Import List may read from; null when the server has none. */
  oldVault: string | null;
  /** Where Ripple's meaning model runs: cpu, or dml or cuda where the machine has them. */
  embedDevice: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const IDENTITY = /^(.*\S)\s*<([^<>\s]+@[^<>\s]+)>$/;

function wholeSeconds(name: string, text: string, min: number): number {
  const n = Number(text);
  if (!/^\d+$/.test(text) || n < min || !Number.isSafeInteger(n)) throw new ConfigError(`${name} must be a whole number of seconds, ${min} or more, not ${JSON.stringify(text)}`);
  return n;
}

const WILDCARD = /^\[?(::|::0|0(:0){7}|0(\.0){0,3})\]?$|^$/;

function identity(what: string, text: string): Identity {
  const match = IDENTITY.exec(text.trim());
  if (!match) throw new ConfigError(`${what} must read "Name <email>", not ${JSON.stringify(text)}`);
  return { name: match[1].trim(), email: match[2] };
}

const NEVER_SERVED = new Set(['backups', 'exports', 'node_modules']);
/** Served in code whatever the list says, so a list may not claim them (folders.ts). */
const isOwnName = (key: string) => key === 'library.json' || key === 'unsaved' || key === 'conflicts' || key.startsWith('book-');

/** Why a name, its folder's trailing slash gone, cannot be listed; null when it can. */
function unlistable(name: string): string | null {
  if (name.includes('/')) return 'only a name at the top of the clone can be listed, a folder with at most one slash after it';
  if (/^[._]/.test(name)) return 'a name starting with . or _ is never served';
  if (NEVER_SERVED.has(foldKey(name))) return 'is never served';
  if (isOwnName(foldKey(name))) return 'is the app\'s own name, which is always served';
  try {
    checkPath(name);
  } catch (e) {
    return (e as Error).message;
  }
  return null;
}

/** The names of `--folders`: comma separated, a name with a dot a file, else a folder. */
function folderList(text: string): string[] {
  if (text.trim() === '') throw new ConfigError('--folders names nothing to serve');
  const names = text.split(',').map((part) => {
    const entry = part.trim();
    const name = entry.includes('.') ? entry : entry.replace(/\/$/, '');
    const why = unlistable(name);
    if (why) throw new ConfigError(`--folders ${JSON.stringify(entry)}: ${why}`);
    return name;
  });
  const clash = names.find((name) => names.some((other) => other !== name && foldKey(other) === foldKey(name)));
  if (clash !== undefined) throw new ConfigError(`--folders ${JSON.stringify(clash)}: another name differs from it only by case`);
  return names;
}

/** What of the clone is served: the one library folder, or the names listed at its top. */
function served(flags: { library?: string; folders?: string }, env: Record<string, string | undefined>): Pick<Config, 'library' | 'folders'> {
  const list = flags.folders ?? env.NEO_SERVER_FOLDERS;
  const library = flags.library ?? env.NEO_SERVER_LIBRARY;
  if (list !== undefined) {
    if (library !== undefined) throw new ConfigError('give --folders (NEO_SERVER_FOLDERS) or --library (NEO_SERVER_LIBRARY), not both');
    return { library: '', folders: listFolders(folderList(list)) };
  }
  try {
    return { library: checkPath((library ?? 'library').replace(/\/+$/, '')) };
  } catch (e) {
    throw new ConfigError(`library name: ${e instanceof ApiError ? e.message : String(e)}`);
  }
}

/** The history's options: the commit identities and the idle and sync periods. */
function historyOptions(flags: { author?: string; librarian?: string; 'idle-seconds'?: string; 'sync-seconds'?: string }, env: Record<string, string | undefined>): Pick<Config, 'author' | 'librarian' | 'idleSeconds' | 'syncSeconds'> {
  const authorText = flags.author ?? env.NEO_SERVER_AUTHOR;
  const author = authorText === undefined ? null : identity('author', authorText);
  // No default: a commit under a made-up name would credit the librarian's lines to the author for good.
  const librarianText = flags.librarian ?? env.NEO_SERVER_LIBRARIAN;
  if (librarianText === undefined) throw new ConfigError('give the identity the librarian commits as, the one the hoard\'s own checks expect, with --librarian "Name <email>" or NEO_SERVER_LIBRARIAN');
  const librarian = identity('librarian', librarianText);
  const idleSeconds = wholeSeconds('idle seconds (--idle-seconds)', flags['idle-seconds'] ?? env.NEO_SERVER_IDLE_SECONDS ?? '60', 1);
  const syncSeconds = wholeSeconds('sync seconds (--sync-seconds)', flags['sync-seconds'] ?? env.NEO_SERVER_SYNC_SECONDS ?? '300', 0);
  return { author, librarian, idleSeconds, syncSeconds };
}

export async function parseConfig(argv: readonly string[], env: Record<string, string | undefined>): Promise<Config> {
  let flags;
  try {
    flags = parseArgs({
      args: [...argv],
      options: {
        repo: { type: 'string' }, library: { type: 'string' }, folders: { type: 'string' }, host: { type: 'string' }, port: { type: 'string' }, state: { type: 'string' }, uv: { type: 'string' },
        author: { type: 'string' }, librarian: { type: 'string' }, 'idle-seconds': { type: 'string' }, 'sync-seconds': { type: 'string' },
        'old-vault': { type: 'string' }, 'embed-device': { type: 'string' },
      },
      strict: true,
    }).values;
  } catch (e) {
    throw new ConfigError((e as Error).message);
  }
  const repoArg = flags.repo ?? env.NEO_SERVER_REPO;
  const stateArg = flags.state ?? env.NEO_SERVER_STATE;
  if (!repoArg) throw new ConfigError('give the hoard clone with --repo or NEO_SERVER_REPO');
  if (!stateArg) throw new ConfigError('give the state folder with --state or NEO_SERVER_STATE');

  const host = flags.host ?? env.NEO_SERVER_HOST ?? '127.0.0.1';
  if (WILDCARD.test(host.trim())) throw new ConfigError(`refusing to bind ${JSON.stringify(host)}, which listens on every interface; give the tailnet address instead`);

  const portText = flags.port ?? env.NEO_SERVER_PORT ?? '8417';
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || port > 65535) throw new ConfigError(`port must be an integer from 0 to 65535, not ${JSON.stringify(portText)}`);

  const { author, librarian, idleSeconds, syncSeconds } = historyOptions(flags, env);

  const part = served(flags, env);

  const repo = path.resolve(repoArg);
  const state = path.resolve(stateArg);
  if (!(await stat(repo).then((s) => s.isDirectory(), () => false))) throw new ConfigError(`repo ${repo} does not exist`);
  if (!(await isWorkTree(repo))) throw new ConfigError(`repo ${repo} is not a git work tree`);
  try {
    await assertOutsideRepo(state, await topLevel(repo));
  } catch (e) {
    throw new ConfigError((e as Error).message);
  }
  const oldVaultArg = flags['old-vault'] ?? env.NEO_SERVER_OLD_VAULT;
  const oldVault = oldVaultArg ? path.resolve(oldVaultArg) : null;
  if (oldVault && !(await stat(oldVault).then((s) => s.isDirectory(), () => false))) throw new ConfigError(`old vault ${oldVault} is not a folder`);
  const embedDevice = flags['embed-device'] ?? env.NEO_SERVER_EMBED_DEVICE ?? 'cpu';
  return { repo, ...part, host, port, state, uv: flags.uv ?? env.NEO_SERVER_UV ?? 'uv', author, librarian, idleSeconds, syncSeconds, oldVault, embedDevice };
}
