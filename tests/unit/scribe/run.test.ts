import assert from 'node:assert/strict';
import fs, { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import type { Config } from '../../../src/scribe/config.ts';
import { ProgramError, runProgram, type RunProgram } from '../../../src/scribe/exec.ts';
import { Locked } from '../../../src/scribe/lock.ts';
import { audioReader } from '../../../src/scribe/reader.ts';
import { watch } from '../../../src/scribe/run.ts';
import { callsOf, FAKE_WHISPER, folder, logged, script, sha, stampedWav } from './support.ts';

// A synthetic recording is a line of text that says what the media tools should find in
// it: "len=<seconds> silence=<from>-<to> ...". ffmpeg is faked here.
const FFMPEG = { program: 'fake-ffmpeg', lead: [] };

let dirs: Awaited<ReturnType<typeof folder>>;
let log: ReturnType<typeof logged>;
let config: Config;
let media: (readonly string[])[];
let clock: number;

beforeEach(async () => {
  dirs = await folder();
  log = logged();
  media = [];
  clock = Date.UTC(2026, 4, 3, 1);
  config = {
    drop: dirs.drop, store: dirs.store, model: dirs.model, whisper: FAKE_WHISPER, ffmpeg: FFMPEG,
    claude: null, claudeModel: 'sonnet',
    hint: null, language: 'en', threads: null, vadModel: null, everySeconds: 60, once: true,
  };
});
afterEach(async () => {
  mock.restoreAll();
  syncBuiltinESMExports();
  await dirs.remove();
});

/** New, empty folders, for a test that goes round more than once. */
async function fresh(): Promise<void> {
  await dirs.remove();
  dirs = await folder();
  config = { ...config, drop: dirs.drop, store: dirs.store, model: dirs.model };
}

/** Makes one call of the file system fail where `when` says so, as another program holding the file does on Windows. */
function failing(call: 'readFile' | 'lstat' | 'rename' | 'open' | 'readdir', when: (file: string, ...rest: unknown[]) => boolean, code = 'EBUSY') {
  const real = fs.promises[call] as (...args: unknown[]) => Promise<unknown>;
  const hits: string[] = [];
  mock.method(fs.promises, call, async (...args: unknown[]) => {
    const files = call === 'rename' ? [args[1]] : [args[0]];
    if (when(String(files[0]), ...args.slice(1))) {
      hits.push(String(files[0]));
      throw Object.assign(new Error(`${code}: it failed, ${call} '${String(files[0])}'`), { code, syscall: call });
    }
    return real(...args);
  });
  syncBuiltinESMExports();
  return hits;
}
const stopFailing = () => {
  mock.restoreAll();
  syncBuiltinESMExports();
};

const inputOf = (args: readonly string[]) => args[args.indexOf('-i') + 1];
const decodes = () => media.filter((args) => !args.includes('null'));

const fakeRun: RunProgram = async (command, args, options) => {
  if (command !== FFMPEG) return runProgram(command, args, options);
  media.push(args);
  const input = inputOf(args);
  if (args.includes('null')) {
    // the silences are looked for in the decoded sound; what to find there is written in the original beside it
    const dir = path.dirname(path.dirname(input));
    const text = await readFile(path.join(dir, (await readdir(dir)).find((name) => name.startsWith('original.'))!), 'utf8');
    const said = [...text.matchAll(/silence=(\d+)-(\d+)/g)].map(([, a, b]) => `silence_start: ${a}\nsilence_end: ${b} | silence_duration: 2\n`);
    return { stdout: '', stderr: said.join('') };
  }
  const text = await readFile(input, 'utf8');
  const length = /len=([\d.]+)/.exec(text)?.[1];
  if (length === undefined) throw new ProgramError('failed', 'ffmpeg', 'exited with code 1', 1, 'could not do it');
  await stampedWav(args.at(-1)!, Number(length));
  return { stdout: '', stderr: text.startsWith('damaged') ? '[info]   Duration: 01:00:00.00, start: 0\n[aac @ 0x1] [error] Reserved bit set.\n' : '' };
};

interface Hooks { onSleep?: (sleeps: number) => unknown; onLog?: (msg: string) => void; run?: RunProgram }
function start(hooks: Hooks = {}, over: Partial<Config> = {}) {
  const stop = new AbortController();
  let sleeps = 0;
  const done = watch({ ...config, ...over }, {
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      sleeps += 1;
      // a loop that never ends must fail the test rather than hang it
      if (sleeps > 40) stop.abort();
      await hooks.onSleep?.(sleeps);
    },
    log: (level, msg, data) => { log.log(level, msg, data); hooks.onLog?.(msg); },
    readers: [audioReader],
    run: hooks.run ?? fakeRun,
    signal: stop.signal,
  });
  return { done, stop, sleeps: () => sleeps };
}
const runOnce = (hooks: Hooks = {}) => start(hooks).done;

