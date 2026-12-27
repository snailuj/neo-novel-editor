// What the scribe tests share: a folder of their own and the fake whisper-cli.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger, type Log } from '../../../server/log.ts';
import type { Command } from '../../../src/scribe/config.ts';

export const FAKE_WHISPER: Command = { program: process.execPath, lead: [fileURLToPath(new URL('fake-whisper.ts', import.meta.url))] };

export async function folder(): Promise<{ root: string; drop: string; store: string; model: string; remove: () => Promise<void> }> {
  const root = await mkdtemp(path.join(tmpdir(), 'scribe-'));
  const drop = path.join(root, 'drop');
  const store = path.join(root, 'store');
  await mkdir(drop);
  await mkdir(store);
  const model = path.join(root, 'model.json');
  await writeFile(model, '[]');
  return { root, drop, store, model, remove: () => rm(root, { recursive: true, force: true }) };
}

export const script = (model: string, steps: object[]) => writeFile(model, JSON.stringify(steps));

export async function callsOf(model: string): Promise<{ args: string[]; wav: string; bytes: number; pid: number }[]> {
  if (!existsSync(`${model}.calls`)) return [];
  return (await readFile(`${model}.calls`, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

export function logged(): { lines: string[]; log: Log; events: () => string[] } {
  const lines: string[] = [];
  return { lines, log: createLogger((line) => { lines.push(line); }), events: () => lines.map((line) => JSON.parse(line).msg) };
}

export const sha = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

/** The 44 bytes ahead of `bytes` of 16 kHz mono 16-bit sound, written out here rather than taken from the code under test. */
export function wavHeader(bytes: number, stated = bytes): Buffer {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE((stated + 36) % 2 ** 32, 4);
  head.write('WAVEfmt ', 8, 'latin1');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(16_000, 24);
  head.writeUInt32LE(32_000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36, 'latin1');
  head.writeUInt32LE(stated, 40);
  return head;
}

/** Sound in which each whole second begins with its own number, so that a piece shows where it was cut from. */
export async function stampedWav(file: string, seconds: number, stated?: number): Promise<void> {
  const bytes = Math.round(seconds * 32_000);
  const handle = await open(file, 'w');
  try {
    await handle.write(wavHeader(bytes, stated), 0, 44, 0);
    await handle.truncate(44 + bytes);
    const stamp = Buffer.alloc(4);
    for (let second = 0; second * 32_000 + 4 <= bytes; second += 1) {
      stamp.writeUInt32LE(second);
      await handle.write(stamp, 0, 4, 44 + second * 32_000);
    }
  } finally {
    await handle.close();
  }
}

const FAKE_CLAUDE_FILE = fileURLToPath(new URL('fake-claude.ts', import.meta.url));
/** The fake claude, doing what the script file says. */
export const fakeClaude = (scriptFile: string): Command => ({ program: process.execPath, lead: [FAKE_CLAUDE_FILE, scriptFile] });

export interface Asked {
  args: string[];
  cwd: string;
  stdin: string;
  mark: string | null;
}

export async function askedOf(scriptFile: string): Promise<Asked[]> {
  if (!existsSync(`${scriptFile}.calls`)) return [];
  return (await readFile(`${scriptFile}.calls`, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
