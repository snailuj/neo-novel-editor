// What ffmpeg makes of a recording: one WAV that everything after it works from, the
// silences in that, and the pieces cut from it. Every time is in milliseconds.
import { open, type FileHandle } from 'node:fs/promises';
import { renameRetrying } from '../../server/durable.ts';
import type { Command } from './config.ts';
import { ProgramError, TAIL, timeLimit, type Outcome, type RunProgram } from './exec.ts';
import { Failure } from './failure.ts';
import { discard } from './store.ts';

export interface Span { from: number; to: number }
/** Where the samples of a WAV are. */
export interface Wav { dataAt: number; bytes: number }
/** A recording that could be read only in part, and the length it was said to have, if it said. */
export interface Damage { stated: number | null }
export interface Decoded { length: number; damage: Damage | null }

const PIECE = 600_000;
/** A silence this far either side of a mark is worth cutting at instead. */
const WINDOW = 60_000;
/** Whisper does badly with a few seconds on their own. */
const SHORTEST_LAST = 30_000;
/** 16 kHz mono 16-bit sound, which is what whisper-cli hears. */
const RATE = 16_000;
const BYTES_PER_MS = (RATE * 2) / 1000;

async function chunkAfter(handle: FileHandle, at: number): Promise<{ id: string; size: number } | null> {
  const { bytesRead, buffer } = await handle.read(Buffer.alloc(8), 0, 8, at);
  return bytesRead < 8 ? null : { id: buffer.toString('latin1', 0, 4), size: buffer.readUInt32LE(4) };
}

interface Data {
  large: boolean;
  dataAt: number;
  /** The bytes of sound the header states. */
  stated: number;
  /** The bytes there are after the header. */
  there: number;
  bytesPerSecond: number;
}

/** What the header of a WAV says, or null for a file that is not there or not a WAV. */
async function dataOf(file: string): Promise<Data | null> {
  let handle: FileHandle;
  try {
    handle = await open(file, 'r');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  try {
    const riff = await chunkAfter(handle, 0);
    if (riff?.id !== 'RIFF' && riff?.id !== 'RF64') return null;
    let at = 12;
    let bytesPerSecond = 0;
    let chunk = await chunkAfter(handle, at);
    while (chunk && chunk.id !== 'data') {
      if (chunk.id === 'fmt ') bytesPerSecond = (await handle.read(Buffer.alloc(4), 0, 4, at + 16)).buffer.readUInt32LE();
      at += 8 + chunk.size + (chunk.size % 2);
      chunk = await chunkAfter(handle, at);
    }
    if (!chunk) return null;
    return { large: riff.id === 'RF64', dataAt: at + 8, stated: chunk.size, there: (await handle.stat()).size - at - 8, bytesPerSecond };
  } finally {
    await handle.close();
  }
}

/** Null for a file that is not there, or that its writer never finished. */
export async function readWav(file: string): Promise<Wav | null> {
  const data = await dataOf(file);
  if (!data) return null;
  const { large, dataAt, stated, there } = data;
  // ffmpeg changes the mark to RF64 as it finishes a file over 4 GB, whose size does not fit the field
  if (large) return { dataAt, bytes: there };
  return stated > there || (stated === 0 && there > 0) ? null : { dataAt, bytes: stated };
}

/** What programs put in the header while they do not know the length: nothing, or about the most that fits. */
const isPlaceholder = (stated: number) => stated === 0 || (stated >= 0x7FFFF000 && stated <= 0x80000000) || stated >= 0xFFFFF000;
/** Rounding, and a last block that is not full. */
const SLACK_MS = 100;

/**
 * Whether a recording is a WAV that was never told its length, and all it holds came out.
 * ffmpeg calls the end of every such file corrupt, because it expects more.
 */
async function isWholeUnstated(original: string, length: number): Promise<boolean> {
  const data = await dataOf(original);
  if (!data || data.large || !isPlaceholder(data.stated) || data.bytesPerSecond === 0) return false;
  return length >= (data.there / data.bytesPerSecond) * 1000 - SLACK_MS;
}

const NO_SOUND = 'There is no sound in it.';
const UNREADABLE = 'It could not be read as a recording, so it may be damaged or something else.';
const UNWRITTEN = 'The sound taken from it could not be saved in the store. The disk may be full.';

/** Decoding is far faster than listening, but the length is not known yet: ten minutes, or longer for a large file. */
const decodeLimit = (bytes: number) => Math.max(10 * 60_000, bytes / 50);
/** ffmpeg's own exit code for being told to stop, after which its file looks finished. */
const TOLD_TO_STOP = 255;

/** The lines that report a fault. The others may hold what the recording says of itself, such as its title. */
const faultsIn = (said: string) => said.split(/\r?\n/).filter((line) => /^(\[[^\]]* @ [^\]]*\] )*(\[(error|fatal|panic)\]|\[warning\].*corrupt)/.test(line)).join('\n');

