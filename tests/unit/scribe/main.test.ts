import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, test } from 'node:test';
import { openStore } from '../../../src/scribe/store.ts';
import { folder, logged, sha, stampedWav } from './support.ts';

const MAIN = fileURLToPath(new URL('../../../src/scribe/main.ts', import.meta.url));

let dirs: Awaited<ReturnType<typeof folder>>;
beforeEach(async () => { dirs = await folder(); });
afterEach(() => dirs.remove());

const usual = () => [MAIN, '--drop', dirs.drop, '--store', dirs.store, '--model', dirs.model];
const lines = (text: string) => text.split('\n').filter(Boolean).map((line) => JSON.parse(line));

test('--once over an empty drop folder ends with 0', () => {
  const run = spawnSync(process.execPath, [...usual(), '--once'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual(lines(run.stdout).map((l) => l.msg), ['watching', 'stopped']);
});

test('a setup that cannot work ends with 1 and says why', () => {
  const run = spawnSync(process.execPath, [...usual(), '--every', 'soon'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  const [line] = lines(run.stdout);
  assert.deepEqual([line.level, line.msg], ['error', 'failed']);
  assert.match(line.message, /--every/);
});

// Windows delivers no signal to another process, and cannot run a shell script by path.
const posix = { skip: process.platform === 'win32' && 'needs POSIX signals and shell scripts' };

test('it ends when told to, though a read of a dropped file never comes back', posix, async () => {
  await writeFile(path.join(dirs.drop, 'memo.wav'), 'synthetic');
  const pipe = path.join(dirs.root, 'pipe');
  assert.equal(spawnSync('mkfifo', [pipe]).status, 0);
  const reached = path.join(dirs.root, 'reached');
  // opening a pipe that nobody writes to blocks a thread of node's for good, as a drive that never answers does
  const preload = path.join(dirs.root, 'preload.mjs');
  await writeFile(preload, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const { open } = fs.promises;
    fs.promises.open = (file, ...rest) => {
      if (!String(file).endsWith('memo.wav')) return open(file, ...rest);
      fs.writeFileSync(${JSON.stringify(reached)}, '');
      return open(${JSON.stringify(pipe)}, 'r');
    };
    syncBuiltinESMExports();
    const now = Date.now;
    let ahead = 0;
    Date.now = () => now() + (ahead += 40_000);
  `);
  const program = spawn(process.execPath, ['--import', preload, ...usual(), '--every', '1'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  program.stdout.setEncoding('utf8').on('data', (text: string) => { out += text; });
  const ended = once(program, 'exit');
  try {
    while (!existsSync(reached)) await new Promise((resolve) => setTimeout(resolve, 20));
    program.kill('SIGTERM');
    const inTime = await Promise.race([ended.then(() => true), new Promise((resolve) => { setTimeout(() => resolve(false), 15_000).unref(); })]);
    assert.equal(inTime, true);
    assert.deepEqual(lines(out).map((l) => l.msg), ['watching', 'closing', 'stopped', 'read.abandoned']);
  } finally {
    program.kill('SIGKILL');
  }
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  test(`${signal} kills whisper-cli and ends the program, and the piece is not counted`, posix, async () => {
    const tool = async (name: string, body: string) => {
      const file = path.join(dirs.root, name);
      await writeFile(file, `#!/bin/sh\n${body}\n`);
      await chmod(file, 0o755);
      return file;
    };
    const pidFile = path.join(dirs.root, 'whisper.pid');
    const whisper = await tool('whisper', `echo $$ > '${pidFile}'\nexec sleep 100`);
    const sound = path.join(dirs.root, 'sound.wav');
    await stampedWav(sound, 10);
    const ffmpeg = await tool('ffmpeg', `for out; do :; done\ncp '${sound}' "$out"`);
    // a recording already in the store is worked on at once, without the wait for it to settle
    const store = await openStore(dirs.store, logged().log, Date.now);
    const source = path.join(dirs.drop, 'memo.wav');
    await writeFile(source, 'synthetic');
    await store.keep(source, sha('synthetic'), { name: 'memo.wav', size: 9, modified: 0 });

    const program = spawn(process.execPath, [...usual(), '--whisper', whisper, '--ffmpeg', ffmpeg], { stdio: 'ignore' });
    const ended = once(program, 'exit');
    try {
      while (!existsSync(pidFile) || !(await readFile(pidFile, 'utf8')).endsWith('\n')) await new Promise((resolve) => setTimeout(resolve, 20));
      const child = Number(await readFile(pidFile, 'utf8'));
      program.kill(signal);
      assert.deepEqual(await ended, [0, null]);
      assert.throws(() => process.kill(child, 0), 'whisper-cli has exited');
    } finally {
      program.kill('SIGKILL');
    }
    assert.equal((await store.load(sha('synthetic')))!.tries, 0);
  });
}

test('a photo is read when --claude is given', posix, async () => {
  const tool = async (name: string, body: string) => {
    const file = path.join(dirs.root, name);
    await writeFile(file, `#!/bin/sh\n${body}\n`);
    await chmod(file, 0o755);
    return file;
  };
  const ffmpeg = await tool('ffmpeg', 'for out; do :; done\necho picture > "$out"');
  const says = (result: string) => `printf '%s\\n' '${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result })}'`;
  const claude = await tool('claude', `if grep -q 'shown four times'; then ${says('{"upright": "top left"}')}; else ${says('<page>\nwords on a page\n</page>')}; fi`);
  const store = await openStore(dirs.store, logged().log, Date.now);
  const source = path.join(dirs.drop, 'page.jpg');
  await writeFile(source, 'synthetic');
  await store.keep(source, sha('synthetic'), { name: 'page.jpg', size: 9, modified: 0 });
  const run = spawnSync(process.execPath, [...usual(), '--ffmpeg', ffmpeg, '--claude', claude, '--once'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(await readFile(path.join(dirs.drop, 'page.jpg.txt'), 'utf8'), /^words on a page\n/);
});
