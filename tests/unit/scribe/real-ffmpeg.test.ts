// The one test with the real ffmpeg and ffprobe, on synthetic audio. whisper-cli is the
// fake one, which notes the start of each WAV it is given.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { parseConfig } from '../../../src/scribe/config.ts';
import { audioReader } from '../../../src/scribe/reader.ts';
import { watch } from '../../../src/scribe/run.ts';
import { callsOf, FAKE_WHISPER, folder, logged, sha } from './support.ts';

const missing = ['ffmpeg', 'ffprobe'].filter((program) => spawnSync(program, ['-version']).status !== 0);

const make = (...args: string[]) => {
  const run = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
};
const sine = (seconds: number) => ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=16000:duration=${seconds}`];
const quiet = (seconds: number) => ['-f', 'lavfi', '-t', String(seconds), '-i', 'anullsrc=r=16000:cl=mono'];

test('real ffmpeg and ffprobe: lengths, silences and the pieces cut at them', { skip: missing.length > 0 && `not installed here: ${missing.join(', ')}` }, async () => {
  const dirs = await folder();
  try {
    // tone to 604 s, silence to 616 s, tone to 1300 s: the cut belongs at 610 s
    const long = path.join(dirs.drop, 'long.flac');
    make(...sine(604), ...quiet(12), ...sine(684), '-filter_complex', 'concat=n=3:v=0:a=1', '-c:a', 'flac', long);
    make(...quiet(25), '-c:a', 'aac', path.join(dirs.drop, 'silent.m4a'));
    await writeFile(path.join(dirs.drop, 'damaged.mp3'), 'these bytes are not audio');
    const original = await readFile(long);

    const config = { ...await parseConfig(['--drop', dirs.drop, '--store', dirs.store, '--model', dirs.model, '--once']), whisper: FAKE_WHISPER };
    let clock = 0;
    const log = logged();
    const code = await watch(config, { now: () => clock, sleep: async (ms) => { clock += ms; }, log: log.log, readers: [audioReader], signal: new AbortController().signal });

    assert.equal(code, 1, 'the damaged file failed');
    assert.deepEqual((await readdir(dirs.drop)).sort(), ['damaged.mp3', 'damaged.mp3.failed.txt', 'long.flac', 'long.flac.txt', 'silent.m4a', 'silent.m4a.txt']);
    assert.match(await readFile(path.join(dirs.drop, 'damaged.mp3.failed.txt'), 'utf8'), /No length could be read/);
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
