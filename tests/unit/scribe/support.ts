// What the scribe tests share: a folder of their own and the fake whisper-cli.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
