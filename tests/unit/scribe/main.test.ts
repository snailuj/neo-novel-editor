import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, readdir, readFile, writeFile } from 'node:fs/promises';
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
    assert.deepEqual(await readdir(path.join(dirs.store, 'work')), [], 'the lock is let go');
  });
}