/**
 * Whether anything went wrong with the sound. The pictures of a video are left out: their
 * decoder speaks only while ffmpeg first looks the file over, and what a decoder says of
 * the sound then, it says again when the sound is decoded.
 */
function isFaulty(said: string): boolean {
  const mapping = said.search(/^\[info\] Stream mapping:/m);
  if (mapping < 0) return faultsIn(said) !== '';
  const format = /^\[info\] Input #0, (.+), from /m.exec(said)?.[1];
  const sound = /^\[info\] +Stream #0:(\d+) -> #0:0 /m.exec(said.slice(mapping))?.[1];
  const early = faultsIn(said.slice(0, mapping)).split('\n').filter((line) => /^\[(error|fatal|panic)\]/.test(line) || line.startsWith(`[${format} @ `) || line.startsWith('[in#'));
  return [...early, ...faultsIn(said.slice(mapping)).split('\n')].some((line) => {
    const stream = /\bstream (?:= )?(\d+)/.exec(line)?.[1];
    return line !== '' && (stream === undefined || sound === undefined || stream === sound);
  });
}

/** The length the file claims, unless ffmpeg only guessed it. */
function statedLength(said: string): number | null {
  const [, h, m, s] = /^\[info\] +Duration: (\d+):(\d+):([\d.]+)/m.exec(said) ?? [];
  return s === undefined || said.includes('Estimating duration') ? null : Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000);
}

/** Ends well, with what ffmpeg said, also when ffmpeg itself gave up part way through the recording. */
async function ranOut(run: Promise<Outcome>): Promise<{ said: string; error: ProgramError | null }> {
  try {
    return { said: (await run).stderr, error: null };
  } catch (e) {
    if (!(e instanceof ProgramError) || e.fault !== 'failed') throw e;
    const error = new ProgramError('failed', e.program, `exited with code ${e.code}`, e.code, faultsIn(e.said).slice(-TAIL));
    if (e.code === null || e.code === TOLD_TO_STOP) throw error;
    return { said: e.said, error };
  }
}

/** What there is of the sound, or a Failure saying why there is none to use. */
async function soundIn(part: string, said: string, error: ProgramError | null): Promise<Wav> {
  const detail = error?.message ?? 'ffmpeg wrote no sound';
  if (/No space left on device|Error (writing|muxing)/.test(said)) throw new Failure(UNWRITTEN, detail);
  const wav = await readWav(part);
  if (wav && wav.bytes > 0) return wav;
  throw new Failure(!error || said.includes('does not contain any stream') ? NO_SOUND : UNREADABLE, detail);
}