const put = (name: string, content: string) => writeFile(path.join(dirs.drop, name), content);
const read = (name: string) => readFile(path.join(dirs.drop, name), 'utf8');
const listing = async () => (await readdir(dirs.drop)).sort();
const itemDir = (content: string) => path.join(dirs.store, 'items', sha(content));
const record = async (content: string) => JSON.parse(await readFile(path.join(itemDir(content), 'record.json'), 'utf8'));
const pieces = async () => (await callsOf(dirs.model)).map(({ wav, bytes }) => `from ${Buffer.from(wav, 'latin1').readUInt32LE(44)} for ${(bytes - 44) / 32_000}`);
const words = (text: string) => text.split('\n---\n')[0].trim();

const THREE = 'len=1500 silence=609-611';
const THREE_PIECES = ['from 0 for 610', 'from 610 for 600', 'from 1210 for 290'];

test('a recording dropped in gets its text beside it, and the drop is left as it was', async () => {
  await put('memo.m4a', 'len=42');
  const before = await stat(path.join(dirs.drop, 'memo.m4a'));
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await listing(), ['memo.m4a', 'memo.m4a.txt']);
  assert.equal(await read('memo.m4a'), 'len=42');
  assert.equal((await stat(path.join(dirs.drop, 'memo.m4a'))).mtimeMs, before.mtimeMs);
  const text = await read('memo.m4a.txt');
  assert.match(text, /^words of call 1\n\n---\n\nRecording: memo\.m4a\nLength: 0:42\n/);
  assert.equal(await readFile(path.join(itemDir('len=42'), 'text.txt'), 'utf8'), text);
  assert.equal((await record('len=42')).state, 'done');
  assert.deepEqual(await readdir(path.join(itemDir('len=42'), 'work')), []);
});

test('a long recording is done in pieces, timed from its start', async () => {
  await put('long.wav', THREE);
  await script(dirs.model, [{ segments: [[0, 1000, 'one']] }, { segments: [[50_000, 51_000, 'two']] }, { segments: [[280_000, 999_999_999, 'three']] }]);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await pieces(), THREE_PIECES);
  const item = await record(THREE);
  assert.deepEqual(item.plan, [{ from: 0, to: 610_000 }, { from: 610_000, to: 1_210_000 }, { from: 1_210_000, to: 1_500_000 }]);
  assert.deepEqual(item.finished, [[{ from: 0, to: 1000, text: 'one' }], [{ from: 660_000, to: 661_000, text: 'two' }], [{ from: 1_490_000, to: 1_500_000, text: 'three' }]]);
  const text = await read('long.wav.txt');
  assert.equal(words(text), 'one\n\ntwo\n\nthree');
  assert.match(text, /- 0:01 to 11:00\n- 11:01 to 24:50\n$/);
});

test('the same contents are transcribed once, whatever they are called and however often', async () => {
  await put('one.wav', 'len=10');
  await put('copy of one.wav', 'len=10');
  await runOnce();
  await rename(path.join(dirs.drop, 'one.wav'), path.join(dirs.drop, 'renamed.wav'));
  await put('again.mp3', 'len=10');
  await runOnce();
  assert.equal((await callsOf(dirs.model)).length, 1);
  assert.deepEqual((await listing()).filter((n) => n.endsWith('.txt')), ['copy of one.wav.txt']);
  assert.deepEqual((await record('len=10')).names.sort(), ['again.mp3', 'copy of one.wav', 'one.wav', 'renamed.wav']);
});

test('two different recordings under one name are both done, and neither text is lost', async () => {
  await put('memo.wav', 'len=10');
  await runOnce();
  await put('memo.wav', 'len=20');
  await runOnce();
  assert.deepEqual(await listing(), ['memo.wav', 'memo.wav (2).txt', 'memo.wav.txt']);
  assert.equal(words(await read('memo.wav.txt')), 'words of call 1');
  assert.equal(words(await read('memo.wav (2).txt')), 'words of call 2');
});

test('the work reads the kept copy, so it goes on when the dropped file is gone', async () => {
  await put('long.wav', THREE);
  const code = await runOnce({ run: async (command, args, options) => {
    await rm(path.join(dirs.drop, 'long.wav'), { force: true });
    return fakeRun(command, args, options);
  } });
  assert.equal(code, 0);
  const kept = path.join(itemDir(THREE), 'original.wav');
  assert.deepEqual(media.map(inputOf), [kept, path.join(itemDir(THREE), 'work', 'decoded.wav')], 'decoded once, and everything after comes from that');
  assert.deepEqual(await listing(), ['long.wav.txt']);
});

