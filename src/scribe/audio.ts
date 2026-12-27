// What ffmpeg and ffprobe tell about a recording, and the pieces they cut it into. Every
// time is in milliseconds.
import type { Command } from './config.ts';
import { timeLimit, type RunProgram } from './exec.ts';

export interface Span { from: number; to: number }

const PIECE = 600_000;
/** A silence this far either side of a mark is worth cutting at instead. */
const WINDOW = 60_000;
/** Whisper does badly with a few seconds on their own. */
const SHORTEST_LAST = 30_000;

/** Null when the file states no length. */
export async function probeDuration(ffprobe: Command, file: string, run: RunProgram): Promise<number | null> {
  const { stdout } = await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file], { timeoutMs: timeLimit(0) });
  const ms = Math.round(Number(stdout.trim()) * 1000);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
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

/** The middle of the silence nearest the mark, or the mark itself. */
function cutNear(mark: number, length: number, silences: readonly Span[]): number {
  let cut = mark;
  let off = Infinity;
  for (const { from, to } of silences) {
    const middle = Math.round((from + to) / 2);
    const distance = Math.abs(middle - mark);
    if (distance <= WINDOW && distance < off && middle < length) {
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

export async function extractPiece(ffmpeg: Command, file: string, piece: Span, out: string, run: RunProgram): Promise<void> {
  const seconds = (ms: number) => (ms / 1000).toFixed(3);
  const length = piece.to - piece.from;
  await run(ffmpeg, [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-ss', seconds(piece.from), '-t', seconds(length), '-i', file,
    '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', out,
  ], { timeoutMs: timeLimit(length) });
}
