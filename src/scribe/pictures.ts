// What ffmpeg makes of a photo: an upright JPEG, a small copy of it, and one JPEG for
// each written page. None carries anything the camera wrote down beside the picture.
import { readFile } from 'node:fs/promises';
import type { Command } from './config.ts';
import { ProgramError, timeLimit, type RunProgram } from './exec.ts';
import { Failure } from './failure.ts';

/** How far a picture is turned, clockwise. */
export type Turn = 0 | 90 | 180 | 270;
/** Part of a picture, in fractions of its width and height from the top left. */
export interface Box { left: number; top: number; right: number; bottom: number }

export interface Layout { turn: Turn; pages: Box[] }

const MOST_PAGES = 6;
const SMALLEST_BOX = 0.05;

const fraction = (value: unknown) => typeof value === 'number' && value >= 0 && value <= 1;

function isBox(value: unknown): value is Box {
  const box = value as Box | null;
  return box !== null && typeof box === 'object' && [box.left, box.top, box.right, box.bottom].every(fraction)
    && box.right > box.left && box.bottom > box.top && (box.right - box.left) * (box.bottom - box.top) >= SMALLEST_BOX;
}

export const isTurn = (value: unknown): value is Turn => [0, 90, 180, 270].includes(value as number);

/** Whether boxes can be gone by: not inside out, past an edge, tiny or too many. */
export const isPages = (value: unknown): value is Box[] =>
  Array.isArray(value) && value.length >= 1 && value.length <= MOST_PAGES && value.every(isBox);

export function isLayout(value: unknown): value is Layout {
  const { turn, pages } = (value ?? {}) as Partial<Layout>;
  return isTurn(turn) && isPages(pages);
}

/** The longest edge of the upright picture and of a page, and of the copy the pages are found on. */
const LARGEST = 2576;
const SMALL = 1000;
const SPARE = 0.02;
const HEIF = ['heic', 'heif'];

// The turn is read here rather than left to ffmpeg: 6.1 turns a JPEG by its EXIF and not a
// PNG or a WebP, and later ones turn all three.

/** The orientation a TIFF block of EXIF gives, from 1 to 8, or 1 when it gives none. */
function orientationIn(tiff: Buffer): number {
  const big = tiff.toString('latin1', 0, 2) === 'MM';
  const two = (at: number) => (at + 2 > tiff.length ? 0 : big ? tiff.readUInt16BE(at) : tiff.readUInt16LE(at));
  const four = (at: number) => (at + 4 > tiff.length ? 0 : big ? tiff.readUInt32BE(at) : tiff.readUInt32LE(at));
  const table = four(4);
  for (let i = 0; i < two(table); i += 1) {
    const entry = table + 2 + i * 12;
    if (two(entry) !== 0x0112) continue;
    const found = two(entry + 8);
    return found >= 1 && found <= 8 ? found : 1;
  }
  return 1;
}

const unwrapped = (block: Buffer) => (block.toString('latin1', 0, 6) === 'Exif\0\0' ? block.subarray(6) : block);

function exifOfJpeg(bytes: Buffer): Buffer | null {
  let at = 2;
  // the EXIF segment comes before the scan, where the picture itself begins
  while (at + 4 <= bytes.length && bytes[at] === 0xFF && bytes[at + 1] !== 0xDA) {
    const end = at + 2 + bytes.readUInt16BE(at + 2);
    const body = bytes.subarray(at + 4, end);
    if (bytes[at + 1] === 0xE1 && body.toString('latin1', 0, 6) === 'Exif\0\0') return unwrapped(body);
    at = end;
  }
  return null;
}

function exifOfPng(bytes: Buffer): Buffer | null {
  for (let at = 8; at + 8 <= bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    if (bytes.toString('latin1', at + 4, at + 8) === 'eXIf') return bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at));
  }
  return null;
}

function exifOfWebp(bytes: Buffer): Buffer | null {
  for (let at = 12, size = 0; at + 8 <= bytes.length; at += 8 + size + (size % 2)) {
    size = bytes.readUInt32LE(at + 4);
    if (bytes.toString('latin1', at, at + 4) === 'EXIF') return unwrapped(bytes.subarray(at + 8, at + 8 + size));
  }
  return null;
}

/** Of a JPEG, PNG or WebP. */
export function orientationOf(bytes: Buffer): number {
  const block = bytes[0] === 0xFF ? exifOfJpeg(bytes)
    : bytes.toString('latin1', 1, 4) === 'PNG' ? exifOfPng(bytes)
      : bytes.toString('latin1', 8, 12) === 'WEBP' ? exifOfWebp(bytes) : null;
  return block ? orientationIn(block) : 1;
}

const UNDO: Record<number, string> = { 2: 'hflip', 3: 'hflip,vflip', 4: 'vflip', 5: 'transpose=cclock_flip', 6: 'transpose=clock', 7: 'transpose=clock_flip', 8: 'transpose=cclock' };
const TURN: Record<Turn, string | null> = { 0: null, 90: 'transpose=clock', 180: 'hflip,vflip', 270: 'transpose=cclock' };

