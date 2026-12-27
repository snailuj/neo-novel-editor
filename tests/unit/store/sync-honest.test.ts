// The status never reads as in sync while this computer holds words the server lacks, or the
// server holds words this computer has not taken in: each such case is in the status by name.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { startServer, tempHoard } from '../server/support.ts';
import { faulty, lister } from './sync-support.ts';

async function two(t: Parameters<Parameters<typeof test>[1]>[0], folders?: unknown) {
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
