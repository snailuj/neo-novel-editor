import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRemote } from '../../../src/store/sync/remote.ts';
import { startServer, tempHoard } from '../server/support.ts';
import { faulty, type Faulty } from './sync-support.ts';

// What a proxy or a server in a bad way answers in place of the library server, and what the
// device does then: one bad file holds up only itself, a refusal of everything costs a few
// requests, and nothing that is not the library server's own is taken in.

interface Cleanup { after(fn: () => void | Promise<void>): void }
interface Request { method: string; path: string; body: string }
type Rule = (r: Request, send: () => Promise<Response>) => Response | undefined | Promise<Response | undefined>;

const page = (status: number, headers: Record<string, string> = {}) => new Response('<html>a proxy page</html>', { status, headers });
const FILE = 'notes/page.html';

/** Two devices on one server; what `a` asks goes through `net.rule`. */
async function behindProxy(t: Cleanup) {
  const { client } = await startServer(t, tempHoard(t));
  const net: { rule: Rule | null; seen: Request[] } = { rule: null, seen: [] };
  const through: typeof fetch = async (url, init) => {
    const { pathname } = new URL(String(url));
    const r = { method: init?.method ?? 'GET', path: decodeURIComponent(pathname.replace('/v1/files/', '')), body: init?.body ? Buffer.from(init.body as Uint8Array).toString('utf8') : '' };
    net.seen.push(r);
    const send = () => fetch(url, init);
    return (await net.rule?.(r, send)) ?? send();
  };
  const a = faulty(t, client.url, { remote: createRemote({ url: client.url, device: 'a', fetch: through }) });
  const b = faulty(t, client.url);
  const requests = async (fn: () => Promise<void>) => { net.seen.length = 0; await fn(); return net.seen.length; };
  return { a, b, net, requests };
}
const ticks = async (n: number, ...ds: Faulty[]) => { for (let i = 0; i < n; i += 1) for (const d of ds) await d.sync.tick(); };
const same = (a: Faulty, b: Faulty) => { assert.deepEqual(a.files(), b.files()); assert.deepEqual([a.sync.pending(), b.sync.pending()], [[], []]); };

test('a save a proxy keeps refusing for its size gives way to the smaller text typed since', async (t) => {
  const { a, b, net } = await behindProxy(t);
  await a.write(FILE, '<p>start</p>'); await ticks(1, a, b);
  net.rule = (r) => (r.method === 'PUT' && r.body.length > 1000 ? page(413) : undefined);
  await a.write(FILE, `<p>start</p><img src="${'x'.repeat(2000)}">`); await ticks(3, a);
  await a.write(FILE, '<p>start, and no picture</p>'); await ticks(3, a, b);
  same(a, b);
  assert.equal(b.read(FILE), '<p>start, and no picture</p>');
  assert.deepEqual(a.clashes(), []);
});

test('text that takes the place of a save which landed after all is no clash', async (t) => {
  const { a, b, net } = await behindProxy(t);
  await a.write(FILE, '<p>start</p>'); await ticks(1, a, b);
  net.rule = async (r, send) => { if (r.method !== 'PUT' || !r.body.includes('old')) return undefined; await send(); return page(403); };
  await a.write(FILE, '<p>old</p>'); await ticks(3, a);
  await a.write(FILE, '<p>newer</p>'); await ticks(3, a, b);
  same(a, b);
  assert.equal(b.read(FILE), '<p>newer</p>');
  assert.deepEqual(a.clashes(), []);
});