const fitted = (edge: number) => `scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease`;

/** A JPEG of the first picture in `input`, and what ffmpeg reported. `before` goes ahead of the input. */
async function jpegOf(ffmpeg: Command, input: string, out: string, run: RunProgram, before: string[], filters: string[]): Promise<string> {
  const { stderr } = await run(ffmpeg, [
    '-hide_banner', '-nostdin', '-nostats', '-loglevel', 'level+info', '-y', ...before, '-i', input, '-frames:v', '1',
    ...(filters.length ? ['-vf', filters.join(',')] : []),
    '-q:v', '2', '-map_metadata', '-1', '-f', 'mjpeg', out,
  ], { timeoutMs: timeLimit(0) });
  return stderr;
}

/** As the file's own pixels lie: ffmpeg is told to turn nothing. */
const asStored = (ffmpeg: Command, input: string, out: string, run: RunProgram, filters: string[]) =>
  jpegOf(ffmpeg, input, out, run, ['-noautorotate'], filters);

const UNREADABLE = 'The photo could not be read, so it may be damaged or something else.';
const UNREADABLE_HEIC = 'This HEIC photo could not be read here. Send it as a JPG.';
const UNWRITTEN = 'The picture could not be saved in the store. The disk may be full.';

/** A HEIC's turn is part of the file rather than EXIF, so ffmpeg applies it, and its tiles are joined before anything else is asked. */
async function fromHeif(ffmpeg: Command, original: string, out: string, run: RunProgram): Promise<void> {
  const whole = `${out}.whole.jpg`;
  const said = await jpegOf(ffmpeg, original, whole, run, [], []);
  if (said.includes('Tile Grid') && !said.includes('xstack')) throw new Failure(UNREADABLE_HEIC, 'ffmpeg did not join the tiles of a HEIC');
  await asStored(ffmpeg, whole, out, run, [fitted(LARGEST)]);
}

/** The kept photo, with the camera's turn undone and at most 2576 px on its long edge. */
export async function upright(ffmpeg: Command, original: string, ext: string, out: string, run: RunProgram): Promise<void> {
  try {
    if (HEIF.includes(ext)) await fromHeif(ffmpeg, original, out, run);
    else {
      const undo = UNDO[orientationOf(await readFile(original))];
      await asStored(ffmpeg, original, out, run, [...(undo ? [undo] : []), fitted(LARGEST)]);
    }
  } catch (e) {
    if (!(e instanceof ProgramError) || e.fault !== 'failed') throw e;
    // what ffmpeg says may quote the file's own title or notes, so only its code is kept
    const detail = `ffmpeg exited with code ${e.code}`;
    if (e.said.includes('No space left on device')) throw new Failure(UNWRITTEN, detail);
    throw new Failure(HEIF.includes(ext) ? UNREADABLE_HEIC : UNREADABLE, detail);
  }
}

const turning = (turn: Turn) => (TURN[turn] ? [TURN[turn]] : []);

/** A copy of the picture, turned, small enough to find the pages on. */
export async function shrink(ffmpeg: Command, source: string, turn: Turn, out: string, run: RunProgram): Promise<void> {
  await asStored(ffmpeg, source, out, run, [...turning(turn), fitted(SMALL)]);
}

const TILE = 800;
const GAP = 20;
/** The turns on a sheet, in reading order. */
export const SHEET: Turn[] = [0, 90, 180, 270];

/** The picture in all four turns, two by two on white. */
export async function fourTurns(ffmpeg: Command, source: string, out: string, run: RunProgram): Promise<void> {
  const tiles = SHEET.map((turn) => `[in${turn}]${[...turning(turn), fitted(TILE), `pad=${TILE}:${TILE}:(ow-iw)/2:(oh-ih)/2:white`].join(',')}[out${turn}]`);
  const far = TILE + GAP;
  await asStored(ffmpeg, source, out, run, [[
    `split=4${SHEET.map((turn) => `[in${turn}]`).join('')}`, ...tiles,
    `${SHEET.map((turn) => `[out${turn}]`).join('')}xstack=inputs=4:layout=0_0|${far}_0|0_${far}|${far}_${far}:fill=white`,
  ].join(';')]);
}

/** One page of the upright picture: turned, then cut with a little spare. */
export async function cutPage(ffmpeg: Command, source: string, turn: Turn, { left, top, right, bottom }: Box, out: string, run: RunProgram): Promise<void> {
  const [x, y] = [Math.max(0, left - SPARE), Math.max(0, top - SPARE)];
  const [width, height] = [Math.min(1, right + SPARE) - x, Math.min(1, bottom + SPARE) - y];
  const part = (fraction: number) => fraction.toFixed(4);
  const crop = `crop=w=iw*${part(width)}:h=ih*${part(height)}:x=iw*${part(x)}:y=ih*${part(y)}`;
  await asStored(ffmpeg, source, out, run, [...turning(turn), crop, fitted(LARGEST)]);
}
