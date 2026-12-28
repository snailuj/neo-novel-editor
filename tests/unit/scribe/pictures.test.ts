import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { ProgramError, runProgram, type RunProgram } from '../../../src/scribe/exec.ts';
import { Failure } from '../../../src/scribe/failure.ts';
import { cutPage, orientationOf, shrink, upright } from '../../../src/scribe/pictures.ts';
import { cornersOf, exifTurn, folder, hasFfmpeg, quadrants, turnedJpeg, turnedPng, turnedWebp } from './support.ts';

const FFMPEG = { program: 'ffmpeg', lead: [] };
const skip = { skip: !hasFfmpeg() && 'ffmpeg is not installed here' };

let dirs: Awaited<ReturnType<typeof folder>>;
let work: string;
beforeEach(async () => {
  dirs = await folder();
  work = path.join(dirs.store, 'work');
  await mkdir(work);
});
afterEach(() => dirs.remove());

const at = (name: string) => path.join(dirs.root, name);
const start = Buffer.from([0xFF, 0xD8]);
const scan = Buffer.from([0xFF, 0xDA, 0, 2, 1, 2, 3]);

test('the turn is read from a JPEG, a PNG and a WebP in either byte order', () => {
  // the signature, then a header chunk of 13 bytes
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.alloc(17)]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8L'), Buffer.from([3, 0, 0, 0, 1, 2, 3, 0])]);
  assert.equal(orientationOf(turnedJpeg(Buffer.concat([start, scan]), 6)), 6);
  assert.equal(orientationOf(turnedPng(png, 8)), 8);
  assert.equal(orientationOf(turnedWebp(webp, 40, 20, 3)), 3);
  const wrapped = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exifTurn(5, true)]);
  const chunk = Buffer.concat([Buffer.from('EXIF'), Buffer.alloc(4), wrapped]);
  chunk.writeUInt32LE(wrapped.length, 4);
  assert.equal(orientationOf(Buffer.concat([webp, chunk])), 5, 'some writers leave the JPEG mark on it');
});

test('a picture that says nothing, says nonsense or is cut short is taken as upright', () => {
  const turned = turnedJpeg(Buffer.concat([start, scan]), 6);
  assert.equal(orientationOf(Buffer.concat([start, scan])), 1);
  assert.equal(orientationOf(turnedJpeg(Buffer.concat([start, scan]), 9)), 1);
  for (let length = 0; length < 30; length += 1) assert.equal(orientationOf(turned.subarray(0, length)), 1, `cut at ${length}`);
  assert.equal(orientationOf(Buffer.from('not a picture at all')), 1);
});

const uprightOf = async (name: string, ext: string, run: RunProgram = runProgram) => {
  const out = path.join(work, 'upright.jpg');
  await upright(FFMPEG, at(name), ext, out, run);
  return readFile(out);
};

// the picture as stored is red, green / blue, white, twice as wide as it is high
const SHOWN = ['64x32 RG/BW', '64x32 GR/WB', '64x32 WB/GR', '64x32 BW/RG', '32x64 RB/GW', '32x64 BR/WG', '32x64 WG/BR', '32x64 GW/RB'];

test('every EXIF turn of a JPEG is undone, whatever this ffmpeg would do by itself', skip, async () => {
  quadrants(at('plain.jpg'), 64, 32);
  const plain = await readFile(at('plain.jpg'));
  for (const [i, expected] of SHOWN.entries()) {
    await writeFile(at('memo.jpg'), turnedJpeg(plain, i + 1));
    const made = await uprightOf('memo.jpg', 'jpg');
    assert.equal(cornersOf(made), expected, `orientation ${i + 1}`);
    assert.ok(!made.includes('Exif'), 'and nothing is left to turn it again, or to say where it was taken');
  }
});

test('the turn of a PNG and a WebP is undone too', skip, async () => {
  quadrants(at('plain.png'), 64, 32);
  await writeFile(at('turned.png'), turnedPng(await readFile(at('plain.png')), 6));
  assert.equal(cornersOf(await uprightOf('turned.png', 'png')), '32x64 BR/WG');
  quadrants(at('plain.webp'), 64, 32);
  await writeFile(at('turned.webp'), turnedWebp(await readFile(at('plain.webp')), 64, 32, 8));
  assert.equal(cornersOf(await uprightOf('turned.webp', 'webp')), '32x64 GW/RB');
});

test('the upright picture is at most 2576 px on its long edge, and a small one is left its size', skip, async () => {
  quadrants(at('wide.jpg'), 4000, 2000);
  assert.equal(cornersOf(await uprightOf('wide.jpg', 'jpg')), '2576x1288 RG/BW');
  await writeFile(at('tall.jpg'), turnedJpeg(await readFile(at('wide.jpg')), 6));
  assert.equal(cornersOf(await uprightOf('tall.jpg', 'jpg')), '1288x2576 BR/WG');
  await shrink(FFMPEG, at('wide.jpg'), 0, path.join(work, 'small.jpg'), runProgram);
  assert.equal(cornersOf(await readFile(path.join(work, 'small.jpg'))), '1000x500 RG/BW');
  quadrants(at('little.jpg'), 640, 320);
  assert.equal(cornersOf(await uprightOf('little.jpg', 'jpg')), '640x320 RG/BW');
});

