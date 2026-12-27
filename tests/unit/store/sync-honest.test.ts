// The status never reads as in sync while this computer holds words the server lacks, or the
// server holds words this computer has not taken in: each such case is in the status by name.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { startServer, tempHoard } from '../server/support.ts';
import { faulty, lister } from './sync-support.ts';

async function two(t: TestContext, folders?: unknown) {
  const { client } = await startServer(t, tempHoard(t));
  const server = lister(client.url, folders);
  const [a, b] = ['a', 'b'].map((n) => faulty(t, client.url, { remote: server.remote(n) }));
  await client.put('lore/T.html', 't', { 'If-None-Match': '*' });
  await a.sync.tick();
  await b.sync.tick();
  return { a, b, client };
}
const tick = async (sync: { tick(): Promise<void> }) => { try { await sync.tick(); return 'ok'; } catch (err) { return (err as Error).message; } };

// Rule: a cycle that fails on this computer's own disk names it in lastError, and only a whole good cycle clears it.
test('a full disk is a local error until a cycle goes through again', async (t) => {
  const { a, b } = await two(t);
  await b.write('lore/T.html', 't by b');
  await b.sync.tick();
  const real = fs.openSync;
  let full = true;
  t.mock.method(fs, 'openSync', (...x: Parameters<typeof fs.openSync>) => {
    if (full && String(x[0]).startsWith(a.root) && x[1] !== 'r' && x[1] !== undefined) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    return real(...x);
  });
  assert.match(await tick(a.sync), /ENOSPC/, 'the tick still throws');
  const s = a.sync.status();
  assert.deepEqual([s.lastError?.kind, s.lastError?.status], ['local', null]);
  assert.match(s.lastError!.message, /ENOSPC/);
  assert.equal((await a.sync.tryNow()).ok, false);
  full = false;
  t.mock.restoreAll();
  assert.equal(await tick(a.sync), 'ok');
  assert.equal(a.sync.status().lastError, null);
  assert.equal(a.read('lore/T.html'), 't by b');
});

// Rule: a page the server has that could not be taken in here is named in the status until it is.
test('a page that cannot come down is in retryPaths', async (t) => {
  const { a, b } = await two(t);
  await b.write('lore/T.html', 't by b');
  await b.sync.tick();
  a.faults.push({ kind: 'drop', call: 'get', path: 'lore/T.html', times: 2 });
  assert.equal(await tick(a.sync), 'ok');
  assert.deepEqual(a.sync.status().retryPaths, ['lore/T.html']);
  assert.equal(a.sync.status().lastError, null, 'the server answered: not offline');
  await a.sync.tick();
  await a.sync.tick();
  assert.deepEqual(a.sync.status().retryPaths, []);
  assert.equal(a.read('lore/T.html'), 't by b');
});

// Rule: a file in a folder the server does not serve, with words the server lacks, is named in the status at every scan.
test('a file off the server\'s list is in notServedPaths at every scan', async (t) => {
  const { a } = await two(t, ['.neo/', 'book-*/', 'lore/']);
  await a.write('diary/Mine.html', 'only here');
  await a.sync.tick();
  assert.deepEqual(a.sync.status().notServedPaths, ['diary/Mine.html']);
  assert.deepEqual(a.sync.status().pendingPaths, []);
  await a.write('diary/Two.html', 'also here');
  await a.sync.tick();
  assert.deepEqual(a.sync.status().notServedPaths, ['diary/Mine.html', 'diary/Two.html'], 'a folder already logged is still counted');
  assert.equal(a.logs.filter((l) => l.includes('diary is not in the server')).length, 1, 'logged once');
  fs.rmSync(path.join(a.root, 'diary/Mine.html'));
  await a.sync.tick();
  assert.deepEqual(a.sync.status().notServedPaths, ['diary/Two.html']);
});

// Rule: what other programs leave in a library is no word of the writer's, so it is named nowhere.
test('leftovers of other programs are not in notServedPaths', async (t) => {
  const { a } = await two(t, ['.neo/', 'book-*/', 'lore/']);
  for (const p of ['.obsidian/app.json', '.Trash/Old.html', '.stfolder/x', '.stversions/lore/T.html', 'diary/Thumbs.db', 'diary/desktop.ini', 'diary/Mine.html', 'trash/Mine.html']) {
    fs.mkdirSync(path.dirname(path.join(a.root, p)), { recursive: true });
    fs.writeFileSync(path.join(a.root, p), 'x');
  }
  await a.sync.tick();
  assert.deepEqual(a.sync.status().notServedPaths, ['diary/Mine.html', 'trash/Mine.html']);
  assert.equal(a.logs.some((l) => /obsidian|stfolder/i.test(l)), false);
});

// Rule: a send that goes while the server's changes cannot be read leaves the error standing; only a whole cycle clears it.
test('a push alone after a failed list of changes keeps lastError', async (t) => {
  const { a } = await two(t);
  a.faults.push({ kind: 'drop', call: 'changes', times: 99 });
  await a.sync.tick();
  assert.equal(a.sync.status().lastError?.kind, 'network');
  await a.write('lore/T.html', 't2');
  await a.sync.push();
  const s = a.sync.status();
  assert.deepEqual(s.pendingPaths, [], 'the save went');
  assert.equal(s.lastError?.kind, 'network', 'nothing has been heard from the server\'s list yet');
  a.faults.length = 0;
  await a.sync.tick();
  assert.equal(a.sync.status().lastError, null);
});

// Rule: a folder here that cannot be listed is logged and named as a local error.
test('a folder that cannot be listed is logged and is a local error', async (t) => {
  const { a } = await two(t);
  const real = fs.readdirSync;
  const lore = path.join(a.root, 'lore');
  t.mock.method(fs, 'readdirSync', (...x: Parameters<typeof fs.readdirSync>) => {
    if (String(x[0]) === lore) throw Object.assign(new Error('EIO: i/o error, scandir'), { code: 'EIO' });
    return (real as (...y: unknown[]) => unknown)(...x);
  });
  await a.sync.tick();
  await a.sync.tick();
  const s = a.sync.status();
  assert.equal(s.lastError?.kind, 'local');
  assert.match(s.lastError!.message, /lore.*EIO/);
  assert.equal(a.logs.filter((l) => l.includes('EIO')).length, 1, 'logged once');
  t.mock.restoreAll();
  await a.sync.tick();
  assert.equal(a.sync.status().lastError, null);
});