test('after a stop, work resumes at the first unfinished piece on the plan already saved', async () => {
  await put('long.wav', THREE);
  await script(dirs.model, [{}, { hang: true }, {}]);
  const first = start();
  while ((await callsOf(dirs.model)).length < 2) await new Promise((resolve) => setTimeout(resolve, 20));
  const child = (await callsOf(dirs.model))[1].pid;
  first.stop.abort();
  assert.equal(await first.done, 0);
  assert.throws(() => process.kill(child, 0), 'whisper-cli has exited');
  const stopped = await record(THREE);
  assert.deepEqual([stopped.state, stopped.tries, stopped.finished.length], ['waiting', 0, 1]);
  assert.deepEqual(await listing(), ['long.wav']);

  media = [];
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await pieces(), [THREE_PIECES[0], THREE_PIECES[1], THREE_PIECES[1], THREE_PIECES[2]]);
  assert.deepEqual(media, [], 'the sound is still there, and the length and the plan are not worked out again');
  assert.equal(words(await read('long.wav.txt')), 'words of call 1\n\nwords of call 3\n\nwords of call 4');
});

/** Runs until the second of three pieces is being heard, and stops there. */
async function stopInPieceTwo(): Promise<void> {
  await put('long.wav', THREE);
  await script(dirs.model, [{}, { hang: true }, {}]);
  const first = start();
  while ((await callsOf(dirs.model)).length < 2) await new Promise((resolve) => setTimeout(resolve, 20));
  first.stop.abort();
  await first.done;
}

test('sound that has gone missing or was left half made is decoded again, and the saved plan stands', async () => {
  for (const spoil of [(wav: string) => rm(wav), (wav: string) => stampedWav(wav, 1500, 0xFFFFFFFF)]) {
    await stopInPieceTwo();
    await spoil(path.join(itemDir(THREE), 'work', 'decoded.wav'));
    media = [];
    assert.equal(await runOnce(), 0);
    assert.equal(decodes().length, 1);
    assert.equal(media.length, 1, 'the silences are not looked for again');
    assert.deepEqual((await pieces()).slice(-2), THREE_PIECES.slice(1));
    await fresh();
  }
});

test('a piece with no sound in it counts as nothing heard, and whisper-cli is not asked', async () => {
  await stopInPieceTwo();
  await rm(path.join(itemDir(THREE), 'work', 'decoded.wav'));
  assert.equal(await runOnce({ run: async (command, args, options) => {
    if (command !== FFMPEG) return fakeRun(command, args, options);
    await stampedWav(args.at(-1)!, 1000);
    return { stdout: '', stderr: '' };
  } }), 0);
  assert.deepEqual((await pieces()).slice(2), ['from 610 for 390']);
  assert.match(await read('long.wav.txt'), /- 10:11 to 25:00\n$/);
});

test('the decoded sound is kept while a recording waits, and let go when it is done or has failed', async () => {
  const work = () => readdir(path.join(itemDir(THREE), 'work'));
  await stopInPieceTwo();
  assert.deepEqual(await work(), ['decoded.wav']);
  await script(dirs.model, [{ exit: 1 }]);
  assert.equal(await runOnce(), 1);
  assert.deepEqual(await work(), []);
  assert.equal(decodes().length, 1, 'three tries share one decoding');
  await rm(path.join(dirs.drop, 'long.wav.failed.txt'));
  await script(dirs.model, [{}]);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await work(), []);
});

test('what a cut-off run left in the work folder of a finished recording is cleared at the next start', async () => {
  await put('memo.wav', 'len=10');
  await runOnce();
  await writeFile(path.join(itemDir('len=10'), 'work', 'decoded.wav'), 'left over');
  await runOnce();
  assert.deepEqual(await readdir(path.join(itemDir('len=10'), 'work')), []);
});

test('what a cut-off run left in the work folder is cleared once the text is in the store, delivered or not', async () => {
  for (const writable of [true, false]) {
    await put('memo.wav', 'len=10');
    await runOnce();
    const work = path.join(itemDir('len=10'), 'work');
    await writeFile(path.join(itemDir('len=10'), 'record.json'), JSON.stringify({ ...await record('len=10'), state: 'waiting', text: null }));
    await rm(path.join(dirs.drop, 'memo.wav.txt'));
    await writeFile(path.join(work, 'decoded.wav'), 'left over');
    if (!writable) failing('open', (file, flag) => file.endsWith('.txt') && flag === 'wx', 'EACCES');
    assert.equal(await runOnce(), writable ? 0 : 1);
    stopFailing();
    assert.deepEqual(await readdir(work), []);
    assert.equal((await callsOf(dirs.model)).length, 1);
    await fresh();
  }
});

test('a recording that could be read only in part is transcribed, and the text says so', async () => {
  await put('memo.wav', 'damaged len=42');
  assert.equal(await runOnce(), 0);
  assert.match(await read('memo.wav.txt'), /^words of call 1\n\n---\n\nRecording: memo\.wav\nLength: 0:42\nDate: \S+\nThe recording is damaged\. Only 0:42 of its 1:00:00 could be read, so words may be missing\.\nWhisper wrote this/);
});

