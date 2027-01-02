// Rules for the page's view of the server's files: it never goes back to an older version, it
// never takes "cannot reach the server" for "the file is empty or gone", and every change it
// makes is conditional on the version it names.
import assert from 'node:assert/strict';
import test from 'node:test';
import { blobId } from '../../../src/store/sync/blob.ts';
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
  let landed = () => {};
  const onServer = new Promise<void>((resolve) => { landed = resolve; });
  const slow: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    if (init?.method === 'PUT') { landed(); await held; }
    return res;
  };
  const files = createServerFiles({ url: server.url, device: 'phone', fetch: slow });
  await files.refresh();
  const writing = files.write('a.txt', enc('mine'), null);
  await onServer;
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

/** A server whose index can be rebuilt under the page: the next requests go to another one, which counts from its own start. */
async function rebuildable(t: Parameters<typeof testServer>[0]) {
  const [before, rebuilt] = [await testServer(t), await testServer(t)];
  let now = before;
  let left = Infinity;
  const network = net();
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).includes('/v1/changes') && left-- <= 0) throw new TypeError('cut');
    const res = await network.fetch(String(input).replace(before.url, now.url), init);
    if (String(input).includes('/v1/changes')) await hooks.answered();
    return res;
  };
  /** Runs when the server has answered a look, before the page has that answer. */
  const hooks = { answered: async () => {} };
  const files = createServerFiles({ url: before.url, device: 'phone', fetch: fetcher, pageSize: 2 });
  return { hooks, before, rebuilt, files, network, rebuild() { now = rebuilt; }, cutAfter(looks: number) { left = looks; }, mend() { left = Infinity; } };
}

test('a look cut short while the server\'s index is being read again leaves the page every file it knew', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { before, rebuilt, files, rebuild, cutAfter, mend } = await rebuildable(t);
  const names = ['a', 'b', 'c', 'd', 'e'].map((n) => `book-x/${n}.html`);
  for (const name of names) { await before.put(name, name); await rebuilt.put(name, name); }
  await rebuilt.remove('book-x/e.html');
  await files.refresh();
  rebuild();
  for (const looks of [1, 2]) {
    cutAfter(looks);
    await assert.rejects(files.refresh(), { name: 'SyncOffline' });
    await files.fetch(names[0]!); // something else gets through, so the page is online
    assert.equal(files.online, true);
    assert.deepEqual(files.list('').sort(), names, `cut after ${looks}`);
  }
  mend();
  await files.refresh();
  assert.deepEqual(files.list('').sort(), names.slice(0, 4));
});

test('what a save was answered stands at once when the server has begun to count again, and later changes still arrive', async (t) => {
  const { before, rebuilt, files, rebuild } = await rebuildable(t);
  for (let i = 0; i < 20; i++) await before.put('busy.txt', `${i}`);
  await before.put('a.txt', 'one');
  await rebuilt.put('a.txt', 'one');
  await files.refresh();
  const at = files.version('a.txt');
  assert.equal(dec(await files.read('a.txt')), 'one'); // and holds it
  rebuild();
  assert.ok((await files.write('a.txt', enc('two'), at)).ok);
  assert.equal(dec(await files.read('a.txt')), 'two');
  await files.refresh();
  assert.equal(dec(await files.read('a.txt')), 'two');
  await rebuilt.put('a.txt', 'three');
  await files.refresh();
  assert.equal(dec(await files.read('a.txt')), 'three');
});

test('a save that lands while the new index is being read is in it', async (t) => {
  const { before, rebuilt, files, hooks, rebuild } = await rebuildable(t);
  for (const name of ['a', 'b', 'c', 'd']) { await before.put(`${name}.txt`, name); await rebuilt.put(`${name}.txt`, name); }
  await files.refresh();
  const at = files.version('a.txt');
  rebuild();
  let looks = 0;
  // no page of the new index is to come that would name the save
  hooks.answered = async () => { if (++looks === 3) assert.ok((await files.write('a.txt', enc('mine'), at)).ok); };
  await files.refresh();
  assert.equal(looks, 3);
  assert.equal(files.version('a.txt'), blobId(enc('mine')));
});

test('a long save has the time a slow line needs, and one that runs out of it is not the server gone', async (t) => {
  const server = await testServer(t);
  // By reckoning, not by the clock: a busy machine takes longer over a request than the line would.
  const given = new WeakMap<AbortSignal, number>();
  t.mock.method(AbortSignal, 'timeout', (ms: number) => { const { signal } = new AbortController(); given.set(signal, ms); return signal; });
  const slowly = (bytesPerSecond: number): typeof fetch => async (input, init) => {
    const size = (init?.body as Uint8Array | undefined)?.byteLength ?? 0;
    if ((size / bytesPerSecond) * 1000 > given.get(init!.signal!)!) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    return fetch(input, init);
  };
  const line = (rate: number) => createServerFiles({ url: server.url, device: 'phone', fetch: slowly(rate), timeoutMs: 100 });
  const long = enc('w'.repeat(20_000));
  assert.ok((await line(40_000).write('a.txt', long, null)).ok, 'half a second, on a line of 40 KB a second');
  const crawling = line(1_000);
  await assert.rejects(crawling.write('b.txt', long, null), { name: 'SyncOffline' });
  assert.equal(await crawling.answers(), true);
  assert.equal(crawling.online, true);
});

test('a file that is not the version the server names is asked for once more after a new look, then given up on', async (t) => {
  const server = await testServer(t);
  await server.put('a.txt', 'words');
  await server.put('b.txt', 'others');
  const network = net();
  let wrong = 0;
  const files = createServerFiles({ url: server.url, device: 'phone', fetch: async (input, init) => {
    const res = await network.fetch(input, init);
    return String(input).endsWith('/a.txt') && wrong-- > 0 ? new Response('edited by hand', { headers: { etag: res.headers.get('etag')! } }) : res;
  } });
  await files.refresh();
  wrong = 1;
  assert.equal(dec(await files.fetch('a.txt')), 'words');
  wrong = 2;
  network.seen.length = 0;
  await assert.rejects(files.fetch('a.txt'), /not the bytes of the version/);
  assert.deepEqual(network.seen, ['GET /v1/files/a.txt', 'GET /v1/changes', 'GET /v1/files/a.txt']);
  assert.equal(dec(await files.fetch('b.txt')), 'others');
});

// Rule: a move turned away for want of a sign-in did not happen and was not judged, so it waits as offline does.
test('a move the server wants a sign-in for is one to wait with, and the index stands', async (t) => {
  const server = await testServer(t);
  const network = net();
  let out = false;
  const files = createServerFiles({ url: server.url, device: 'phone', fetch: async (input, init) => (out ? Response.json({ code: 'sign_in', message: 'no' }, { status: 401 }) : network.fetch(input, init)) });
  await server.put('a.txt', 'words');
  await files.refresh();
  const version = files.version('a.txt')!;
  out = true;
  await assert.rejects(files.move('a.txt', 'b.txt', version), { name: 'SyncOffline', whole: true, refused: true, status: 401, code: 'sign_in' });
  await assert.rejects(files.write('a.txt', enc('more'), version), { name: 'SyncOffline', whole: true, code: 'sign_in' });
  assert.deepEqual([files.version('a.txt'), files.version('b.txt'), files.online], [version, null, true]);
});
