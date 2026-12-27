import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { cutPiece, decode, findSilences, planCuts, readWav } from '../../../src/scribe/audio.ts';
import { ProgramError, type RunProgram } from '../../../src/scribe/exec.ts';
import { Failure } from '../../../src/scribe/failure.ts';
import { folder, stampedWav, wavHeader } from './support.ts';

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
  // middles 560, 610 and 650: 610 is nearest to 600. The next mark is 1210, and of 1149 to 1151 the part within 60 s begins at 1150.
  assert.deepEqual(plan(1500, [[558, 562], [606, 614], [649, 651], [1149, 1151]]), [[0, 610], [610, 1150.5], [1150.5, 1500]]);
});

test('of a silence that runs past a minute from the mark, only the part within it counts', () => {
  assert.deepEqual(plan(1500, [[620, 800]]), [[0, 640], [640, 1240], [1240, 1500]]);
  assert.deepEqual(plan(900, [[400, 560]]), [[0, 550], [550, 900]]);
  // the whole minute either side is quiet, so the mark itself is the middle
  assert.deepEqual(plan(900, [[100, 890]]), [[0, 600], [600, 900]]);
  // the nearer of two is judged by those parts: 640 against 590
  assert.deepEqual(plan(900, [[588, 592], [620, 800]]), [[0, 590], [590, 900]]);
  // touching the minute's edge is not being within it
  assert.deepEqual(plan(900, [[500, 540], [660, 700]]), [[0, 600], [600, 900]]);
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

let dirs: Awaited<ReturnType<typeof folder>>;
before(async () => {
  dirs = await folder();
  await mkdir(at('.'));
});
after(() => dirs.remove());
const at = (name: string) => path.join(dirs.root, 'work', name);

/** An ffmpeg that writes so many seconds of sound, says `stderr`, and then ends with `error`. */
const ffmpeg = (seconds: number | null, stderr = '', error: ProgramError | null = null, stated?: number) => {
  const calls: { args: readonly string[]; timeoutMs: number }[] = [];
  const run: RunProgram = async (_command, args, options) => {
    calls.push({ args, timeoutMs: options.timeoutMs });
    if (seconds !== null) await stampedWav(args.at(-1)!, seconds, stated);
    if (error) throw error;
    return { stdout: '', stderr };
  };
  return { run, calls };
};
const ended = (code: number | null, said: string) => new ProgramError('failed', 'ffmpeg', 'ended', code, said.slice(-500), said);
const plain = (match: RegExp) => (e: unknown) => e instanceof Failure && match.test(e.plain);

test('a recording is decoded once to 16 kHz mono 16-bit WAV, under its name only when ffmpeg has ended well', async () => {
  const { run, calls } = ffmpeg(42.5, '[info]   Duration: 00:00:42.50, start: 0.000000, bitrate: 256 kb/s\n');
  assert.deepEqual(await decode(tool, 'a.m4a', at('decoded.wav'), 1000, run), { length: 42_500, damage: null });
  assert.match(calls[0].args.join(' '), /-i a\.m4a .*-ac 1 -ar 16000 -c:a pcm_s16le .*-f wav /);
  assert.notEqual(calls[0].args.at(-1), at('decoded.wav'));
  assert.deepEqual(await readdir(at('.')), ['decoded.wav']);
});

test('decoding may take ten minutes, and longer for a large file', async () => {
  for (const [bytes, limit] of [[1000, 600_000], [100_000_000, 2_000_000]]) {
    const { run, calls } = ffmpeg(1);
    await decode(tool, 'a', at('limit.wav'), bytes, run);
    assert.equal(calls[0].timeoutMs, limit);
  }
});

test('a file read only in part is decoded and said to be damaged', async () => {
  const stated = '[info]   Duration: 00:01:40.00, start: 0.000000, bitrate: 256 kb/s\n';
  const wrong = '[aac @ 0x1] [error] Reserved bit set.\n';
  const cases: [string, ReturnType<typeof ffmpeg>, number | null][] = [
    ['a non-zero exit after some sound', ffmpeg(10, '', ended(69, stated)), 100_000],
    ['a decode error and exit 0', ffmpeg(10, stated + wrong), 100_000],
    ['a file that stops short, which ffmpeg only warns of', ffmpeg(10, '[in#0/wav @ 0x1] [warning] corrupt input packet in stream 0\n'), null],
    ['a length ffmpeg only guessed', ffmpeg(10, `[mp3 @ 0x1] [warning] Estimating duration from bitrate, this may be inaccurate\n${stated}${wrong}`), null],
  ];
  for (const [what, { run }, length] of cases) {
    assert.deepEqual(await decode(tool, 'a', at('part.wav'), 1, run), { length: 10_000, damage: { stated: length } }, what);
  }
  const sound = ffmpeg(10, `${stated}[info]     title           : [error] in the title\n[wav @ 0x1] [warning] Guessed Channel Layout: mono\n`);
  assert.equal((await decode(tool, 'a', at('part.wav'), 1, sound.run)).damage, null, 'nothing went wrong here');
});

test('a WAV whose header gives no real length is damaged only if less came out of it than it holds', async () => {
  // what ffmpeg says of every such file, whole or not
  const said = '[wav @ 0x1] [warning] Packet corrupt (stream = 0, dts = NOPTS).\n[in#0/wav @ 0x1] [warning] corrupt input packet in stream 0\n';
  const damage = async (stated: number, heard: number, error: ProgramError | null = null) => {
    // ten seconds at the 32,000 bytes a second that the header gives, and half a sample more
    await writeFile(at('source.wav'), Buffer.concat([wavHeader(320_000, stated), Buffer.alloc(320_001)]));
    return (await decode(tool, at('source.wav'), at('part.wav'), 1, ffmpeg(heard, said, error).run)).damage;
  };
  for (const stated of [0, 0xFFFFFFFF, 0xFFFFFFFF - 36, 0x7FFFFFFF, 0x7FFFF000, 0x80000000]) {
    assert.equal(await damage(stated, 10), null, `whole, stated as ${stated}`);
    assert.deepEqual(await damage(stated, 9), { stated: null }, `short, stated as ${stated}`);
  }
  assert.deepEqual(await damage(0, 10, ended(1, said)), { stated: null }, 'ffmpeg gave up');
  assert.deepEqual(await damage(640_000, 10), { stated: null }, 'a header that gives a length the file does not have');
});

test('a fault in the pictures of a video is no damage to its sound', async () => {
  const input = [
    "[info] Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'a.mp4':", '[info]   Duration: 00:01:40.00, start: 0.000000, bitrate: 111 kb/s',
    '[info]   Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 320x240 (default)', '[info]   Stream #0:1[0x2](und): Audio: aac (LC), 44100 Hz, mono (default)',
    '[info] Stream mapping:', '[info]   Stream #0:1 -> #0:0 (aac (native) -> pcm_s16le (native))',
  ];
  const before = (...lines: string[]) => [...lines, ...input];
  const after = (...lines: string[]) => [...input, ...lines];
  const partial = (stream: number) => `[mov,mp4,m4a,3gp,3g2,mj2 @ 0x1] [error] stream ${stream}, offset 0x30: partial file`;
  const cases: [string, string[], boolean][] = [
    ['the picture decoder, as ffmpeg first looks the file over', before('[h264 @ 0x1] [error] Invalid NAL unit size (1431655765 > 2970).', '[libdav1d @ 0x1] [error] Error parsing OBU data'), false],
    ['a packet of the pictures', after('[mov,mp4,m4a,3gp,3g2,mj2 @ 0x1] [warning] Packet corrupt (stream = 0, dts = 512).', '[in#0/mov,mp4,m4a,3gp,3g2,mj2 @ 0x1] [warning] corrupt input packet in stream 0', partial(0)), false],
    ['the pictures cut off, seen early', before(partial(0)), false],
    ['the sound decoder', after('[aac @ 0x1] [error] Reserved bit set.'), true],
    ['a packet of the sound', after('[in#0/mov,mp4,m4a,3gp,3g2,mj2 @ 0x1] [warning] corrupt input packet in stream 1'), true],
    ['the sound cut off, seen early', before(partial(1)), true],
    ['the file itself, seen early', before('[mov,mp4,m4a,3gp,3g2,mj2 @ 0x1] [error] Found duplicated MOOV Atom.'), true],
  ];
  for (const [what, said, damaged] of cases) {
    const { damage } = await decode(tool, 'a.mp4', at('part.wav'), 1, ffmpeg(100, said.join('\n')).run);
    assert.deepEqual(damage, damaged ? { stated: 100_000 } : null, what);
  }
});

test('a file with no sound, or that cannot be read, fails with a plain sentence and leaves nothing behind', async () => {
  const refused = (run: RunProgram, match: RegExp) => assert.rejects(decode(tool, 'a', at('never.wav'), 1, run), plain(match));
  await refused(ffmpeg(null, '', ended(234, '[out#0/wav @ 0x1] [error] Output file does not contain any stream\n')).run, /no sound in it/);
  await refused(ffmpeg(0).run, /no sound in it/);
  await refused(ffmpeg(null, '', ended(183, '[error] Error opening input file a.\n')).run, /could not be read as a recording/);
  await refused(ffmpeg(0, '', ended(183, '')).run, /could not be read as a recording/);
  assert.equal((await readdir(at('.'))).includes('never.wav'), false);
  assert.equal((await readdir(at('.'))).some((name) => name.endsWith('.part')), false);
});

test('an ffmpeg that was ended from outside or could not write is a failure, never a damaged recording', async () => {
  const cases: [string, ReturnType<typeof ffmpeg>][] = [
    ['killed', ffmpeg(10, '', ended(null, ''))],
    ['told to stop, on which it closes its file and exits with 255', ffmpeg(10, '', ended(255, 'Exiting normally, received signal 2.\n'))],
    ['a file it had not finished', ffmpeg(10, '', ended(1, ''), 0xFFFFFFFF)],
    ['a full disk', ffmpeg(10, '', ended(228, '[error] Error muxing a packet: No space left on device\n'))],
    ['its time limit', ffmpeg(10, '', new ProgramError('timeout', 'ffmpeg', 'took too long'))],
  ];
  for (const [what, { run }] of cases) {
    await assert.rejects(decode(tool, 'a', at('never.wav'), 1, run), what);
    assert.equal((await readdir(at('.'))).includes('never.wav'), false, what);
  }
});

test('what a recording says of itself, such as its title, stays out of the error and out of the decoded sound', async () => {
  const said = '[info]   Metadata:\n[info]     title           : Kessendry at home\n[aac @ 0x1] [error] Reserved bit set.\n';
  for (const code of [1, 255, null]) {
    await assert.rejects(decode(tool, 'a', at('never.wav'), 1, ffmpeg(null, '', ended(code, said)).run), (e: Error) => /Reserved bit/.test(e.message) && !/Kessendry/.test(e.message));
  }
  const { run, calls } = ffmpeg(1);
  await decode(tool, 'a', at('plain.wav'), 1, run);
  assert.match(calls[0].args.join(' '), /-map_metadata -1/);
});

test('only a finished WAV is read', async () => {
  const bytes = (n: number, stated?: number) => Buffer.concat([wavHeader(n, stated), Buffer.alloc(n)]);
  const extra = Buffer.from('LIST\x03\0\0\0abc\0', 'latin1');
  const whole = bytes(6400);
  // ffmpeg marks a file over 4 GB with RF64, and then the size field holds no size
  const large = bytes(6400, 0xFFFFFFFF);
  large.write('RF64', 0, 'latin1');
  const cases: [string, Buffer, object | null][] = [
    ['whole', whole, { dataAt: 44, bytes: 6400 }],
    ['another chunk first, of an odd size', Buffer.concat([whole.subarray(0, 36), extra, whole.subarray(36)]), { dataAt: 56, bytes: 6400 }],
    ['empty', bytes(0), { dataAt: 44, bytes: 0 }],
    ['large', large, { dataAt: 44, bytes: 6400 }],
    ['never finished', bytes(6400, 0xFFFFFFFF), null], ['never finished, older ffmpeg', bytes(6400, 0), null],
    ['cut short', whole.subarray(0, 3000), null], ['no data chunk', whole.subarray(0, 36), null], ['not a WAV', Buffer.alloc(100), null],
  ];
  for (const [what, content, expected] of cases) {
    await writeFile(at('x.wav'), content);
    assert.deepEqual(await readWav(at('x.wav')), expected, what);
  }
  assert.equal(await readWav(at('not-there.wav')), null);
});

test('a piece is the samples between its two times, with none lost at the end', async () => {
  await stampedWav(at('long.wav'), 20.0005);
  const wav = (await readWav(at('long.wav')))!;
  assert.equal(await cutPiece(at('long.wav'), wav, { from: 5000, to: 12_500 }, at('piece.wav')), 240_000);
  const piece = await readFile(at('piece.wav'));
  assert.deepEqual(piece.subarray(0, 44), wavHeader(240_000));
  assert.deepEqual([0, 1, 7].map((second) => piece.readUInt32LE(44 + second * 32_000)), [5, 6, 12]);
  assert.equal(await cutPiece(at('long.wav'), wav, { from: 20_000, to: 20_001 }, at('piece.wav')), 16);
  assert.equal(await cutPiece(at('long.wav'), wav, { from: 30_000, to: 40_000 }, at('none.wav')), 0);
  assert.equal((await readdir(at('.'))).includes('none.wav'), false, 'there is nothing to write');
});