test('decoding stops at shutdown and is not counted', async () => {
  await put('memo.wav', 'len=10');
  const run = start({ run: (_command, _args, { signal }) => new Promise((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(new ProgramError('stopped', 'ffmpeg', 'was stopped')));
    run.stop.abort();
  }) });
  assert.equal(await run.done, 0);
  assert.deepEqual([(await record('len=10')).state, (await record('len=10')).tries], ['waiting', 0]);
});

test('the plan is saved before the first piece runs', async () => {
  await put('long.wav', THREE);
  const seen: (unknown[] | null)[] = [];
  await runOnce({ run: async (command, args, options) => {
    if (command === FAKE_WHISPER) seen.push((await record(THREE)).plan);
    return fakeRun(command, args, options);
  } });
  assert.deepEqual(seen.map((plan) => plan?.length), [3, 3, 3]);
});

test('the store names the text file before that file is made', async () => {
  await put('memo.wav', 'len=10');
  const open = fs.promises.open;
  const seen: unknown[] = [];
  mock.method(fs.promises, 'open', async (...args: Parameters<typeof open>) => {
    if (String(args[0]).endsWith('memo.wav.txt') && args[1] === 'wx') seen.push((await record('len=10')).text);
    return open(...args);
  });
  syncBuiltinESMExports();
  try {
    await runOnce();
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(seen, [{ file: 'memo.wav.txt', written: false, made: null }]);
});

test('a restart neither writes the text twice nor brings a deleted one back', async () => {
  await put('memo.wav', 'len=10');
  await runOnce();
  await runOnce();
  assert.deepEqual(await listing(), ['memo.wav', 'memo.wav.txt']);
  await rm(path.join(dirs.drop, 'memo.wav.txt'));
  await runOnce();
  assert.deepEqual(await listing(), ['memo.wav']);
  assert.equal((await callsOf(dirs.model)).length, 1);
});

test('a stop between writing the text and recording it does not write it twice', async () => {
  await put('memo.wav', 'len=10');
  await runOnce();
  const file = path.join(itemDir('len=10'), 'record.json');
  const item = await record('len=10');
  await writeFile(file, JSON.stringify({ ...item, state: 'waiting', text: { ...item.text, written: false } }));
  await runOnce();
  assert.deepEqual(await listing(), ['memo.wav', 'memo.wav.txt']);
  assert.equal((await record('len=10')).state, 'done');
  assert.equal((await callsOf(dirs.model)).length, 1);
});

test('after three failures a note says what went wrong, and other recordings carry on', async () => {
  await put('a.wav', 'unreadable');
  await put('b.wav', 'len=10');
  const run = start();
  assert.equal(await run.done, 1);
  assert.deepEqual(await listing(), ['a.wav', 'a.wav.failed.txt', 'b.wav', 'b.wav.txt']);
  assert.equal(await read('a.wav.failed.txt'), 'Scribe could not make a text of "a.wav". It could not be read as a recording, so it may be damaged or something else. It tried 3 times and has stopped. To try again, delete this note.\n');
  assert.deepEqual([(await record('unreadable')).state, (await record('unreadable')).tries], ['failed', 3]);
  assert.equal(media.filter((args) => inputOf(args).startsWith(itemDir('unreadable'))).length, 3);
  media = [];
  assert.equal(await runOnce(), 1, 'it is still failed');
  assert.deepEqual(media, [], 'and not tried again');
});

test('deleting the note starts afresh from the last finished piece', async () => {
  await put('long.wav', THREE);
  await script(dirs.model, [{}, { exit: 1, stderr: 'no' }, { exit: 1, stderr: 'no' }, { noJson: true }, {}]);
  assert.equal(await runOnce(), 1);
  assert.deepEqual(await pieces(), [THREE_PIECES[0], THREE_PIECES[1], THREE_PIECES[1], THREE_PIECES[1]]);
  assert.match(await read('long.wav.failed.txt'), /Whisper finished but wrote no result/);
  await rm(path.join(dirs.drop, 'long.wav.failed.txt'));
  assert.equal(await runOnce(), 0);
  assert.deepEqual((await pieces()).slice(4), [THREE_PIECES[1], THREE_PIECES[2]]);
  assert.deepEqual(await listing(), ['long.wav', 'long.wav.txt']);
});

/** The drop folder goes away as soon as Whisper has begun, as a drive that loses its connection does. */
const away = () => path.join(dirs.root, 'away');
const losingTheFolder: RunProgram = async (command, args, options) => {
  if (command === FAKE_WHISPER) await rename(dirs.drop, away());
  return fakeRun(command, args, options);
};
const count = (event: string) => log.events().filter((e) => e === event).length;

test('a text that cannot be written is tried at each look without limit, and is not a failure', async () => {
  const ways: [string, () => void][] = [
    ['the folder can be read but not written to', () => { failing('open', (file, flag) => file.endsWith('.txt') && flag === 'wx', 'EACCES'); }],
    // a file made now could land in an empty folder that stands where the drive was
    ['the folder can be written to but not read', () => { failing('readdir', (dir) => dir === dirs.drop, 'EIO'); }],
  ];
  for (const [what, begin] of ways) {
    await put('memo.wav', 'len=10');
    const seen: string[][] = [];
    const run = start({
      onLog: (msg) => { if (msg === 'piece.done') begin(); },
      onSleep: async (sleeps) => {
        if (sleeps === 15) {
          stopFailing();
          seen.push(await listing());
          assert.deepEqual([(await record('len=10')).state, (await record('len=10')).tries], ['waiting', 0], what);
        }
        if (sleeps === 18) run.stop.abort();
      },
    }, { once: false });
    await run.done;
    assert.deepEqual(seen, [['memo.wav']], what);
    assert.deepEqual(await listing(), ['memo.wav', 'memo.wav.txt'], what);
    assert.deepEqual([count('text.not-written'), count('text.written')], [1, 1], `${what}: logged as it begins and as it ends`);
    assert.equal((await callsOf(dirs.model)).length, 1, 'and heard once');
    await fresh();
    log = logged();
  }
});

test('nothing is written into a drop folder that is on another drive than at the start', async () => {
  const real = fs.promises.stat;
  let elsewhere = false;
  // where a drive is taken away, the folder it was joined to is still there, empty, on the drive beneath
  mock.method(fs.promises, 'stat', async (...args: Parameters<typeof real>) => {
    const found = await real(...args);
    if (elsewhere && args[0] === dirs.drop) Object.assign(found, { dev: Number(found.dev) + 1 });
    return found;
  });
  syncBuiltinESMExports();
  await put('a.wav', 'unreadable');
  await put('b.wav', 'len=10');
  const seen: string[][] = [];
  const run = start({
    onLog: (msg) => { if (msg === 'watching') elsewhere = true; },
    onSleep: async (sleeps) => {
      if (sleeps === 8) {
        seen.push(await listing());
        elsewhere = false;
      }
      if (sleeps === 10) run.stop.abort();
    },
  }, { once: false });
  await run.done;
  assert.deepEqual(seen, [['a.wav', 'b.wav']]);
  assert.deepEqual(await listing(), ['a.wav', 'a.wav.failed.txt', 'b.wav', 'b.wav.txt']);
  const refused = log.lines.map((line) => JSON.parse(line)).filter(({ msg }) => msg.endsWith('.not-written'));
  assert.deepEqual(refused.map(({ msg }) => msg).sort(), ['note.not-written', 'text.not-written'], 'each once');
  for (const { error } of refused) assert.match(error, /another drive/);
});

test('a second reason for not writing a text is logged as well as the first', async () => {
  await put('memo.wav', 'len=10');
  const refuse = (code: string) => failing('open', (file, flag) => file.endsWith('.txt') && flag === 'wx', code);
  refuse('EACCES');
  assert.equal(await runOnce({ onSleep: (sleeps) => { if (sleeps === 3) { stopFailing(); refuse('EROFS'); } } }), 1);
  assert.deepEqual(log.lines.map((line) => JSON.parse(line)).filter(({ msg }) => msg === 'text.not-written').map(({ error }) => /E[A-Z]+/.exec(error)?.[0]), ['EACCES', 'EROFS']);
});

test('--once ends with 1 after five looks at a folder that cannot be read, and the next run delivers', async () => {
  await put('memo.wav', 'len=10');
  assert.equal(await runOnce({ run: losingTheFolder }), 1);
  // the look before the work still found it, and the five after did not
  assert.equal(count('drop.unreadable'), 5);
  assert.deepEqual([(await record('len=10')).state, (await record('len=10')).tries], ['waiting', 0]);
  await rename(away(), dirs.drop);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await listing(), ['memo.wav', 'memo.wav.txt']);
  assert.equal((await callsOf(dirs.model)).length, 1);
});

