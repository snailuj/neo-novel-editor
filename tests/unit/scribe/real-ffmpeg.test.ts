// The tests of the whole program with the real ffmpeg, on synthetic audio and pictures.
// whisper-cli and claude are the fake ones, which note what they are given.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { decode } from '../../../src/scribe/audio.ts';
import { parseConfig } from '../../../src/scribe/config.ts';
import { runProgram } from '../../../src/scribe/exec.ts';
import { photoReader } from '../../../src/scribe/photo.ts';
import { fourTurns } from '../../../src/scribe/pictures.ts';
import { audioReader } from '../../../src/scribe/reader.ts';
import { watch } from '../../../src/scribe/run.ts';
import { askedOf, callsOf, cornersOf, FAKE_WHISPER, fakeClaude, ffmpeg, folder, hasFfmpeg, logged, quadrants, script, sha, turnedJpeg } from './support.ts';

const missing = !hasFfmpeg();

const make = (...args: string[]) => {
  const run = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
};
const sine = (seconds: number) => ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=16000:duration=${seconds}`];
const quiet = (seconds: number) => ['-f', 'lavfi', '-t', String(seconds), '-i', 'anullsrc=r=16000:cl=mono'];

test('real ffmpeg: lengths, silences and the pieces cut at them', { skip: missing && 'ffmpeg is not installed here' }, async () => {
  const dirs = await folder();
  try {
    // tone to 604 s, silence to 616 s, tone to 1300 s: the cut belongs at 610 s
    const long = path.join(dirs.drop, 'long.flac');
    make(...sine(604), ...quiet(12), ...sine(684), '-filter_complex', 'concat=n=3:v=0:a=1', '-c:a', 'flac', long);
    make(...quiet(25), '-c:a', 'aac', path.join(dirs.drop, 'silent.m4a'));
    await writeFile(path.join(dirs.drop, 'damaged.mp3'), 'these bytes are not audio');
    make('-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x48', '-an', path.join(dirs.drop, 'mute.mp4'));
    // a recorder that was cut off half way
    await writeFile(path.join(dirs.drop, 'torn.flac'), (await readFile(long)).subarray(0, Math.round((await readFile(long)).length / 2)));
    // raw AAC states no length, and its loud and quiet halves make any guess at one wrong
    make(...quiet(700), ...sine(700), '-filter_complex', 'concat=n=2:v=0:a=1', '-c:a', 'aac', '-f', 'adts', path.join(dirs.drop, 'raw.aac'));
    const original = await readFile(long);

    const config = { ...await parseConfig(['--drop', dirs.drop, '--store', dirs.store, '--model', dirs.model, '--once'], logged().log), whisper: FAKE_WHISPER };
    let clock = 0;
    const log = logged();
    const code = await watch(config, { now: () => clock, sleep: async (ms) => { clock += ms; }, log: log.log, readers: [audioReader], signal: new AbortController().signal });

    assert.equal(code, 1, 'the damaged file failed');
    assert.deepEqual((await readdir(dirs.drop)).sort(), ['damaged.mp3', 'damaged.mp3.failed.txt', 'long.flac', 'long.flac.txt', 'mute.mp4', 'mute.mp4.failed.txt', 'raw.aac', 'raw.aac.txt', 'silent.m4a', 'silent.m4a.txt', 'torn.flac', 'torn.flac.txt']);
    assert.match(await readFile(path.join(dirs.drop, 'damaged.mp3.failed.txt'), 'utf8'), /could not be read as a recording/);
    assert.match(await readFile(path.join(dirs.drop, 'mute.mp4.failed.txt'), 'utf8'), /There is no sound in it/);
    assert.match(await readFile(path.join(dirs.drop, 'torn.flac.txt'), 'utf8'), /Length: 1\d:\d\d\n.*\nThe recording is damaged\. Only \S+ of its 21:40 could be read/);
    assert.match(await readFile(path.join(dirs.drop, 'raw.aac.txt'), 'utf8'), /Length: 23:20\n/);
    assert.doesNotMatch(await readFile(path.join(dirs.drop, 'long.flac.txt'), 'utf8'), /damaged/);
    assert.deepEqual(await readFile(long), original);

    const record = JSON.parse(await readFile(path.join(dirs.store, 'items', sha(original), 'record.json'), 'utf8'));
    assert.ok(Math.abs(record.duration - 1_300_000) < 200, `duration ${record.duration}`);
    const [first, second, third] = record.plan;
    assert.equal(record.plan.length, 3);
    assert.ok(Math.abs(first.to - 610_000) < 200, `first cut at ${first.to}`);
    assert.equal(second.to, first.to + 600_000);
    assert.deepEqual([second.from, third.from, third.to], [first.to, second.to, record.duration]);

    // each WAV is 16 kHz mono 16-bit, and as long as its piece: 32 bytes to the millisecond
    const calls = await callsOf(dirs.model);
    const wavs = calls.filter((call) => call.args.some((arg) => arg.includes(sha(original))));
    assert.equal(wavs.length, 3);
    for (const [i, { wav, bytes }] of wavs.entries()) {
      const header = Buffer.from(wav, 'latin1');
      assert.deepEqual([header.toString('latin1', 0, 4), header.toString('latin1', 8, 12), header.readUInt16LE(22), header.readUInt32LE(24), header.readUInt16LE(34)], ['RIFF', 'WAVE', 1, 16_000, 16]);
      const length = record.plan[i].to - record.plan[i].from;
      assert.ok(Math.abs(bytes / 32 - length) < 100, `piece ${i}: ${bytes} bytes for ${length} ms`);
    }
  } finally {
    await dirs.remove();
  }
});

test('real ffmpeg: a WAV never told its length, and a video with broken pictures, are not called damaged', { skip: missing && 'ffmpeg is not installed here' }, async () => {
  const dirs = await folder();
  try {
    const at = (name: string) => path.join(dirs.root, name);
    const damageOf = async (name: string) => (await decode({ program: 'ffmpeg', lead: [] }, at(name), at('work/out.wav'), 1, runProgram)).damage;
    await mkdir(at('work'));
    make(...sine(20), '-ar', '44100', at('whole.wav'));
    const whole = await readFile(at('whole.wav'));
    const lengthAt = whole.indexOf('data') + 4;
    for (const stated of [0, 0xFFFFFFFF, 0x7FFFF000]) {
      const wav = Buffer.from(whole);
      wav.writeUInt32LE(stated, lengthAt);
      await writeFile(at('unstated.wav'), wav);
      assert.equal(await damageOf('unstated.wav'), null, `stated as ${stated}`);
    }
    await writeFile(at('cut.wav'), whole.subarray(0, whole.length / 2));
    assert.deepEqual(await damageOf('cut.wav'), { stated: null });

    make('-f', 'lavfi', '-i', 'testsrc=duration=20:size=352x288', ...sine(20), '-c:v', 'mjpeg', '-c:a', 'aac', at('video.mov'));
    const video = await readFile(at('video.mov'));
    const picture = video.indexOf(Buffer.from([0xFF, 0xD8, 0xFF]));
    video.fill(0x55, picture + 30, picture + 3030);
    await writeFile(at('video.mov'), video);
    const said = spawnSync('ffmpeg', ['-loglevel', 'level+info', '-i', at('video.mov'), '-vn', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
    assert.match(said, /^\[mjpeg @ .*\[(error|fatal)\]/m, 'a picture is broken');
    assert.equal(await damageOf('video.mov'), null);
  } finally {
    await dirs.remove();
  }
});

test('real ffmpeg: claude is shown the photo upright, and each page turned and cut as it said', { skip: missing && 'ffmpeg is not installed here' }, async () => {
  const dirs = await folder();
  try {
    const photo = path.join(dirs.drop, 'page.jpg');
    // stored red, green / blue, white; the camera's turn of 6 shows it as blue, red / white, green
    quadrants(photo, 400, 200);
    const taken = turnedJpeg(await readFile(photo), 6);
    await writeFile(photo, taken);
    const steps = path.join(dirs.root, 'claude.json');
    // turned 90 more it is white, blue / green, red
    const pages = [{ left: 0, top: 0, right: 0.25, bottom: 0.25 }, { left: 0.75, top: 0.75, right: 1, bottom: 1 }, { left: 0.5, top: 0, right: 1, bottom: 0.5 }];
    await script(steps, [{ answer: '{"upright": "top right"}' }, { answer: JSON.stringify({ turn: 0, pages }) }, { answer: '<page>\none\n</page>' }, { answer: '<page>\ntwo\n</page>' }, { answer: '<page>\nthree\n</page>' }]);

    const config = { ...await parseConfig(['--drop', dirs.drop, '--store', dirs.store, '--model', dirs.model, '--once'], logged().log), claude: fakeClaude(steps) };
    let clock = 0;
    const code = await watch(config, { now: () => clock, sleep: async (ms) => { clock += ms; }, log: logged().log, readers: [audioReader, photoReader], signal: new AbortController().signal });

    assert.equal(code, 0);
    const shown = (await askedOf(steps)).map(({ stdin }) => Buffer.from(JSON.parse(stdin).message.content[0].source.data, 'base64'));
    const [sheet, ...rest] = shown;
    // each turn in its own tile of 800, in the middle of it, and white between
    const tile = (x: number, y: number, w: number, h: number) => cornersOf(ffmpeg(['-f', 'image2pipe', '-i', '-', '-vf', `crop=${w}:${h}:${x + (800 - w) / 2}:${y + (800 - h) / 2}`, '-frames:v', '1', '-f', 'mjpeg', '-q:v', '2', '-'], sheet));
    assert.equal(cornersOf(sheet), '1620x1620 WW/WW');
    assert.deepEqual([tile(0, 0, 200, 400), tile(820, 0, 400, 200), tile(0, 820, 200, 400), tile(820, 820, 400, 200)], ['200x400 BR/WG', '400x200 WB/GR', '200x400 GW/RB', '400x200 RG/BW']);
    assert.deepEqual(rest.map(cornersOf), ['400x200 WB/GR', '108x54 WW/WW', '108x54 RR/RR', '208x104 WB/GR']);
    assert.deepEqual(shown.filter((picture) => picture.includes('Exif')), []);
    assert.match(await readFile(path.join(dirs.drop, 'page.jpg.txt'), 'utf8'), /^one\n\ntwo\n\nthree\n/);
    assert.deepEqual(await readFile(photo), taken);
  } finally {
    await dirs.remove();
  }
});

test('real ffmpeg: a sheet can be made of a photo larger than its tiles, tall or wide', { skip: missing && 'ffmpeg is not installed here' }, async () => {
  const dirs = await folder();
  try {
    for (const [width, height] of [[2400, 1800], [1800, 2400], [2576, 300]]) {
      const [photo, sheet] = [path.join(dirs.root, 'large.jpg'), path.join(dirs.root, 'sheet.jpg')];
      quadrants(photo, width, height);
      await fourTurns({ program: 'ffmpeg', lead: [] }, photo, sheet, runProgram);
      assert.match(cornersOf(await readFile(sheet)), /^1620x1620 /, `${width}x${height}`);
    }
  } finally {
    await dirs.remove();
  }
});