test('text that takes the place of a save another device undid is a clash, not a silent overwrite', async (t) => {
  const { a, b, net } = await behindProxy(t);
  await a.write(FILE, '<p>start</p>'); await ticks(1, a, b);
  net.rule = async (r, send) => { if (r.method !== 'PUT' || !r.body.includes('old')) return undefined; await send(); return page(403); };
  await a.write(FILE, '<p>old</p>'); await ticks(3, a);
  await a.write(FILE, '<p>newer</p>');
  await ticks(1, b); await b.write(FILE, '<p>start</p>'); await ticks(1, b);
  await ticks(3, a, b);
  same(a, b);
  const everywhere = [b.read(FILE), ...a.clashes().map(([, , text]) => text)];
  for (const text of ['<p>start</p>', '<p>newer</p>']) assert.ok(everywhere.includes(text), `${text} is kept`);
});

test('a save whose first answer was lost never gives way, however often it is refused after, also over a restart', async (t) => {
  for (const restart of [false, true]) {
    const { a, b, net } = await behindProxy(t);
    await a.write(FILE, '<p>start</p>'); await ticks(1, a, b);
    let tries = 0;
    net.rule = async (r, send) => { if (r.method !== 'PUT') return undefined; tries += 1; if (tries > 1) return page(403); await send(); return page(502); };
    await a.write(FILE, '<p>landed</p>'); await ticks(1, a);
    if (restart) a.crash();
    await ticks(4, a);
    await a.remove(FILE); await ticks(1, a);
    net.rule = null;
    await ticks(3, a, b);
    same(a, b);
    assert.ok(tries >= 5);
    assert.equal(b.read(FILE), null, 'the delete is of the version that landed');
  }
});

test('a save made with no server to reach, then refused for its size, gives way, also over a restart', async (t) => {
  for (const restart of [false, true]) {
    const { a, b, net } = await behindProxy(t);
    await a.write(FILE, '<p>start</p>'); await ticks(1, a, b);
    net.rule = () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }); };
    await a.write(FILE, `<p>start</p><img src="${'x'.repeat(2000)}">`); await a.sync.push();
    net.rule = (r) => (r.method === 'PUT' && r.body.length > 1000 ? page(413) : undefined);
    await ticks(1, a);
    if (restart) a.crash();
    await ticks(3, a);
    await a.write(FILE, '<p>no picture</p>'); await ticks(3, a, b);
    same(a, b);
    assert.equal(b.read(FILE), '<p>no picture</p>');
  }
});

test('a delete made after a save that keeps being refused goes out', async (t) => {
  const { a, b, net } = await behindProxy(t);
  await a.write(FILE, '<p>start</p>'); await ticks(1, a, b);
  net.rule = (r) => (r.method === 'PUT' ? page(413) : undefined);
  await a.write(FILE, '<p>too big</p>'); await ticks(3, a);
  await a.remove(FILE); await ticks(3, a, b);
  same(a, b);
  assert.equal(b.read(FILE), null);
});

const many = (n: number) => Array.from({ length: n }, (_, i) => `notes/n${String(i).padStart(3, '0')}.html`);

test('when every save is refused a tick asks a few times and stops, and all goes up once it ends', async (t) => {
  for (const status of [413, 403, 429, 500]) {
    const { a, b, net, requests } = await behindProxy(t);
    for (const p of many(60)) await a.write(p, `<p>${p}</p>`);
    net.rule = (r) => (r.method === 'PUT' ? page(status) : undefined);
    for (let i = 0; i < 3; i += 1) { const n = await requests(() => a.sync.tick()); assert.ok(n > 0 && n <= 20, `${status}: ${n} requests in a tick`); }
    net.rule = null;
    await ticks(2, a, b);
    same(a, b);
    assert.equal(Object.keys(b.files()).length, 60);
  }
});

test('a 429 ends the tick at once', async (t) => {
  const { a, net, requests } = await behindProxy(t);
  await ticks(1, a);
  for (const p of many(5)) await a.write(p, 'x');
  net.rule = (r) => (r.method === 'PUT' ? page(429) : undefined);
  assert.equal(await requests(() => a.sync.tick()), 2, 'what the server lists, and one save');
});

