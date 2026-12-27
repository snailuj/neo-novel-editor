// Stops scribe at every step it takes on the disk, starts it again, and compares what is
// left with a run that was never stopped. To stop is to freeze the disk: from that step on
// every call fails, so nothing scribe does afterwards can leave a trace, as when it is killed.
import assert from 'node:assert/strict';
import fs, { closeSync, existsSync, openSync, readdirSync, readFileSync, truncateSync, writeFileSync, writeSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Config } from '../../../src/scribe/config.ts';
import { ProgramError, type RunProgram } from '../../../src/scribe/exec.ts';
import { audioReader } from '../../../src/scribe/reader.ts';
import { watch } from '../../../src/scribe/run.ts';
import { folder, logged, sha, wavHeader } from './support.ts';

type Call = (...args: unknown[]) => unknown;

/** Where to stop: ahead of the nth step, or half way through it if it writes. */
interface Stop { at: number; half: boolean }
interface Step { name: string; writes: boolean }

let steps: Step[] = [];
let stop: Stop | null = null;
let frozen = false;
let onStop = () => {};

/** Counts a step, and says whether to do only half of it. Throws where the disk is frozen. */
function step(name: string, writes = false): boolean {
  if (!frozen) {
    steps.push({ name, writes });
    if (stop?.at !== steps.length) return false;
    frozen = true;
    onStop();
    if (stop.half) return true;
  }
  throw new Error('scribe has been stopped');
}

const undo: (() => void)[] = [];
/** Puts a step ahead of every function of `owner`, so that a call scribe takes up later is counted too. */
function count(owner: Record<string, unknown>, prefix: string): void {
  for (const name of Object.getOwnPropertyNames(owner)) {
    const real = Object.getOwnPropertyDescriptor(owner, name)!.value as Call;
    // a stopped program's files are closed for it
    if (typeof real !== 'function' || ['constructor', 'getAsyncId', 'close'].includes(name)) continue;
    owner[name] = async function (this: unknown, ...args: unknown[]) {
      if (!step(prefix + name, prefix === 'file.' && /^write/.test(name))) return real.apply(this, args);
      const [content] = args as [string | Buffer];
      await real.call(this, content.slice(0, content.length / 2));
      throw new Error('scribe has been stopped');
    };
    undo.push(() => { owner[name] = real; });
  }
}
before(async () => {
  const any = await fs.promises.open(import.meta.filename, 'r');
  await any.close();
  count(Object.getPrototypeOf(any), 'file.');
  count(fs.promises as unknown as Record<string, unknown>, '');
  syncBuiltinESMExports();
});
after(() => {
  for (const act of undo) act();
  syncBuiltinESMExports();
});

/** Writes what a program would, with a step before it and one half way. */
function output(file: string, content: Buffer, size: number): void {
  step('program begins');
  const handle = openSync(file, 'w');
  try {
    writeSync(handle, content);
    step('program half done');
  } finally {
    closeSync(handle);
  }
  truncateSync(file, size);
}

// what is dropped says how many seconds of sound are in it
const run: RunProgram = async (command, args) => {
  if (command.program === 'whisper') {
    const heard = readFileSync(args[args.indexOf('-f') + 1]).length - 44;
    const json = Buffer.from(JSON.stringify({ transcription: [{ offsets: { from: 0, to: 1000 }, text: ` ${heard / 32_000} s heard` }] }));
    output(`${args[args.indexOf('-of') + 1]}.json`, json, json.length);
  } else if (!args.includes('null')) {
    const seconds = Number(readFileSync(args[args.indexOf('-i') + 1], 'utf8'));
    if (!seconds) {
      step('program begins');
      throw new ProgramError('failed', 'ffmpeg', 'exited with code 1', 1);
    }
    output(args.at(-1)!, wavHeader(seconds * 32_000), 44 + seconds * 32_000);
  }
  return { stdout: '', stderr: '' };
};

type Dirs = Awaited<ReturnType<typeof folder>>;