test('--once does not give up while a file is still settling, however many looks that takes', async () => {
  // a record that is a folder can never be read, so this run can only end by giving up
  await mkdir(path.join(dirs.store, 'items', 'a'.repeat(64), 'record.json'), { recursive: true });
  await put('memo.wav', 'len=10');
  const run = start({}, { everySeconds: 2 });
  assert.equal(await run.done, 1);
  assert.deepEqual(await listing(), ['memo.wav', 'memo.wav.txt']);
  assert.equal(run.sleeps(), 15 + 5, 'thirty seconds to settle, and then five looks');
});

test('--once waits for a file that cannot be read yet, and gives up on one the store cannot take', async () => {
  await mkdir(path.join(dirs.store, 'items', 'a'.repeat(64), 'record.json'), { recursive: true });
  await put('memo.wav', 'len=10');
  let held = 12;
  // a sync program has listed the file and not fetched it
  failing('open', (file, flag) => file === path.join(dirs.drop, 'memo.wav') && flag === 'r' && (held -= 1) >= 0, 'EIO');
  assert.equal(await runOnce(), 1);
  assert.ok((await listing()).includes('memo.wav.txt'));
  stopFailing();
  await fresh();
  await put('memo.wav', 'len=10');
  failing('open', (file) => file.endsWith('original.part'), 'ENOSPC');
  const run = start();
  assert.equal(await run.done, 1);
  assert.equal(run.sleeps(), 5);
});