test('files a proxy refuses do not keep the others from going up, however many come first', async (t) => {
  const { a, b, net } = await behindProxy(t);
  for (const p of many(12)) await a.write(p, p < 'notes/n008' ? 'refused' : 'fine');
  net.rule = (r) => (r.method === 'PUT' && r.body === 'refused' ? page(403) : undefined);
  await ticks(4, a, b);
  assert.deepEqual(Object.keys(b.files()).sort(), many(12).slice(8));
});

test('when every fetch is refused a pull asks a few times and stops, and all comes in once it ends', async (t) => {
  const { a, b, net, requests } = await behindProxy(t);
  await a.sync.tick();
  for (const p of many(60)) await b.write(p, `<p>${p}</p>`);
  await b.sync.tick();
  net.rule = (r) => (r.method === 'GET' && r.path.startsWith('notes/') ? page(403) : undefined);
  for (let i = 0; i < 3; i += 1) { const n = await requests(() => a.sync.tick()); assert.ok(n > 0 && n <= 20, `${n} requests in a tick`); }
  net.rule = null;
  await ticks(2, a);
  same(a, b);
});

test('files a proxy refuses to hand over do not keep the others from coming in', async (t) => {
  const { a, b, net } = await behindProxy(t);
  await a.sync.tick();
  for (const p of many(12)) await b.write(p, p);
  await b.sync.tick();
  net.rule = (r) => (r.method === 'GET' && r.path < 'notes/n008' && r.path.startsWith('notes/') ? page(403) : undefined);
  await ticks(4, a);
  assert.deepEqual(Object.keys(a.files()).sort(), many(12).slice(8));
});

test('a page a proxy puts in place of a file is never taken for the file', async (t) => {
  const { a, b, net } = await behindProxy(t);
  await a.write(FILE, '<p>one</p>'); await ticks(1, a, b);
  await b.write(FILE, '<p>two</p>'); await ticks(1, b);
  net.rule = async (r, send) => (r.method === 'GET' && r.path === FILE ? page(200, { ETag: (await send()).headers.get('etag')! }) : undefined);
  await ticks(1, a);
  assert.equal(a.read(FILE), '<p>one</p>');
  net.rule = null; await ticks(1, a);
  assert.equal(a.read(FILE), '<p>two</p>');
});

test('a proxy that weakens the version tag does no harm', async (t) => {
  const { a, b, net } = await behindProxy(t);
  await b.write(FILE, '<p>two</p>'); await ticks(1, b);
  net.rule = async (r, send) => { if (r.method !== 'GET' || r.path !== FILE) return undefined; const res = await send(); return new Response(await res.arrayBuffer(), { headers: { ETag: `W/${res.headers.get('etag')}` } }); };
  await ticks(1, a);
  net.rule = null; await a.write(FILE, '<p>three</p>'); await ticks(1, a, b);
  same(a, b);
  assert.deepEqual(a.clashes(), []);
});

test('a delete with no answer sent again does not take away what another device put back', async (t) => {
  for (const crash of [false, true]) {
    const { a, b } = await behindProxy(t);
    await a.write(FILE, '<p>words</p>'); await ticks(1, a, b);
    a.faults.push({ kind: 'lost', call: 'remove', path: FILE });
    await a.remove(FILE); await a.sync.push(); await ticks(1, b);
    assert.equal(b.read(FILE), null, 'the delete landed');
    await b.write(FILE, '<p>words</p>'); await ticks(1, b);
    if (crash) a.crash();
    await ticks(2, a, b);
    same(a, b);
    assert.equal(b.read(FILE), '<p>words</p>');
  }
});

test('a delete with no answer that never landed goes again', async (t) => {
  const { a, b } = await behindProxy(t);
  await a.write(FILE, '<p>words</p>'); await ticks(1, a, b);
  a.faults.push({ kind: 'drop', call: 'remove', path: FILE });
  await a.remove(FILE); await a.sync.push(); await ticks(2, a, b);
  same(a, b);
  assert.equal(b.read(FILE), null);
});