/** Turns a recording of `size` bytes into the WAV `out`, which exists only once it is whole. */
export async function decode(ffmpeg: Command, original: string, out: string, size: number, run: RunProgram): Promise<Decoded> {
  const part = `${out}.part`;
  try {
    const { said, error } = await ranOut(run(ffmpeg, [
      '-hide_banner', '-nostdin', '-nostats', '-loglevel', 'level+info', '-y', '-i', original,
      '-vn', '-sn', '-dn', '-map_metadata', '-1', '-ac', '1', '-ar', String(RATE), '-c:a', 'pcm_s16le', '-rf64', 'auto', '-f', 'wav', part,
    ], { timeoutMs: decodeLimit(size) }));
    const wav = await soundIn(part, said, error);
    const handle = await open(part, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameRetrying(part, out);
    const length = Math.ceil(wav.bytes / BYTES_PER_MS);
    const damaged = error !== null || (isFaulty(said) && !await isWholeUnstated(original, length));
    return { length, damage: damaged ? { stated: statedLength(said) } : null };
  } finally {
    await discard(part);
  }
}

export async function findSilences(ffmpeg: Command, file: string, length: number, run: RunProgram): Promise<Span[]> {
  const { stderr } = await run(ffmpeg, ['-hide_banner', '-nostdin', '-nostats', '-i', file, '-vn', '-af', 'silencedetect=noise=-35dB:d=0.5', '-f', 'null', '-'], { timeoutMs: timeLimit(length) });
  const found: Span[] = [];
  let open: number | null = null;
  for (const [, edge, at] of stderr.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const ms = Math.min(length, Math.max(0, Math.round(Number(at) * 1000)));
    if (edge === 'start') open = ms;
    else if (open !== null) {
      found.push({ from: open, to: ms });
      open = null;
    }
  }
  if (open !== null) found.push({ from: open, to: length });
  return found;
}

/** The middle of what lies near the mark of the nearest silence, or the mark itself. */
function cutNear(mark: number, length: number, silences: readonly Span[]): number {
  let cut = mark;
  let off = Infinity;
  for (const silence of silences) {
    const from = Math.max(silence.from, mark - WINDOW);
    const to = Math.min(silence.to, mark + WINDOW);
    const middle = Math.round((from + to) / 2);
    const distance = Math.abs(middle - mark);
    if (from < to && distance < off && middle < length) {
      cut = middle;
      off = distance;
    }
  }
  return cut;
}

export function planCuts(length: number, silences: readonly Span[]): Span[] {
  const pieces: Span[] = [];
  let from = 0;
  while (length - from > PIECE) {
    const to = cutNear(from + PIECE, length, silences);
    if (to >= length) break;
    pieces.push({ from, to });
    from = to;
  }
  if (pieces.length > 0 && length - from < SHORTEST_LAST) pieces[pieces.length - 1].to = length;
  else pieces.push({ from, to: length });
  return pieces;
}

/** Only a recording that needs a cut is worth reading through for silences. */
export const needsCuts = (length: number) => length > PIECE;

function header(bytes: number): Buffer {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(36 + bytes, 4);
  head.write('WAVEfmt ', 8, 'latin1');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // one channel
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36, 'latin1');
  head.writeUInt32LE(bytes, 40);
  return head;
}

/** Copies the samples of one piece into a WAV of its own, and says how many bytes; for none it writes no file. */
export async function cutPiece(file: string, { dataAt, bytes }: Wav, piece: Span, out: string): Promise<number> {
  const from = piece.from * BYTES_PER_MS;
  const wanted = Math.min(piece.to * BYTES_PER_MS, bytes) - from;
  if (wanted <= 0) return 0;
  const sound = Buffer.alloc(wanted);
  const source = await open(file, 'r');
  try {
    let got = 0;
    while (got < wanted) {
      const { bytesRead } = await source.read(sound, got, wanted - got, dataAt + from + got);
      if (bytesRead === 0) throw new Error('the decoded sound ends too soon');
      got += bytesRead;
    }
  } finally {
    await source.close();
  }
  const target = await open(out, 'w');
  try {
    await target.writeFile(Buffer.concat([header(wanted), sound]));
  } finally {
    await target.close();
  }
  return wanted;
}