test('--once goes on when the folder comes back in time', async () => {
  await put('memo.wav', 'len=10');
  let gone = 0;
  assert.equal(await runOnce({ run: losingTheFolder, onSleep: async () => {
    if (existsSync(away()) && (gone += 1) === 4) await rename(away(), dirs.drop);
  } }), 0);
  assert.deepEqual(await listing(), ['memo.wav', 'memo.wav.txt']);
});

test('a folder that goes away between the look and the search for a note does not count as the note deleted', async () => {
  await put('a.wav', 'unreadable');
  await runOnce();
  const real = fs.promises.lstat;
  // the folder is there when it is listed, and gone when the note is looked for
  mock.method(fs.promises, 'lstat', async (...args: Parameters<typeof real>) => {
    if (String(args[0]).endsWith('.failed.txt')) throw Object.assign(new Error('gone'), { code: 'ENOENT', syscall: 'lstat' });
    return real(...args);
  });
  syncBuiltinESMExports();
  assert.equal(await runOnce(), 1);
  assert.equal(count('item.retry'), 0);
});

test('a program that someone else keeps ending is a failure like any other', async () => {
  await put('memo.wav', 'len=10');
  assert.equal(await runOnce({ run: async (command, args, options) => {
    if (command !== FAKE_WHISPER) return fakeRun(command, args, options);
    return runProgram({ program: process.execPath, lead: ['-e', 'process.kill(process.pid, "SIGTERM"); setInterval(() => {}, 1000)', '--'] }, args, options);
  } }), 1);
  assert.equal((await record('len=10')).tries, 3);
  assert.deepEqual(await listing(), ['memo.wav', 'memo.wav.failed.txt']);
});

/** Leaves a kept copy with no record, as a crash can, and with or without what it was called. */
async function loseRecord(name: string, content: string, called: boolean): Promise<void> {
  await put(name, content);
  await runOnce({ run: async () => { throw new ProgramError('missing', 'ffmpeg', 'could not be started'); } }).catch(() => {});
  await rm(path.join(itemDir(content), 'record.json'));
  if (!called) await rm(path.join(itemDir(content), 'taken.json'));
}

test('a recording whose record is lost is done from the kept copy, though the dropped file has gone', async () => {
  for (const [called, name] of [[true, 'memo.wav'], [false, `recording ${sha('len=10').slice(0, 12)}.wav`]] as const) {
    await loseRecord('memo.wav', 'len=10', called);
    await rm(path.join(dirs.drop, 'memo.wav'));
    assert.equal(await runOnce(), 0);
    assert.deepEqual(await listing(), [`${name}.txt`]);
    await fresh();
  }
});

test('a recording that has lost its record and its name waits for its file to be seen, and takes the name and date from that', async () => {
  await loseRecord('memo.wav', 'len=10', false);
  await utimes(path.join(dirs.drop, 'memo.wav'), 1_600_000_000, 1_600_000_000);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await listing(), ['memo.wav', 'memo.wav.txt']);
  assert.match(await read('memo.wav.txt'), /Recording: memo\.wav\n.*\nDate: 2020-09-1[34]\n/);
});

test('a recording with no name waits for the files that were there when it was found, and for no later ones', async () => {
  await loseRecord('memo.wav', 'len=10', false);
  await rm(path.join(dirs.drop, 'memo.wav'));
  await put('first.wav', 'len=20');
  const nameless = `recording ${sha('len=10').slice(0, 12)}.wav.txt`;
  const seen: boolean[] = [];
  const run = start({ onSleep: async (sleeps) => {
    seen.push((await listing()).includes(nameless));
    // there is always a file that has just been dropped
    await put(`later ${sleeps}.wav`, `len=${sleeps}`);
    if (sleeps === 4) run.stop.abort();
  } }, { once: false });
  await run.done;
  assert.deepEqual(seen, [false, true, true, true]);
  assert.equal(count('item.held'), 1);
});

test('a recording with no name waits while the drop folder cannot be read', async () => {
  await loseRecord('memo.wav', 'len=10', false);
  let left = 2;
  failing('readdir', (dir) => dir === dirs.drop && (left -= 1) >= 0, 'EIO');
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await listing(), ['memo.wav', 'memo.wav.txt']);
});