/** One run of scribe over the folders, to its end or to where it is stopped. */
async function live({ drop, store, model }: Dirs, until: Stop | null): Promise<{ code: number | null; steps: Step[] }> {
  const ended = new AbortController();
  const config: Config = {
    drop, store, model, whisper: { program: 'whisper', lead: [] }, ffmpeg: { program: 'ffmpeg', lead: [] },
    claude: null, claudeModel: 'sonnet', hint: null, language: 'en', threads: null, vadModel: null, everySeconds: 60, once: true,
  };
  let clock = Date.UTC(2026, 4, 3);
  let looks = 0;
  steps = [];
  stop = until;
  onStop = () => ended.abort();
  try {
    const code = await watch(config, {
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        looks += 1;
        // a loop that never ends must fail the test rather than hang it
        if (looks > 30) ended.abort();
      },
      log: logged().log, readers: [audioReader], run, signal: ended.signal,
    }).catch((e) => {
      if (!frozen) throw e;
      return null;
    });
    assert.equal(frozen, until !== null, 'it was stopped where it should be');
    assert.ok(looks <= 30, 'it ended by itself');
    return { code, steps: [...steps] };
  } finally {
    stop = null;
    frozen = false;
  }
}

/** Everything that is left, but for when it was done, which file on the disk it is, and the temporary files a stop leaves in the store. */
function left({ drop, store }: Dirs, content: string) {
  const files = (dir: string) => readdirSync(dir).filter((name) => !name.startsWith('.neo-tmp-')).sort();
  const item = path.join(store, 'items', sha(content));
  const { firstSeen: _, text, note, ...record } = JSON.parse(readFileSync(path.join(item, 'record.json'), 'utf8'));
  const beside = Object.fromEntries(files(drop).map((name) => [name, readFileSync(path.join(drop, name), 'utf8')]));
  return { beside, record, output: { ...(text ?? note), made: null }, kept: files(item), work: files(path.join(item, 'work')) };
}
type Left = ReturnType<typeof left>;

/**
 * The one difference a stop may make. Between making the file and saving which file it is,
 * scribe cannot tell its own empty file from someone else's afterwards, so it leaves that
 * alone and writes the next name.
 */
function wanted(whole: Left, { drop, store }: Dirs, content: string): Left {
  const { file } = whole.output;
  const record = path.join(store, 'items', sha(content), 'record.json');
  if (!existsSync(record) || !existsSync(path.join(drop, file)) || readFileSync(path.join(drop, file)).length > 0) return whole;
  const saved = JSON.parse(readFileSync(record, 'utf8'));
  if ((saved.text ?? saved.note).made !== null) return whole;
  const second = file.replace(/\.txt$/, ' (2).txt');
  return { ...whole, beside: { ...whole.beside, [file]: '', [second]: whole.beside[file] }, output: { ...whole.output, file: second } };
}

const cases = [
  { what: 'a recording in two pieces', content: '601', code: 0, beside: ['memo.wav', 'memo.wav.txt'], least: 100 },
  { what: 'a recording that fails', content: 'not sound', code: 1, beside: ['memo.wav', 'memo.wav.failed.txt'], least: 60 },
];
for (const { what, content, code, beside, least } of cases) {
  test(`stopped at any step and started again, ${what} ends as if it had never been stopped`, async () => {
    const begin = async () => {
      const dirs = await folder();
      const dropped = path.join(dirs.drop, 'memo.wav');
      writeFileSync(dropped, content);
      fs.utimesSync(dropped, 1_600_000_000, 1_600_000_000);
      return dirs;
    };
    const first = await begin();
    const clean = await live(first, null);
    const whole = left(first, content);
    await first.remove();
    assert.equal(clean.code, code);
    assert.deepEqual([Object.keys(whole.beside), whole.work], [beside, []]);
    assert.ok(clean.steps.length >= least, `only ${clean.steps.length} steps`);

    const stops = clean.steps.flatMap(({ writes }, i): Stop[] => [{ at: i + 1, half: false }, ...(writes ? [{ at: i + 1, half: true }] : [])]);
    for (const at of stops) {
      const dirs = await begin();
      const where = `stopped ${at.half ? 'half way through' : 'ahead of'} step ${at.at}, ${clean.steps[at.at - 1].name}`;
      await live(dirs, at);
      const want = wanted(whole, dirs, content);
      assert.equal((await live(dirs, null)).code, code, where);
      assert.deepEqual(left(dirs, content), want, where);
      await dirs.remove();
    }
  });
}
