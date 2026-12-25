// Rules for the page's view of the server's files: it never goes back to an older version, it
// never takes "cannot reach the server" for "the file is empty or gone", and every change it
// makes is conditional on the version it names.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServerFiles } from '../../../src/web/files.ts';
import { net, testServer } from './store-support.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (got: { bytes: Uint8Array } | null) => (got === null ? null : new TextDecoder().decode(got.bytes));

test('what another device writes, moves and deletes is in the index after a refresh, across pages', async (t) => {
  const server = await testServer(t);
  const files = createServerFiles({ url: server.url, device: 'phone', fetch: net().fetch, pageSize: 2 });
  for (const name of ['a', 'b', 'c', 'd', 'e']) await server.put(`book-x/chapters/${name}.html`, name);
  await files.refresh();
  assert.deepEqual(files.list('book-x/chapters/').sort(), ['a', 'b', 'c', 'd', 'e'].map((n) => `book-x/chapters/${n}.html`));
  assert.equal(dec(await files.read('book-x/chapters/c.html')), 'c');

  await server.put('book-x/chapters/c.html', 'c changed');
  await server.remove('book-x/chapters/a.html');
  await files.refresh();
  assert.equal(dec(await files.read('book-x/chapters/c.html')), 'c changed');
  assert.equal(await files.read('book-x/chapters/a.html'), null);
  assert.equal(files.version('book-x/chapters/a.html'), null);
});

test('a body already held is not fetched again, and one too big for the cache is', async (t) => {
  const server = await testServer(t);
  const network = net();
  const files = createServerFiles({ url: server.url, device: 'phone', fetch: network.fetch, cacheBytes: 10 });
  await server.put('small.txt', 'small');
  await server.put('big.txt', 'far too big for the cache');
  await files.refresh();
  const gets = () => network.seen.filter((s) => s.startsWith('GET /v1/files/')).length;
  await files.read('small.txt');
  await files.read('small.txt');
  assert.equal(gets(), 1);
  await files.read('big.txt');
  await files.read('big.txt');
  assert.equal(gets(), 3);
});

test('callers at the same moment share one refresh', async (t) => {
  const server = await testServer(t);
  const network = net();
  const files = createServerFiles({ url: server.url, device: 'phone', fetch: network.fetch });
  await Promise.all([files.refresh(), files.refresh(), files.refresh()]);
  assert.equal(network.seen.filter((s) => s === 'GET /v1/changes').length, 1);
});

test('with the server unreachable nothing reads as empty or gone, and the page knows it is offline', async (t) => {
  const server = await testServer(t);
  const network = net();
  const files = createServerFiles({ url: server.url, device: 'phone', fetch: network.fetch });
  await server.put('a.txt', 'words');
  network.down();
  await assert.rejects(() => files.read('a.txt'), { name: 'SyncOffline' });
  await assert.rejects(() => files.refresh(), { name: 'SyncOffline' });
  assert.equal(files.online, false);
  network.up();
  assert.equal(dec(await files.read('a.txt')), 'words');
  assert.equal(files.online, true);
});

test('a write is refused unless it names the version that is there, and the index follows the ones that land', async (t) => {
  const server = await testServer(t);
  const files = createServerFiles({ url: server.url, device: 'phone', fetch: net().fetch });
  await files.refresh();
  const made = await files.write('a.txt', enc('one'), null);
  assert.ok(made.ok);
  assert.equal(files.version('a.txt'), made.ok && made.version);
  await server.put('a.txt', 'theirs');
  const stale = await files.write('a.txt', enc('two'), made.ok ? made.version : null);
  assert.equal(stale.ok, false);
  assert.equal(!stale.ok && stale.status, 412);
  assert.equal(await server.text('a.txt'), 'theirs');
  assert.equal(dec(await files.fetch('a.txt')), 'theirs');
});

test('a refresh whose answer was made before this page wrote does not take the index back', async (t) => {
  const server = await testServer(t);
  const files = createServerFiles({ url: server.url, device: 'phone', fetch: net().fetch });
  await server.put('a.txt', 'old');
  await files.refresh();
  await server.put('a.txt', 'newer');
  // the refresh is answered before the write, and arrives after it
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const slow: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    if (String(input).includes('/v1/changes')) await held;
    return res;
  };
  const other = createServerFiles({ url: server.url, device: 'phone', fetch: slow });
  const refreshing = other.refresh();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const before = await other.fetch('a.txt');
  const wrote = await other.write('a.txt', enc('mine'), before?.version ?? null);
  assert.ok(wrote.ok);
  release();
  await refreshing;
  assert.equal(other.version('a.txt'), wrote.ok && wrote.version);
  assert.equal(dec(await other.read('a.txt')), 'mine');
});

test('a write answered after a later change was seen does not take the index back', async (t) => {
  const server = await testServer(t);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const slow: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    if (init?.method === 'PUT') await held;
    return res;
  };
  const files = createServerFiles({ url: server.url, device: 'phone', fetch: slow });
  await files.refresh();
  const writing = files.write('a.txt', enc('mine'), null);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await server.put('a.txt', 'theirs, later');
  await files.refresh();
  release();
  await writing;
  assert.equal(dec(await files.read('a.txt')), 'theirs, later');
});

test('a move and a removal are conditional too, and the index follows them', async (t) => {
  const server = await testServer(t);
  const files = createServerFiles({ url: server.url, device: 'phone', fetch: net().fetch });
  await server.put('a.txt', 'words');
  await files.refresh();
  const version = files.version('a.txt') as string;
  const refused = await files.move('a.txt', 'b.txt', 'f'.repeat(40));
  assert.equal(refused.ok, false);
  const moved = await files.move('a.txt', 'Deleted Books/a b.txt', version);
  assert.ok(moved.ok);
  assert.equal(files.version('a.txt'), null);
  assert.equal(files.version('Deleted Books/a b.txt'), version);
  assert.equal((await files.remove('Deleted Books/a b.txt', 'f'.repeat(40))).ok, false);
  assert.equal((await files.remove('Deleted Books/a b.txt', version)).ok, true);
  assert.deepEqual(await server.paths(), []);
});

test('after the server rebuilds its index nothing remembered from the old one survives', async (t) => {
  const before = await testServer(t);
  const rebuilt = await testServer(t);
  await before.put('book-x/kept.html', 'as it was');
  await before.put('book-x/gone.html', 'since removed');
  await rebuilt.put('book-x/kept.html', 'as it is now');
  let now = before;
  const fetcher: typeof fetch = (input, init) => fetch(String(input).replace(before.url, now.url), init);
  const files = createServerFiles({ url: before.url, device: 'phone', fetch: fetcher });
  await files.refresh();
  now = rebuilt;
  await files.refresh();
  assert.deepEqual(files.list(''), ['book-x/kept.html']);
  assert.equal(dec(await files.read('book-x/kept.html')), 'as it is now');
});