test('tries are counted afresh after each finished piece', async () => {
  await put('long.wav', THREE);
  const no = { exit: 1 };
  await script(dirs.model, [no, no, {}, no, no, {}, no, no, {}]);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await listing(), ['long.wav', 'long.wav.txt']);
  await put('other.wav', 'len=1500');
  await rm(`${dirs.model}.calls`);
  await script(dirs.model, [no, no, {}, no, no, no]);
  assert.equal(await runOnce(), 1, 'three on one piece are still three');
  assert.deepEqual([(await record('len=1500')).tries, (await record('len=1500')).finished.length], [3, 1]);
});

test('a recording with the longest name there can be gets its text, or its note', async () => {
  const long = (letter: string) => `${letter.repeat(251)}.wav`;
  await put(long('a'), 'len=10');
  await put(long('b'), 'unreadable');
  assert.equal(await runOnce(), 1);
  const id = (content: string) => sha(content).slice(0, 12);
  assert.deepEqual((await listing()).filter((name) => name.endsWith('.txt')), [`${'a'.repeat(238)}~${id('len=10')}.txt`, `${'b'.repeat(231)}~${id('unreadable')}.failed.txt`]);
  await rm(path.join(dirs.drop, `${'b'.repeat(231)}~${id('unreadable')}.failed.txt`));
  media = [];
  await runOnce();
  assert.equal(decodes().length, 3, 'deleting the shortened note starts it afresh');
});

test('two failures and then a success leave no note', async () => {
  await put('memo.wav', 'len=10');
  await script(dirs.model, [{ exit: 1 }, { exit: 1 }, {}]);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await listing(), ['memo.wav', 'memo.wav.txt']);
});

test('a record held for a moment by another program, at any read of it, changes nothing', async () => {
  let reads = Infinity;
  let nth = 0;
  while (reads > nth) {
    nth += 1;
    reads = 0;
    await put('memo.wav', 'len=10');
    failing('readFile', (file) => file.endsWith('record.json') && (reads += 1) === nth);
    assert.equal(await runOnce(), 0, `read ${nth}`);
    stopFailing();
    assert.deepEqual(await listing(), ['memo.wav', 'memo.wav.txt']);
    await fresh();
  }
  assert.ok(nth > 5, `only ${nth} reads were tried`);
});

test('trouble with one recording\'s files never stops the others, whichever step it hits', async () => {
  const steps: [string, Parameters<typeof failing>][] = [
    ['reading its record', ['readFile', (file) => file === path.join(itemDir('unreadable'), 'record.json') && existsSync(file), 'EACCES']],
    ['saving its record after a failure', ['rename', (file) => file === path.join(itemDir('unreadable'), 'record.json') && existsSync(file), 'EACCES']],
    ['emptying its work folder', ['readdir', (dir) => dir === path.join(itemDir('unreadable'), 'work'), 'EACCES']],
    ['making its failure note', ['open', (file) => file.endsWith('a.wav.failed.txt'), 'EACCES']],
  ];
  for (const [what, args] of steps) {
    await put('a.wav', 'unreadable');
    await put('b.wav', 'len=10');
    const hits = failing(...args);
    assert.equal(await runOnce(), 1, what);
    stopFailing();
    assert.ok(hits.length > 0, `${what} was reached`);
    assert.ok((await listing()).includes('b.wav.txt'), `the other is done after trouble ${what}`);
    // once the trouble has passed, the next run takes up where it was
    assert.equal(await runOnce(), 1, what);
    assert.ok((await listing()).includes('a.wav.failed.txt'), `the note is there after trouble ${what}`);
    await fresh();
  }
});

test('trouble looking for a failure note neither stops the loop nor starts the recording afresh', async () => {
  await put('a.wav', 'unreadable');
  await runOnce();
  await rm(path.join(dirs.drop, 'a.wav.failed.txt'));
  await put('b.wav', 'len=10');
  media = [];
  const hits = failing('lstat', (file) => file.endsWith('a.wav.failed.txt'), 'EACCES');
  assert.equal(await runOnce(), 1);
  assert.ok(hits.length > 0);
  assert.ok((await listing()).includes('b.wav.txt'));
  assert.equal(decodes().length, 1, 'only the new one was worked on');
});

test('the list of items failing to open is looked at again, not the end of the run', async () => {
  await put('a.wav', 'len=10');
  let left = 2;
  failing('readdir', (dir) => dir === path.join(dirs.store, 'items') && (left -= 1) >= 0, 'EACCES');
  assert.equal(await runOnce(), 0);
  assert.ok((await listing()).includes('a.wav.txt'));
});

test('a program that is not there stops the run and counts against no recording', async () => {
  await put('memo.wav', 'len=10');
  const whisper = { program: path.join(dirs.root, 'no-whisper'), lead: [] };
  await assert.rejects(start({}, { whisper }).done, (e: unknown) => e instanceof ProgramError && e.fault === 'missing');
  assert.equal((await record('len=10')).tries, 0);
  assert.deepEqual(await listing(), ['memo.wav']);
});

