// Scribe's settings from its flags. A wrong one is refused at the start, before any
// recording is touched, so that a setup mistake never counts against a recording.
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { Log } from '../../server/log.ts';
import { logText } from './failure.ts';

/** A program and the arguments that always lead. Only tests lead with any, to run a script with node. */
export interface Command { program: string; lead: readonly string[] }

export interface Config {
  drop: string;
  store: string;
  model: string;
  whisper: Command;
  ffmpeg: Command;
  /** Null leaves photos alone. */
  claude: Command | null;
  claudeModel: string;
  /** Names and words Whisper should expect. */
  hint: string | null;
  language: string;
  /** Null leaves the number to whisper-cli. */
  threads: number | null;
  vadModel: string | null;
  everySeconds: number;
  once: boolean;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function flagsOf(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: {
        drop: { type: 'string' }, store: { type: 'string' }, model: { type: 'string' },
        whisper: { type: 'string' }, ffmpeg: { type: 'string' }, claude: { type: 'string' }, 'claude-model': { type: 'string' },
        'hint-file': { type: 'string' }, language: { type: 'string' }, threads: { type: 'string' },
        'vad-model': { type: 'string' }, every: { type: 'string' }, once: { type: 'boolean' },
      },
      strict: true,
    }).values;
  } catch (e) {
    throw new ConfigError((e as Error).message);
  }
}

function positive(flag: string, text: string): number {
  const n = Number(text);
  if (!/^\d+$/.test(text) || n < 1 || !Number.isSafeInteger(n)) throw new ConfigError(`${flag} must be a whole number, 1 or more, not ${JSON.stringify(text)}`);
  return n;
}

async function existing(flag: string, value: string, kind: 'folder' | 'file'): Promise<string> {
  const resolved = path.resolve(value);
  const found = await stat(resolved).then((s) => (kind === 'folder' ? s.isDirectory() : s.isFile()), () => false);
  if (!found) throw new ConfigError(`${flag} ${value} is not a ${kind} that exists`);
  return resolved;
}

async function needed(flag: string, value: string | undefined, kind: 'folder' | 'file'): Promise<string> {
  if (!value) throw new ConfigError(`give ${flag}`);
  return existing(flag, value, kind);
}

/** A bare name is looked up on PATH when the program is run; anything with a folder in it must be there now. */
async function command(flag: string, value: string | undefined, name: string): Promise<Command> {
  const given = value ?? name;
  const bare = path.basename(given) === given;
  return { program: bare ? given : await existing(flag, given, 'file'), lead: [] };
}

const within = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/** Some sync programs' drives cannot tell a real path. The path given still works there. */
async function realOr(flag: string, given: string, log: Log): Promise<string> {
  try {
    return await realpath(given);
  } catch (e) {
    log('warn', `${flag}.no-real-path`, { error: logText(e) });
    return given;
  }
}

async function apart(drop: string, store: string, log: Log): Promise<void> {
  const a = await realOr('drop', drop, log);
  const b = await realOr('store', store, log);
  // where only one has a real path, the two paths as given are the ones that compare
  if ([[a, b], [drop, store]].some(([one, two]) => within(one, two) || within(two, one))) throw new ConfigError('--drop and --store must not be one folder, nor one inside the other');
}

async function hintFrom(file: string | undefined): Promise<string | null> {
  if (file === undefined) return null;
  const text = await readFile(await existing('--hint-file', file, 'file'), 'utf8');
  return text.split(/\s+/).filter(Boolean).join(' ') || null;
}

export async function parseConfig(argv: readonly string[], log: Log): Promise<Config> {
  const flags = flagsOf(argv);
  const drop = await needed('--drop', flags.drop, 'folder');
  const store = await needed('--store', flags.store, 'folder');
  await apart(drop, store, log);
  const vad = flags['vad-model'];
  return {
    drop,
    store,
    model: await needed('--model', flags.model, 'file'),
    whisper: await command('--whisper', flags.whisper, 'whisper-cli'),
    ffmpeg: await command('--ffmpeg', flags.ffmpeg, 'ffmpeg'),
    claude: flags.claude === undefined ? null : await command('--claude', flags.claude, 'claude'),
    claudeModel: flags['claude-model'] ?? 'sonnet',
    hint: await hintFrom(flags['hint-file']),
    language: flags.language ?? 'en',
    threads: flags.threads === undefined ? null : positive('--threads', flags.threads),
    vadModel: vad === undefined ? null : await existing('--vad-model', vad, 'file'),
    everySeconds: positive('--every', flags.every ?? '60'),
    once: flags.once ?? false,
  };
}
