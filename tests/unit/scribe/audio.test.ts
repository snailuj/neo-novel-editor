import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { extractPiece, findSilences, planCuts, probeDuration } from '../../../src/scribe/audio.ts';
import type { RunProgram } from '../../../src/scribe/exec.ts';

const tool = { program: 'ffxx', lead: [] };
const answers = (stdout: string, stderr = '') => {
  const calls: { args: readonly string[]; timeoutMs: number }[] = [];
  const run: RunProgram = async (_command, args, options) => { calls.push({ args, timeoutMs: options.timeoutMs }); return { stdout, stderr }; };
  return { run, calls };
};

// A plan written out in seconds, so that the expected values are read at a glance.
const seconds = (pieces: { from: number; to: number }[]) => pieces.map(({ from, to }) => [from / 1000, to / 1000]);
const silence = (from: number, to: number) => ({ from: from * 1000, to: to * 1000 });
const plan = (length: number, silences: [number, number][] = []) => seconds(planCuts(length * 1000, silences.map(([a, b]) => silence(a, b))));

test('a short recording is one piece', () => {
  assert.deepEqual(plan(42, [[10, 12]]), [[0, 42]]);
  assert.deepEqual(plan(600), [[0, 600]]);
});

test('without a silence near the mark the cut is exactly at the mark', () => {
  assert.deepEqual(plan(1500), [[0, 600], [600, 1200], [1200, 1500]]);
  assert.deepEqual(plan(1500, [[530, 538], [662, 664]]), [[0, 600], [600, 1200], [1200, 1500]]);
});

test('a cut is at the middle of the silence nearest the mark, within a minute of it', () => {
  // middles 560, 610 and 650: 610 is nearest to 600. The next mark is 1210, and 1150 is 60 s before it.
  assert.deepEqual(plan(1500, [[558, 562], [606, 614], [649, 651], [1149, 1151]]), [[0, 610], [610, 1150], [1150, 1500]]);
  assert.deepEqual(plan(900, [[659, 661]]), [[0, 660], [660, 900]]);
  assert.deepEqual(plan(900, [[539, 541]]), [[0, 540], [540, 900]]);
});

test('a last piece under 30 s joins the one before', () => {
  assert.deepEqual(plan(629), [[0, 629]]);
  assert.deepEqual(plan(630), [[0, 600], [600, 630]]);
  assert.deepEqual(plan(1229), [[0, 600], [600, 1229]]);
  assert.deepEqual(plan(640, [[614, 616]]), [[0, 640]]);
});

test('the pieces cover the whole recording with no gap or overlap', () => {
  let state = 7;
  const random = (below: number) => { state = (state * 48271) % 2147483647; return state % below; };
  for (let round = 0; round < 300; round += 1) {
    const length = 1 + random(20_000_000);
    const silences = Array.from({ length: random(40) }, () => { const from = random(length); return { from, to: from + random(9000) }; }).sort((a, b) => a.from - b.from);
    const pieces = planCuts(length, silences);
    assert.equal(pieces[0].from, 0);
    assert.equal(pieces.at(-1)!.to, length);
    for (let i = 0; i < pieces.length; i += 1) {
      assert.ok(pieces[i].to > pieces[i].from, `piece ${i} of ${length} has a length`);
      if (i > 0) assert.equal(pieces[i].from, pieces[i - 1].to);
      assert.ok(pieces[i].to - pieces[i].from <= 690_000, 'no piece is over 11.5 minutes');
      if (pieces.length > 1) assert.ok(pieces[i].to - pieces[i].from >= 30_000, 'no piece is under 30 s');
    }
  }
});

test('the length is read from ffprobe in milliseconds', async () => {
  const { run, calls } = answers('1234.567000\n');
  assert.equal(await probeDuration(tool, 'a.m4a', run), 1_234_567);
  assert.equal(calls[0].args.at(-1), 'a.m4a');
});

test('no length, or one that is not a length, is null', async () => {
  for (const out of ['', 'N/A\n', '0.000000\n', '-3\n', 'nonsense']) {
    assert.equal(await probeDuration(tool, 'a.m4a', answers(out).run), null, JSON.stringify(out));
  }
});

test('silences are read from what silencedetect says', async () => {
  const said = [
    'Input #0, wav, from x:', '[silencedetect @ 0x1] silence_start: -0.0013125', '[silencedetect @ 0x1] silence_end: 2.5 | silence_duration: 2.5013125',
    '[silencedetect @ 0x1] silence_start: 61.25', '[silencedetect @ 0x1] silence_end: 63.75 | silence_duration: 2.5',
    '[silencedetect @ 0x1] silence_start: 98',
  ].join('\r\n');
  const { run, calls } = answers('', said);
  // the last one runs to the end of the recording, and ffmpeg may then say nothing more
  assert.deepEqual(await findSilences(tool, 'a.m4a', 100_000, run), [{ from: 0, to: 2500 }, { from: 61_250, to: 63_750 }, { from: 98_000, to: 100_000 }]);
  assert.match(calls[0].args.join(' '), /-i a\.m4a .*silencedetect/);
});

test('a piece is cut to 16 kHz mono 16-bit WAV', async () => {
  const { run, calls } = answers('');
  await extractPiece(tool, 'a.m4a', { from: 610_000, to: 1_150_500 }, path.join('work', 'piece.wav'), run);
  assert.equal(calls[0].args.join(' '), `-hide_banner -nostdin -loglevel error -y -ss 610.000 -t 540.500 -i a.m4a -vn -ac 1 -ar 16000 -c:a pcm_s16le -f wav ${path.join('work', 'piece.wav')}`);
});

test('the media tools get a limit of ten times the length, and at least ten minutes', async () => {
  const long = answers('');
  await extractPiece(tool, 'a', { from: 0, to: 600_000 }, 'o', long.run);
  assert.equal(long.calls[0].timeoutMs, 6_000_000);
  const short = answers('');
  await extractPiece(tool, 'a', { from: 0, to: 5000 }, 'o', short.run);
  assert.equal(short.calls[0].timeoutMs, 600_000);
});
