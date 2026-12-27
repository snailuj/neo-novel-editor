// A reader turns one kept original into its text. Recordings are the only kind for now.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Log } from '../../server/log.ts';
import { extractPiece, findSilences, needsCuts, planCuts, probeDuration, type Span } from './audio.ts';
import type { Config } from './config.ts';
import { ProgramError, type RunProgram } from './exec.ts';
import { Failure } from './failure.ts';
import { compose } from './result.ts';
import { discard, shortId, type Item } from './store.ts';
import { transcribe } from './whisper.ts';

/** One item of the store, as a reader is handed it. */
export interface Kept {
  item: Item;
  /** The dropped file name the text is to be known by. */
  name: string;
  original: string;
  /** The only folder a reader may make and delete files in. */
  work: string;
}

export interface Context {
  config: Config;
  run: RunProgram;
  log: Log;
  signal: AbortSignal;
  /** Saves the item, so that a restart goes on from here. */
  save: () => Promise<void>;
}

export interface Reader {
  suffixes: readonly string[];
  read: (kept: Kept, context: Context) => Promise<string>;
}

const NO_LENGTH = 'No length could be read from it, so it may be damaged or not a recording.';

async function lengthOf({ item, original }: Kept, { config, run, log, save }: Context): Promise<number> {
  if (item.duration !== null) return item.duration;
  let length: number | null;
  try {
    length = await probeDuration(config.ffprobe, original, run);
  } catch (e) {
    if (e instanceof ProgramError && e.fault === 'failed') throw new Failure(NO_LENGTH, e.message);
    throw e;
  }
  if (length === null) throw new Failure(NO_LENGTH, 'ffprobe stated no duration');
  item.duration = length;
  await save();
  log('info', 'item.duration', { id: shortId(item.sha256), ms: length });
  return length;
}

/** Saved before the first piece runs; a restart uses the saved one whatever ffmpeg would say now. */
async function planOf(kept: Kept, context: Context, length: number): Promise<Span[]> {
  const { item, original } = kept;
  const { config, run, log, save } = context;
  if (item.plan) return item.plan;
  const started = Date.now();
  const silences = needsCuts(length) ? await findSilences(config.ffmpeg, original, length, run) : [];
  item.plan = planCuts(length, silences);
  await save();
  log('info', 'item.planned', { id: shortId(item.sha256), pieces: item.plan.length, silences: silences.length, ms: Date.now() - started });
  return item.plan;
}

async function pieceOf({ item, original, work }: Kept, { config, run, log, save }: Context, plan: readonly Span[]): Promise<void> {
  const index = item.finished.length;
  const piece = plan[index];
  const base = path.join(work, `piece-${index}`);
  const started = Date.now();
  await mkdir(work, { recursive: true });
  try {
    await extractPiece(config.ffmpeg, original, piece, `${base}.wav`, run);
    const heard = await transcribe(config, `${base}.wav`, piece.to - piece.from, run);
    item.finished.push(heard.map(({ from, to, text }) => ({ from: from + piece.from, to: to + piece.from, text })));
    await save();
    log('info', 'piece.done', { id: shortId(item.sha256), piece: index + 1, of: plan.length, audioMs: piece.to - piece.from, segments: heard.length, ms: Date.now() - started });
  } finally {
    await discard(`${base}.wav`);
    await discard(`${base}.json`);
  }
}

export const audioReader: Reader = {
  suffixes: ['m4a', 'mp3', 'wav', 'ogg', 'opus', 'aac', 'flac', 'amr', '3gp', 'mp4', 'mov', 'webm'],
  async read(kept, context) {
    // every program run from here on stops at shutdown
    const stoppable: Context = { ...context, run: (command, args, options) => context.run(command, args, { ...options, signal: context.signal }) };
    const length = await lengthOf(kept, stoppable);
    const plan = await planOf(kept, stoppable, length);
    while (kept.item.finished.length < plan.length) await pieceOf(kept, stoppable, plan);
    const { name, item } = kept;
    return compose({ name, length, modified: item.modified, segments: item.finished.flat() });
  },
};