test('a page is turned first and then cut, with 2% spare on every side', skip, async () => {
  quadrants(at('spread.jpg'), 400, 200);
  const cut = async (turn: 0 | 90 | 180 | 270, box: { left: number; top: number; right: number; bottom: number }) => {
    await cutPage(FFMPEG, at('spread.jpg'), turn, box, path.join(work, 'page.jpg'), runProgram);
    return cornersOf(await readFile(path.join(work, 'page.jpg')));
  };
  // turned 90 it is blue, red / white, green; the box is the red quarter, and the spare shows the three beside it
  assert.equal(await cut(90, { left: 0.5, top: 0, right: 1, bottom: 0.5 }), '104x208 BR/WG');
  // turned 270 it is green, white / red, blue
  assert.equal(await cut(270, { left: 0, top: 0.5, right: 0.5, bottom: 1 }), '104x208 GW/RB');
  // turned 180 it is white, blue / green, red
  assert.equal(await cut(180, { left: 0, top: 0, right: 0.5, bottom: 1 }), '208x200 WB/GR');
  assert.equal(await cut(0, { left: 0, top: 0, right: 1, bottom: 1 }), '400x200 RG/BW', 'the spare stops at the edge');
  // boxes wholly inside one quarter show which quarter was taken
  assert.equal(await cut(90, { left: 0.75, top: 0, right: 1, bottom: 0.25 }), '54x108 RR/RR');
  assert.equal(await cut(180, { left: 0, top: 0, right: 0.25, bottom: 0.25 }), '108x54 WW/WW');
  assert.equal(await cut(270, { left: 0.75, top: 0.75, right: 1, bottom: 1 }), '54x108 BB/BB');
});

const PLAIN_HEIC = 'This HEIC photo could not be read here. Send it as a JPG.';
const failure = (plain: string) => (e: unknown) => e instanceof Failure && e.plain === plain;

test('a picture that cannot be read is an ordinary failure, and a HEIC one says to send a JPG', skip, async () => {
  for (const ext of ['heic', 'heif']) {
    await writeFile(at(`bad.${ext}`), 'these bytes are no picture');
    await assert.rejects(uprightOf(`bad.${ext}`, ext), failure(PLAIN_HEIC));
  }
  await writeFile(at('bad.jpg'), 'these bytes are no picture');
  await assert.rejects(uprightOf('bad.jpg', 'jpg'), failure('The photo could not be read, so it may be damaged or something else.'));
});

test('a HEIC is first made a JPEG with nothing asked of ffmpeg but that, and then fitted', async () => {
  const calls: string[][] = [];
  let said = '[info]   Stream group #0:0[0x1]: Tile Grid: hevc, 4032x3024\n[info]   xstack:default -> Stream #0:0 (mjpeg)\n';
  const run: RunProgram = async (_command, args) => {
    calls.push([...args]);
    await writeFile(args.at(-1)!, 'a picture');
    return { stdout: '', stderr: said };
  };
  await writeFile(at('phone.heic'), 'synthetic');
  await upright(FFMPEG, at('phone.heic'), 'heic', path.join(work, 'upright.jpg'), run);
  assert.equal(calls.length, 2);
  // a tiled HEIC is joined by a filter graph of ffmpeg's own, which it will not have another added to
  assert.ok(!calls[0].includes('-vf') && !calls[0].includes('-noautorotate'), calls[0].join(' '));
  assert.ok(calls[1].includes('-vf'));
  assert.equal(calls[1][calls[1].indexOf('-i') + 1], calls[0].at(-1));
  assert.equal(existsSync(calls[0].at(-1)!), true);

  // an ffmpeg that cannot join the tiles gives one corner of the page and calls that success
  said = '[info]   Stream group #0:0[0x1]: Tile Grid: hevc, 4032x3024\n[info]   Stream #0:0 -> #0:0 (hevc -> mjpeg)\n';
  calls.length = 0;
  await assert.rejects(upright(FFMPEG, at('phone.heic'), 'heic', path.join(work, 'upright.jpg'), run), failure(PLAIN_HEIC));
  assert.equal(calls.length, 1);
});

test('a full disk is not called a bad picture, and a program that will not start is left to the run', async () => {
  await writeFile(at('memo.jpg'), 'synthetic');
  const full: RunProgram = async () => { throw new ProgramError('failed', 'ffmpeg', 'exited with code 1', 1, '', 'write: No space left on device'); };
  await assert.rejects(uprightOf('memo.jpg', 'jpg', full), failure('The picture could not be saved in the store. The disk may be full.'));
  const absent: RunProgram = async () => { throw new ProgramError('missing', 'ffmpeg', 'could not be started'); };
  await assert.rejects(uprightOf('memo.jpg', 'jpg', absent), (e: unknown) => e instanceof ProgramError && e.fault === 'missing');
});

test('nothing ffmpeg says of a picture goes into its failure', async () => {
  await writeFile(at('memo.jpg'), 'synthetic');
  const run: RunProgram = async () => { throw new ProgramError('failed', 'ffmpeg', 'exited with code 1', 1, 'zebra title', 'zebra title'); };
  await assert.rejects(uprightOf('memo.jpg', 'jpg', run), (e: unknown) => e instanceof Failure && !/zebra/.test(`${e.message} ${e.plain}`));
});
