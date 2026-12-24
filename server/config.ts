// Server configuration from flags, then environment, then defaults. It refuses what would
// expose the library (a wildcard bind) or damage it (no git work tree, state inside it).
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ApiError } from './errors.ts';
import { isWorkTree, topLevel } from './git.ts';
import { checkPath } from './paths.ts';
import { assertOutsideRepo } from './state.ts';

export interface Config { repo: string; library: string; host: string; port: number; state: string; uv: string; web: string; allowHosts: string[] }

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const WILDCARD = /^\[?(::|::0|0(:0){7}|0(\.0){0,3})\]?$|^$/;

/** Where `npm run web` writes. */
const BUILT_WEB = fileURLToPath(new URL('../web/www', import.meta.url));

function required(value: string | undefined, message: string): string {
  if (!value) throw new ConfigError(message);
  return value;
}

function bindHost(host: string): string {
  if (WILDCARD.test(host.trim())) throw new ConfigError(`refusing to bind ${JSON.stringify(host)}, which listens on every interface; give the tailnet address instead`);
  return host;
}

function portNumber(text: string): number {
  const port = Number(text);
  if (!/^\d+$/.test(text) || port > 65535) throw new ConfigError(`port must be an integer from 0 to 65535, not ${JSON.stringify(text)}`);
  return port;
}

function libraryName(name: string): string {
  try {
    return checkPath(name.replace(/\/+$/, ''));
  } catch (e) {
    throw new ConfigError(`library name: ${e instanceof ApiError ? e.message : String(e)}`);
  }
}

/** The names of comma lists, lowercased. One with a port or a scheme could never match a Host. */
function hostNames(flagged: readonly string[] | undefined, fromEnv = ''): string[] {
  const names = (flagged ?? [fromEnv]).flatMap((list) => list.split(',')).map((name) => name.trim().toLowerCase()).filter(Boolean);
  const bad = names.find((name) => !/^[a-z0-9._-]+$/.test(name));
  if (bad !== undefined) throw new ConfigError(`--allow-host takes bare names, without a port or a scheme, not ${JSON.stringify(bad)}`);
  return names;
}

/** The clone must be a git work tree, and the state folder must lie outside it. */
async function checkFolders(repo: string, state: string): Promise<void> {
  if (!(await stat(repo).then((s) => s.isDirectory(), () => false))) throw new ConfigError(`repo ${repo} does not exist`);
  if (!(await isWorkTree(repo))) throw new ConfigError(`repo ${repo} is not a git work tree`);
  try {
    await assertOutsideRepo(state, await topLevel(repo));
  } catch (e) {
    throw new ConfigError((e as Error).message);
  }
}

export async function parseConfig(argv: readonly string[], env: Record<string, string | undefined>): Promise<Config> {
  let flags;
  try {
    flags = parseArgs({
      args: [...argv],
      options: {
        repo: { type: 'string' }, library: { type: 'string' }, host: { type: 'string' }, port: { type: 'string' }, state: { type: 'string' }, uv: { type: 'string' }, web: { type: 'string' }, 'allow-host': { type: 'string', multiple: true },
      },
      strict: true,
    }).values;
  } catch (e) {
    throw new ConfigError((e as Error).message);
  }
  const repoArg = required(flags.repo ?? env.NEO_SERVER_REPO, 'give the hoard clone with --repo or NEO_SERVER_REPO');
  const stateArg = required(flags.state ?? env.NEO_SERVER_STATE, 'give the state folder with --state or NEO_SERVER_STATE');

  const host = bindHost(flags.host ?? env.NEO_SERVER_HOST ?? '127.0.0.1');
  const port = portNumber(flags.port ?? env.NEO_SERVER_PORT ?? '8417');
  const library = libraryName(flags.library ?? env.NEO_SERVER_LIBRARY ?? 'library');
  const repo = path.resolve(repoArg);
  const state = path.resolve(stateArg);
  await checkFolders(repo, state);
  const web = path.resolve(flags.web ?? env.NEO_SERVER_WEB ?? BUILT_WEB);
  const allowHosts = hostNames(flags['allow-host'], env.NEO_SERVER_ALLOW_HOSTS);
  return { repo, library, host, port, state, web, allowHosts, uv: flags.uv ?? env.NEO_SERVER_UV ?? 'uv' };
}
