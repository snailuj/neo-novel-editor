// What the scribe tests share: a folder of their own and the fake whisper-cli.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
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

export const hasFfmpeg = () => spawnSync('ffmpeg', ['-version']).status === 0;

/** Runs the real ffmpeg and gives back what it wrote to stdout. */
export function ffmpeg(args: string[], input?: Buffer): Buffer {
  const run = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { input, maxBuffer: 1 << 28 });
  assert.equal(run.status, 0, String(run.stderr));
  return run.stdout;
}

const COLOURS: Record<string, [number, number, number]> = { R: [255, 0, 0], G: [0, 255, 0], B: [0, 0, 255], W: [255, 255, 255] };

/** A picture red, green, blue and white in its quarters, reading from the top left, so that any turn or cut shows. */
export function quadrants(file: string, width: number, height: number): void {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) pixels.set(COLOURS['RGBW'[(y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1)]], (y * width + x) * 3);
  }
  ffmpeg(['-f', 'image2pipe', '-c:v', 'ppm', '-i', '-', '-frames:v', '1', '-q:v', '2', ...(file.endsWith('.webp') ? ['-lossless', '1'] : []), file], Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), pixels]));
}

/** The size of a picture and the colour at each of its corners, as they are stored: no turn is applied. */
export function cornersOf(picture: Buffer): string {
  const png = ffmpeg(['-noautorotate', '-f', 'image2pipe', '-i', '-', '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-pix_fmt', 'rgb24', '-'], picture);
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const raw = ffmpeg(['-noautorotate', '-f', 'image2pipe', '-c:v', 'png', '-i', '-', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], png);
  const at = (x: number, y: number) => {
    const found = raw.subarray((y * width + x) * 3, (y * width + x) * 3 + 3);
    return Object.keys(COLOURS).find((name) => COLOURS[name].every((value, i) => Math.abs(value - found[i]) < 100)) ?? '?';
  };
  return `${width}x${height} ${at(1, 1)}${at(width - 2, 1)}/${at(1, height - 2)}${at(width - 2, height - 2)}`;
}

/** The TIFF block of EXIF that says only how a picture is turned, in either byte order. */
export function exifTurn(orientation: number, big = false): Buffer {
  const block = Buffer.alloc(26);
  block.write(big ? 'MM' : 'II', 0, 'latin1');
  const two = (value: number, at: number) => (big ? block.writeUInt16BE(value, at) : block.writeUInt16LE(value, at));
  const four = (value: number, at: number) => (big ? block.writeUInt32BE(value, at) : block.writeUInt32LE(value, at));
  two(42, 2);
  four(8, 4);
  two(1, 8);
  two(0x0112, 10);
  two(3, 12);
  four(1, 14);
  two(orientation, 18);
  return block;
}

/** The same JPEG with a turn written into it, as a camera does. */
export function turnedJpeg(jpeg: Buffer, orientation: number): Buffer {
  const block = exifTurn(orientation);
  const marker = Buffer.from([0xFF, 0xE1, 0, block.length + 8]);
  return Buffer.concat([jpeg.subarray(0, 2), marker, Buffer.from('Exif\0\0', 'latin1'), block, jpeg.subarray(2)]);
}

export function turnedPng(png: Buffer, orientation: number): Buffer {
  const block = exifTurn(orientation, true);
  const chunk = Buffer.concat([Buffer.alloc(4), Buffer.from('eXIf', 'latin1'), block, Buffer.alloc(4)]);
  chunk.writeUInt32BE(block.length, 0);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  // after the signature and the header chunk, which comes first
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
}

export function turnedWebp(webp: Buffer, width: number, height: number, orientation: number): Buffer {
  const extended = Buffer.alloc(18);
  extended.write('VP8X', 0, 'latin1');
  extended.writeUInt32LE(10, 4);
  extended[8] = 8;
  extended.writeUIntLE(width - 1, 12, 3);
  extended.writeUIntLE(height - 1, 15, 3);
  const block = exifTurn(orientation);
  const exif = Buffer.concat([Buffer.from('EXIF', 'latin1'), Buffer.alloc(4), block]);
  exif.writeUInt32LE(block.length, 4);
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), extended, webp.subarray(12), exif]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}
