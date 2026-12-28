// A reader turns one kept original into its text. The one for recordings is here, and the
// one for photos is in photo.ts.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Log } from '../../server/log.ts';
import { cutPiece, decode, findSilences, needsCuts, planCuts, readWav, type Span, type Wav } from './audio.ts';
import type { Config } from './config.ts';
import type { RunProgram } from './exec.ts';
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

/** The parts of an item that an answer from claude changes. */
export type Answered = Pick<Item, 'photo' | 'asked' | 'tries' | 'waiting'>;

export interface Context {
  config: Config;
  run: RunProgram;
  log: Log;
  signal: AbortSignal;
  /** Saves the item, so that a restart goes on from here. */
  save: () => Promise<void>;
  /** Saves what claude answered. Paid for, it is held in memory where it cannot be saved, and only the saving is tried again. */
  bank: (answered: Answered) => Promise<void>;
  /** Claude has answered, so it can be reached again. */
  answered: () => void;
}

export interface Reader {
  suffixes: readonly string[];
  /** Whether the settings let it be used. Without this it always may. */
  usable?: (config: Config) => boolean;
  /** Whether the item's next step is a question for claude, which can be out of reach for a time. */
  asksClaude?: (item: Item) => boolean;
  read: (kept: Kept, context: Context) => Promise<string>;
}

interface Sound { file: string; wav: Wav; length: number }

/** The one WAV everything after works from. It stays in the work folder until the recording is done or has failed. */
async function soundOf({ item, original, work }: Kept, { config, run, log, save }: Context): Promise<Sound> {
  const file = path.join(work, 'decoded.wav');
  // without a saved length the decoding was cut off before what it found was recorded
  const there = item.duration === null ? null : await readWav(file);
  if (there) return { file, wav: there, length: item.duration! };
  const started = Date.now();
  await mkdir(work, { recursive: true });
  const { length, damage } = await decode(config.ffmpeg, original, file, item.size, run);
  if (item.duration === null) {
    Object.assign(item, { duration: length, damage });
    await save();
  }
  log(damage ? 'warn' : 'info', 'item.decoded', { id: shortId(item.sha256), audioMs: length, damaged: damage !== null, ms: Date.now() - started });
  return { file, wav: (await readWav(file))!, length: item.duration! };
}

/** Saved before the first piece runs; a restart uses the saved one whatever ffmpeg would say now. */
async function planOf({ item }: Kept, { config, run, log, save }: Context, { file, length }: Sound): Promise<Span[]> {
  if (item.plan) return item.plan;
  const started = Date.now();
  const silences = needsCuts(length) ? await findSilences(config.ffmpeg, file, length, run) : [];
  item.plan = planCuts(length, silences);
  await save();
  log('info', 'item.planned', { id: shortId(item.sha256), pieces: item.plan.length, silences: silences.length, ms: Date.now() - started });
  return item.plan;
}

async function pieceOf({ item, work }: Kept, { config, run, log, save }: Context, { file, wav }: Sound, plan: readonly Span[]): Promise<void> {
  const index = item.finished.length;
  const piece = plan[index];
  const base = path.join(work, `piece-${index}`);
  const started = Date.now();
  try {
    const bytes = await cutPiece(file, wav, piece, `${base}.wav`);
    const heard = bytes === 0 ? [] : await transcribe(config, `${base}.wav`, piece.to - piece.from, run);
    item.finished.push(heard.map(({ from, to, text }) => ({ from: from + piece.from, to: to + piece.from, text })));
    // three failures over a day of pieces are not three of one piece
    item.tries = 0;
    await save();
    log('info', 'piece.done', { id: shortId(item.sha256), piece: index + 1, of: plan.length, audioMs: piece.to - piece.from, bytes, segments: heard.length, ms: Date.now() - started });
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
    const { name, item } = kept;
    if (item.plan === null || item.finished.length < item.plan.length) {
      const sound = await soundOf(kept, stoppable);
      const plan = await planOf(kept, stoppable, sound);
      while (item.finished.length < plan.length) await pieceOf(kept, stoppable, sound, plan);
    }
    return compose({ name, length: item.duration!, damage: item.damage, modified: item.modified, segments: item.finished.flat() });
  },
};
