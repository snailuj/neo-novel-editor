import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, test } from 'node:test';
import { Locked, takeLock } from '../../../src/scribe/lock.ts';
import { folder, logged } from './support.ts';

const HOLDER = fileURLToPath(new URL('lock-holder.ts', import.meta.url));

let dirs: Awaited<ReturnType<typeof folder>>;
let children: ChildProcess[];
const held = new Set<() => Promise<void>>();
beforeEach(async () => {
  dirs = await folder();
  children = [];
});
afterEach(async () => {
  for (const child of children.filter((c) => c.exitCode === null && c.signalCode === null)) {
    child.kill('SIGKILL');
    await once(child, 'exit');
  }
  for (const release of held) await release();
  await dirs.remove();
});

/** Takes the lock, to be let go after the test at the latest: one left behind would keep the test run from ending. */
async function take(store: string): Promise<() => Promise<void>> {
  const letGo = await takeLock(store, logged().log);
  const release = async () => {
    if (!held.delete(release)) return;
    await letGo();
  };
  held.add(release);
  return release;
}

const isLocked = (e: unknown) => e instanceof Locked;

/** Another process that says it is ready, tries for the lock on `go`, says "held" or "refused", and holds on until it is killed. */
function rival() {
  const child = spawn(process.execPath, [HOLDER], { stdio: ['pipe', 'pipe', 'inherit'] });
  children.push(child);
  const said: string[] = [];
  child.stdout.setEncoding('utf8').on('data', (text: string) => { said.push(...text.split('\n').filter(Boolean)); });
  const line = async (n: number) => {
    while (said.length <= n) await once(child.stdout, 'data');
    return said[n];
  };
  let asked = 0;
  return {
    child,
    ready: () => line(0),
    go: (store: string, at = 0) => {
      child.stdin.write(`${JSON.stringify({ store, at })}\n`);
      asked += 1;
      return line(asked);
    },
  };
}

test('one at a time holds a store, and it can be taken again once let go', async () => {
  const release = await take(dirs.store);
  await assert.rejects(take(dirs.store), isLocked);
  await release();
  await (await take(dirs.store))();
  assert.deepEqual(await readdir(dirs.store), [], 'nothing is left in the store');
});

test('two stores do not get in each other\'s way', async () => {
  const other = path.join(dirs.root, 'other');
  await mkdir(other);
  const releases = [await take(dirs.store), await take(other)];
  for (const release of releases) await release();
});

test('one store reached by two paths is one store', async (t) => {
  const linked = path.join(dirs.root, 'linked');
  try {
    await symlink(dirs.store, linked, 'junction');
  } catch (e) {
    t.skip(`links cannot be made here: ${(e as NodeJS.ErrnoException).code}`);
    return;
  }
  const release = await take(dirs.store);
  await assert.rejects(take(linked), isLocked);
  await release();
});

test('a store held by another process is refused, and free the moment that process is killed', async () => {
  const holder = rival();
  for (let trial = 0; trial < 5; trial += 1) {
    const other = trial === 0 ? holder : rival();
    await other.ready();
    assert.equal(await other.go(dirs.store), 'held');
    await assert.rejects(take(dirs.store), isLocked);
    other.child.kill('SIGKILL');
    await once(other.child, 'exit');
    await (await take(dirs.store))();
  }
});

test('of two processes that start together, exactly one holds the store', async () => {
  const pair = [rival(), rival()];
  await Promise.all(pair.map((one) => one.ready()));
  for (let trial = 0; trial < 60; trial += 1) {
    const store = path.join(dirs.root, `store-${trial}`);
    await mkdir(store);
    const at = Date.now() + 15;
    assert.deepEqual((await Promise.all(pair.map((one) => one.go(store, at)))).sort(), ['held', 'refused'], `trial ${trial}`);
  }
});
