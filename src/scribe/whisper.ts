// One piece of audio through whisper.cpp's whisper-cli, read back from the JSON it writes.
import { readFile } from 'node:fs/promises';
import type { Span } from './audio.ts';
import type { Config } from './config.ts';
import { timeLimit, type RunProgram } from './exec.ts';
import { Failure } from './failure.ts';
import { discard } from './store.ts';

export interface Segment extends Span { text: string }
export type WhisperSettings = Pick<Config, 'whisper' | 'model' | 'language' | 'threads' | 'hint' | 'vadModel'>;

function argumentsFor(settings: WhisperSettings, wav: string, base: string): string[] {
  const { model, language, threads, hint, vadModel } = settings;
  return [
    '-m', model, '-f', wav, '-l', language, '-oj', '-of', base, '-np',
    ...(threads === null ? [] : ['-t', String(threads)]),
    ...(hint === null ? [] : ['--prompt', hint, '--carry-initial-prompt']),
    ...(vadModel === null ? [] : ['--vad', '-vm', vadModel]),
  ];
}

const unreadable = (why: string) => new Failure('Whisper finished but wrote no result that could be read.', `no result: ${why}`);

/** An offset held inside the piece; one that is not a number takes `otherwise`. */
const inside = (value: unknown, least: number, most: number, otherwise: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(most, Math.max(least, Math.round(value))) : otherwise;

interface Row { offsets?: { from?: unknown; to?: unknown }; text?: unknown }

function segmentOf(row: unknown, length: number): Segment {
  if (typeof row !== 'object' || row === null || typeof (row as Row).text !== 'string') throw unreadable('a segment has no text');
  const { offsets, text } = row as Row;
  const from = inside(offsets?.from, 0, length, 0);
  return { from, to: inside(offsets?.to, from, length, length), text: (text as string).trim() };
}

async function resultIn(file: string): Promise<unknown[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    throw unreadable((e as NodeJS.ErrnoException).code ?? 'it cannot be opened');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // the parser's own message quotes the text, which must not reach the log
    throw unreadable(`${text.length} characters that are not JSON`);
  }
  const rows = (parsed as { transcription?: unknown } | null)?.transcription;
  if (!Array.isArray(rows)) throw unreadable('there is no transcription in it');
  return rows;
}

/** Times are from the start of the piece. */
export async function transcribe(settings: WhisperSettings, wav: string, length: number, run: RunProgram): Promise<Segment[]> {
  const base = wav.replace(/\.wav$/, '');
  const json = `${base}.json`;
  // a result left by a run that was stopped must not pass for this one's
  await discard(json);
  await run(settings.whisper, argumentsFor(settings, wav, base), { timeoutMs: timeLimit(length), discardStdout: true });
  const rows = await resultIn(json);
  return rows.map((row) => segmentOf(row, length)).filter((segment) => segment.text !== '');
}
