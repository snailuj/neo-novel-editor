import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Locked, takeLock } from '../../../src/scribe/lock.ts';
import { folder, logged } from './support.ts';

let dirs: Awaited<ReturnType<typeof folder>>;
let lock: string;
beforeEach(async () => {
  dirs = await folder();
  lock = path.join(dirs.store, 'work', 'lock');
  await mkdir(path.dirname(lock));
});
afterEach(() => dirs.remove());

const held = async () => Number(await readFile(lock, 'utf8'));

test('the lock holds this process id, and release removes it', async () => {
  const log = logged();
  const release = await takeLock(dirs.store, log.log);
  assert.equal(await held(), process.pid);
  await release();
  assert.equal(existsSync(lock), false);
  assert.deepEqual(log.lines, []);
});

test('a lock whose process is running is refused', async () => {
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  try {
    await writeFile(lock, String(other.pid));
    await assert.rejects(takeLock(dirs.store, logged().log), (e: unknown) => e instanceof Locked && e.message.includes(String(other.pid)));
    assert.equal(await held(), other.pid);
  } finally {
    other.kill('SIGKILL');
    await once(other, 'exit');
  }
});

test('a lock whose process is gone is taken over, and that is logged', async () => {
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  for (const left of [String(gone), '', 'garbage']) {
    await writeFile(lock, left);
    const log = logged();
    const release = await takeLock(dirs.store, log.log);
    assert.equal(await held(), process.pid, `over ${JSON.stringify(left)}`);
    assert.deepEqual(log.events(), ['lock.taken-over']);
    await release();
  }
});

test('release leaves a lock that another process has since taken', async () => {
  const release = await takeLock(dirs.store, logged().log);
  await writeFile(lock, '999999');
  await release();
  assert.equal(await held(), 999999);
});