test('without --once it goes on looking, and takes what is dropped later', async () => {
  const run = start({ onSleep: async (sleeps) => {
    if (sleeps === 3) await put('late.wav', 'len=10');
    if (sleeps === 8) run.stop.abort();
  } }, { once: false });
  assert.equal(await run.done, 0);
  assert.deepEqual(await listing(), ['late.wav', 'late.wav.txt']);
});

test('--once also waits for a file dropped while another was being done', async () => {
  await put('first.wav', 'len=10');
  let dropped = false;
  await runOnce({ run: async (command, args, options) => {
    if (command === FAKE_WHISPER && !dropped) {
      dropped = true;
      await put('second.wav', 'len=20');
    }
    return fakeRun(command, args, options);
  } });
  assert.deepEqual(await listing(), ['first.wav', 'first.wav.txt', 'second.wav', 'second.wav.txt']);
});

test('--once with nothing to do ends at once', async () => {
  const run = start();
  assert.equal(await run.done, 0);
  assert.equal(run.sleeps(), 0);
});

test('a second scribe on one store is refused while the first is running', async () => {
  let second: Promise<unknown> = Promise.resolve();
  const first = start({ onSleep: async () => {
    second = assert.rejects(runOnce(), (e: unknown) => e instanceof Locked);
    await second;
    first.stop.abort();
  } }, { once: false });
  await first.done;
  await second;
  assert.equal(await runOnce(), 0, 'and let in once the first has ended');
});

test('the log holds no words, and only the end of what whisper-cli said on stderr', async () => {
  await put('memo.wav', 'len=10');
  await put('other.wav', 'len=20');
  await script(dirs.model, [
    { exit: 1, stderr: `${'H'.repeat(400)}${'T'.repeat(500)}`, stdout: 'Kessendry on stdout\n' },
    // V8 quotes the input in this kind of parse error, so the message must not be passed on
    { rawJson: 'Kessendry is not JSON' },
    { segments: [[0, 9000, 'Kessendry in a segment']], stdout: 'Kessendry again\n' },
  ]);
  await runOnce();
  const all = log.lines.join('');
  assert.match(all, /T{500}/);
  assert.doesNotMatch(all, /H|Kessendry/);
  assert.equal((await listing()).filter((n) => n.endsWith('.txt')).length, 2);
});

test('the log names no dropped file and no path, whatever goes wrong', async () => {
  const ffmpegSays: RunProgram = async (command, args, options) => {
    if (command === FFMPEG && (await readFile(inputOf(args), 'utf8')) === 'unreadable') {
      return runProgram({ program: process.execPath, lead: ['-e', 'console.error(process.argv.slice(1).join(" "), "x".repeat(400)); process.exit(1)', '--'] }, args, options);
    }
    return fakeRun(command, args, options);
  };
  const steps: [string, Parameters<typeof failing> | null][] = [
    ['nothing', null],
    ['reading a dropped file', ['open', (file, flag) => file.endsWith('one.wav') && flag === 'r', 'EIO']],
    ['listing the folder', ['readdir', (dir) => dir === dirs.drop, 'EIO']],
    ['writing a text', ['open', (file, flag) => file.endsWith('.txt') && flag === 'wx', 'EACCES']],
    ['reading a record', ['readFile', (file) => file.endsWith('record.json'), 'EACCES']],
  ];
  for (const [what, args] of steps) {
    await put('Kessendry one.wav', 'len=10');
    await put('Kessendry two.wav', 'unreadable');
    await put('Kessendry three.Oriel Vantablum', '');
    if (args) failing(...args);
    await runOnce({ run: ffmpegSays });
    stopFailing();
    const all = log.lines.join('');
    assert.ok(log.lines.length > 3, what);
    assert.doesNotMatch(all, /Kessendry|Vantablum/i, what);
    assert.equal(all.includes(JSON.stringify(dirs.root).slice(1, -1)), false, `no path after trouble ${what}`);
    await fresh();
  }
});

test('nothing outside a work folder is deleted', async () => {
  const tree = async (dir: string): Promise<string[]> => {
    const all = await readdir(dir, { recursive: true, withFileTypes: true });
    return all.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).filter((file) => path.basename(path.dirname(file)) !== 'work');
  };
  await put('long.wav', THREE);
  await put('bad.wav', 'unreadable');
  await put('other.pdf', 'not a recording');
  await runOnce();
  const before = await tree(dirs.root);
  await rm(path.join(dirs.drop, 'bad.wav.failed.txt'));
  await put('memo.wav', 'len=10');
  await runOnce();
  const after = new Set(await tree(dirs.root));
  assert.deepEqual(before.filter((file) => !after.has(file) && !file.endsWith('failed.txt')), []);
});
