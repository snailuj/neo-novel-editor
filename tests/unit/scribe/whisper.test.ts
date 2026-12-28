import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { ProgramError, runProgram, type RunProgram } from '../../../src/scribe/exec.ts';
import { Failure } from '../../../src/scribe/failure.ts';
import { transcribe, type WhisperSettings } from '../../../src/scribe/whisper.ts';
import { callsOf, FAKE_WHISPER, folder, script } from './support.ts';

let dirs: Awaited<ReturnType<typeof folder>>;
let wav: string;
let settings: WhisperSettings;
beforeEach(async () => {
  dirs = await folder();
  await mkdir(path.join(dirs.root, 'work'));
  wav = path.join(dirs.root, 'work', 'piece-0.wav');
  await writeFile(wav, 'fake audio');
  settings = { whisper: FAKE_WHISPER, model: dirs.model, language: 'en', threads: null, hint: null, vadModel: null };
});
afterEach(() => dirs.remove());

const heard = () => transcribe(settings, wav, 60_000, runProgram);
const base = () => wav.slice(0, -'.wav'.length);

test('whisper-cli is given the model, the piece and where to write', async () => {
  await heard();
  assert.deepEqual((await callsOf(dirs.model))[0].args, ['-m', dirs.model, '-f', wav, '-l', 'en', '-oj', '-of', base(), '-np']);
});

test('threads, the hint and the speech detector are passed when set', async () => {
  settings = { ...settings, language: 'mi', threads: 3, hint: 'Oriel Vantablum, Kessendry', vadModel: 'vad.bin' };
  await heard();
  assert.deepEqual((await callsOf(dirs.model))[0].args, [
    '-m', dirs.model, '-f', wav, '-l', 'mi', '-oj', '-of', base(), '-np',
    '-t', '3', '--prompt', 'Oriel Vantablum, Kessendry', '--carry-initial-prompt', '--vad', '-vm', 'vad.bin',
  ]);
});

test('segments are read with their offsets, and empty ones left out', async () => {
  await script(dirs.model, [{ segments: [[1500, 4000, ' The tide went out.'], [4000, 4500, '   '], [6000, 9000, ' Nobody saw it. ']] }]);
  assert.deepEqual(await heard(), [{ from: 1500, to: 4000, text: 'The tide went out.' }, { from: 6000, to: 9000, text: 'Nobody saw it.' }]);
});

test('offsets that are negative, overlong, backwards or not numbers are kept inside the piece', async () => {
  await script(dirs.model, [{ segments: [[-400, 900, 'a'], [59_000, 99_000_000, 'b'], [30_000, 20_000, 'c'], ['x', null, 'd'], [1e300, -1e300, 'e']] }]);
  assert.deepEqual(await heard(), [
    { from: 0, to: 900, text: 'a' }, { from: 59_000, to: 60_000, text: 'b' }, { from: 30_000, to: 30_000, text: 'c' },
    { from: 0, to: 60_000, text: 'd' }, { from: 60_000, to: 60_000, text: 'e' },
  ]);
});

test('a non-zero exit fails with the end of stderr', async () => {
  await script(dirs.model, [{ exit: 2, stderr: `${'H'.repeat(600)}the model is broken` }]);
  await assert.rejects(heard(), (e: unknown) => e instanceof ProgramError && e.code === 2 && e.tail.length === 500 && e.tail.endsWith('the model is broken'));
});

test('exit 0 with no result is a failure, and a result left from before is not read', async () => {
  await writeFile(`${base()}.json`, JSON.stringify({ transcription: [{ offsets: { from: 0, to: 1 }, text: 'left over' }] }));
  await script(dirs.model, [{ noJson: true }]);
  await assert.rejects(heard(), (e: unknown) => e instanceof Failure && /no result/.test(e.message));
});

test('a result that cannot be read fails without quoting it', async () => {
  for (const rawJson of ['{"transcription": [{"text": "Kessendry said no', 'Kessendry said no', '{"text": "Kessendry said no"}', 'null', '{"transcription": [null]}']) {
    await script(dirs.model, [{ rawJson }]);
    await assert.rejects(heard(), (e: unknown) => e instanceof Failure && !/Kessendry/.test(`${e.message} ${e.stack} ${String(e.cause)}`), rawJson);
  }
});

test('stdout, where whisper-cli prints the words, is not read', async () => {
  let discarded: boolean | undefined;
  const run: RunProgram = (command, args, options) => { discarded = options.discardStdout; return runProgram(command, args, options); };
  await transcribe(settings, wav, 60_000, run);
  assert.equal(discarded, true);
});

test('a piece gets ten times its length, and at least ten minutes', async () => {
  const limits: number[] = [];
  const run: RunProgram = (command, args, options) => { limits.push(options.timeoutMs); return runProgram(command, args, { ...options, timeoutMs: 60_000 }); };
  await transcribe(settings, wav, 600_000, run);
  await transcribe(settings, wav, 5000, run);
  assert.deepEqual(limits, [6_000_000, 600_000]);
});
