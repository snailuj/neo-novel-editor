// The server's disk under faults: which calls a fault strikes, and what a dead server's calls do.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp, { open, rename, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { kindOf, newLife, within, type Life } from './lib/disk.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-fuzz-disk-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const dirs = { library: path.join(root, 'repo', 'lib'), state: path.join(root, 'state') };
for (const d of [dirs.library, dirs.state, path.join(root, 'other')]) fs.mkdirSync(d, { recursive: true });

const file = (dir: string, name: string) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, 'x');
  return p;
};
const moveIn = (life: Life, name: string) => within(life, () => rename(file(dirs.state, `.neo-tmp-${name}`), path.join(dirs.state, name)));
const codeOf = (work: Promise<unknown>) => work.then(() => 'ok', (e: NodeJS.ErrnoException) => e.code);
const settles = (work: Promise<unknown>) => Promise.race([work.then(() => 'settled', () => 'settled'), new Promise((resolve) => { setTimeout(() => resolve('silent'), 30); })]);

test('the next nth rename under the server\'s folders fails, once', async () => {
  const life = newLife(dirs);
  life.fault = { mode: 'fail', after: 1, code: 'ENOSPC', times: 1 };
  await within(life, async () => { await (await open(file(dirs.state, 'a'), 'r')).close(); await unlink(file(dirs.state, 'b')); });
  await within(life, () => rename(file(path.join(root, 'other'), 'c'), path.join(root, 'other', 'd')));
  assert.equal(await codeOf(rename(file(dirs.state, 'e'), path.join(dirs.state, 'f'))), 'ok', 'a call no server made');
  assert.equal(await codeOf(moveIn(life, 'state.json')), 'ok', 'the first rename passes');
  assert.equal(await codeOf(moveIn(life, 'merge-pending.json')), 'ENOSPC');
  assert.equal(await codeOf(moveIn(life, 'merge-pending.json')), 'ok');
  assert.deepEqual([life.struck, life.fault, life.dead], [['fail rename marker'], null, false]);
});

test('an EPERM stays on the same target for as many tries as asked', async () => {
  const life = newLife(dirs);
  life.fault = { mode: 'fail', after: 0, code: 'EPERM', times: 3 };
  const tries: unknown[] = [];
  for (let n = 0; n < 2; n += 1) tries.push(await codeOf(moveIn(life, 'state.json')));
  tries.push(await codeOf(moveIn(life, 'other.json')));
  for (let n = 0; n < 2; n += 1) tries.push(await codeOf(moveIn(life, 'state.json')));
  assert.deepEqual(tries, ['EPERM', 'EPERM', 'ok', 'EPERM', 'ok']);
});

test('a server that dies at its nth file call hears nothing back, then or later', async () => {
  let died = 0;
  const life = newLife(dirs, () => { died += 1; });
  life.fault = { mode: 'die', after: 2 };
  await within(life, async () => { await unlink(file(dirs.state, 'a')); await (await open(file(dirs.state, 'b'), 'r')).close(); });
  const struck = within(life, () => unlink(file(dirs.state, 'merge-pending.json')));
  assert.equal(await settles(struck), 'silent');
  assert.equal(fs.existsSync(path.join(dirs.state, 'merge-pending.json')), true, 'the call was not made');
  assert.equal(await settles(moveIn(life, 'state.json')), 'silent');
  assert.equal(await settles(within(life, () => fsp.open(file(dirs.state, 'c'), 'r'))), 'silent');
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual([died, life.dead, life.struck], [1, true, ['die unlink marker removal']]);
  assert.equal(await settles(moveIn(newLife(dirs), 'state.json')), 'settled', 'a new server is heard');
});

test('each file a server writes has a name of its own', () => {
  const name = (op: 'open' | 'rename' | 'unlink', dir: string, rel: string, flags = 'r') => kindOf(dirs, op, path.join(dir, ...rel.split('/')), flags);
  assert.deepEqual([
    name('rename', dirs.library, '.neo/book-a/chapters/c1.json'), name('rename', dirs.library, '.neo/sync-report.json'),
    name('rename', dirs.state, 'merge-pending.json'), name('rename', dirs.library, 'book-a/chapters/c1.html'),
    name('rename', dirs.state, 'state.json'), name('rename', dirs.state, 'merges/ab12.json'), name('unlink', dirs.state, 'merge-pending.json'),
    name('rename', dirs.library, 'notes.md'), name('open', dirs.library, 'book-a/.neo-tmp-1', 'wx'), name('open', dirs.state, 'merges'),
  ], ['side file', 'sync report', 'marker', 'page', 'state.json', 'merge record', 'marker removal', 'other library file', 'temp file', 'folder or log']);
});
