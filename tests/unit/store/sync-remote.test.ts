import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blobId } from '../../../src/store/sync/blob.ts';
import { createRemote, SyncOffline } from '../../../src/store/sync/remote.ts';
import { startServer, tempHoard } from '../server/support.ts';

const remoteFor = async (t: Parameters<typeof tempHoard>[0]) => {
  const { client } = await startServer(t, tempHoard(t));
  return createRemote({ url: client.url, device: 'test-device' });
};

// Rule: every answer the contract allows comes back typed; only a missing server throws.
test('create, read, update with the version, and delete a file', async (t) => {
  const remote = await remoteFor(t);
  const bytes = Buffer.from('<p>one</p>');
  const made = await remote.put('book-a/chapters/c1.html', bytes, null);
  assert.deepEqual(made, { ok: true, version: blobId(bytes), seq: 1 });
  const got = await remote.get('book-a/chapters/c1.html');
  assert.equal(got?.version, blobId(bytes));
  assert.equal(Buffer.from(got!.bytes).toString(), '<p>one</p>');
  const two = await remote.put('book-a/chapters/c1.html', Buffer.from('<p>two</p>'), blobId(bytes));
  assert.ok(two.ok && two.version !== null);
  assert.deepEqual(await remote.remove('book-a/chapters/c1.html', two.version), { ok: true, seq: 3 });
  assert.equal(await remote.get('book-a/chapters/c1.html'), null);
});

test('a 404 page from something in between does not say the file is gone', async () => {
  const remote = createRemote({ url: 'http://127.0.0.1:9', device: 'd', fetch: async () => new Response('<html>no such page</html>', { status: 404 }) });
  await assert.rejects(remote.get('a.html'), { name: 'SyncOffline' });
});

test('a stale base comes back as stale with the current version', async (t) => {
  const remote = await remoteFor(t);
  const first = await remote.put('a.html', Buffer.from('a'), null);
  assert.ok(first.ok);
  await remote.put('a.html', Buffer.from('b'), first.version);
  const out = await remote.put('a.html', Buffer.from('c'), first.version);
  assert.deepEqual(out, { ok: false, status: 412, code: 'stale', version: blobId(Buffer.from('b')), message: 'the base version is not the current version' });
  const create = await remote.put('a.html', Buffer.from('d'), null);
  assert.equal(create.ok ? 'ok' : create.code, 'stale');
});

test('a refused path comes back with its code', async (t) => {
  const remote = await remoteFor(t);
  await remote.put('Book/a.html', Buffer.from('a'), null);
  const out = await remote.put('book/b.html', Buffer.from('b'), null);
  assert.equal(out.ok ? 'ok' : `${out.status} ${out.code}`, '409 case_clash');
});

test('state and changes carry the epoch, and changes page with more', async (t) => {
  const remote = await remoteFor(t);
  for (const name of ['a', 'b', 'c']) await remote.put(`${name}.html`, Buffer.from(name), null);
  const state = await remote.state();
  assert.equal(state.seq, 3);
  const page = await remote.changes(0, 2);
  assert.equal(page.epoch, state.epoch);
  assert.deepEqual(page.changes.map((c) => c.path), ['a.html', 'b.html']);
  assert.equal(page.more, true);
  const rest = await remote.changes(page.seq, 2);
  assert.deepEqual(rest.changes.map((c) => c.path), ['c.html']);
  assert.equal(rest.more, false);
});

test('a path with spaces and accents reaches the server as written', async (t) => {
  const remote = await remoteFor(t);
  const p = 'wiki/Café notes #1.html';
  assert.ok((await remote.put(p, Buffer.from('x'), null)).ok);
  assert.equal((await remote.changes(0)).changes[0].path, p);
});

test('no server answering throws SyncOffline', async () => {
  const remote = createRemote({ url: 'http://127.0.0.1:9', device: 'd', timeoutMs: 2000 });
  await assert.rejects(remote.state(), SyncOffline);
});

// Rule: the list of served folders comes through as the server said it, and its absence as absence: judging it is the engine's.
test('state carries the folders the server lists, whatever they are, and none when it lists none', async () => {
  const saying = (more: object) => createRemote({ url: 'http://127.0.0.1:9', device: 'd', fetch: async () => Response.json({ epoch: 'e', seq: 4, ...more }) }).state();
  assert.deepEqual(await saying({ folders: ['lore/'] }), { epoch: 'e', seq: 4, folders: ['lore/'] });
  assert.deepEqual(await saying({ folders: null }), { epoch: 'e', seq: 4, folders: null });
  assert.equal('folders' in await saying({ library: 'library/' }), false);
});

// Rule: an answer that is not a server's state says nothing of what it serves, so it is never taken for one that serves everything.
test('a 200 to /v1/state without an epoch and a seq is no answer from the server', async () => {
  for (const body of [{}, [], null, 'x', 7, { seq: 4 }, { epoch: 'e' }, { epoch: 7, seq: 4 }, { epoch: null, seq: 4 }, { epoch: 'e', seq: '4' }, { epoch: 'e', seq: 4.5 }, { epoch: 'e', seq: null }]) {
    const answering = async () => Response.json(body);
    await assert.rejects(createRemote({ url: 'http://127.0.0.1:9', device: 'd', fetch: answering }).state(), SyncOffline, JSON.stringify(body));
  }
});

// Rule: the library server's own word that it does not serve a path is told apart from a proxy's 403.
test('a page the server does not serve is told as such, and a proxy\'s 403 is not', async () => {
  const answering = (body: object | string) => createRemote({ url: 'http://127.0.0.1:9', device: 'd', fetch: async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 403 }) });
  const own = answering({ code: 'not_served', message: 'not served: lore/a.html' });
  const proxy = answering('<h1>Forbidden</h1>');
  const told = (r: ReturnType<typeof answering>) => r.get('lore/a.html').then(() => null, (err: SyncOffline) => err.notServed);
  assert.deepEqual([await told(own), await told(proxy)], [true, false]);
  assert.deepEqual(await own.op('git.credit', {}), { ok: false, status: 403, code: 'not_served', message: 'not served: lore/a.html' });
  await assert.rejects(proxy.op('git.credit', {}), SyncOffline);
});

// Rule: work the server goes on with is named in the op's answer and looked at by that name; only
// the library server's own word ends it.
test('a long op answers with its job, and a look at it says running, done, failed or no answer', async () => {
  let answer = Response.json({ job: { id: 'j 1', channel: 'ripple.run', state: 'running' }, seq: 4 }, { status: 202 });
  const routes: string[] = [];
  const remote = createRemote({ url: 'http://127.0.0.1:9', device: 'd', fetch: async (url) => { routes.push(String(url)); return answer; } });
  const begun = await remote.op('ripple.run', {});
  assert.deepEqual(begun, { ok: true, result: null, seq: 4, job: 'j 1' });
  const look = (status: number, body: unknown) => { answer = Response.json(body, { status }); return remote.job('j 1'); };
  assert.equal((await look(200, { id: 'j 1', state: 'running' })).state, 'running');
  assert.deepEqual((await look(200, { id: 'j 1', state: 'done', result: { n: 1 } })).result, { n: 1 });
  assert.deepEqual(await look(404, { code: 'unknown_job', message: 'no job j 1' }), { state: 'failed', error: { message: 'no job j 1' } });
  await assert.rejects(look(502, { error: 'the way there is down' }), SyncOffline);
  await assert.rejects(look(403, { code: 'forbidden', message: 'sign in' }), SyncOffline);
  assert.equal(routes[1], 'http://127.0.0.1:9/v1/ops/jobs/j%201');
});

// Rule: a request turned away for want of a sign-in says nothing of the file or the op it was about, by any route: it is
// thrown as SyncOffline, so what it carried waits and is never taken for refused. Another's 401 is judged as it was.
const ROUTES: Record<string, (remote: ReturnType<typeof createRemote>) => Promise<unknown>> = {
  state: (r) => r.state(), changes: (r) => r.changes(0), get: (r) => r.get('a.html'), put: (r) => r.put('a.html', Buffer.from('a'), null),
  remove: (r) => r.remove('a.html', 'v1'), op: (r) => r.op('marks.add', {}), job: (r) => r.job('1'),
};
for (const code of ['sign_in', 'not_added']) {
  test(`a server that answers ${code} is one to wait for, by every route`, async () => {
    const remote = createRemote({ url: 'http://127.0.0.1:9', device: 'd', fetch: async () => Response.json({ code, message: 'no' }, { status: 401 }) });
    for (const [name, ask] of Object.entries(ROUTES)) {
      await assert.rejects(ask(remote), (err: SyncOffline) => {
        assert.deepEqual([name, err.name, err.whole, err.refused, err.status, err.code], [name, 'SyncOffline', true, true, 401, code]);
        assert.doesNotMatch(err.message, /\.html|files/, 'it is reported to the server, which keeps no note\'s name from a device it turned away');
        return true;
      });
    }
  });
}

test('a 401 that is not about a sign-in is no word of ours', async () => {
  const remote = createRemote({ url: 'http://127.0.0.1:9', device: 'd', fetch: async () => new Response('<html>who are you</html>', { status: 401 }) });
  assert.deepEqual(await remote.put('a.html', Buffer.from('a'), null), { ok: false, status: 401, code: 'unknown' });
  await assert.rejects(remote.get('a.html'), (err: SyncOffline) => err.whole === false && err.code === undefined);
});

// Rule: a token goes with every request to the address it was given for, and nowhere that address may send the request on to.
test('a token goes to its own server with every request, and is not taken on to another', async (t) => {
  const seen: [string, string | undefined][] = [];
  const serve = async (answer: (res: import('node:http').ServerResponse) => void) => {
    const server = (await import('node:http')).createServer((req, res) => { seen.push([req.method!, req.headers.authorization]); answer(res); });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    t.after(() => { server.close(); });
    return `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
  };
  const own = createRemote({ url: await serve((res) => { res.end('{}'); }), device: 'd', token: 'tok-1' });
  for (const ask of Object.values(ROUTES)) await ask(own).catch(() => {});
  assert.deepEqual(seen.map(([, token]) => token), seen.map(() => 'Bearer tok-1'));
  assert.ok(seen.length >= Object.keys(ROUTES).length);
  seen.length = 0;
  const elsewhere = await serve((res) => { res.end('{}'); });
  await createRemote({ url: await serve((res) => { res.writeHead(307, { Location: `${elsewhere}/v1/state` }); res.end(); }), device: 'd', token: 'tok-1' }).state().catch(() => {});
  assert.deepEqual(seen.map(([, token]) => token), ['Bearer tok-1', undefined].slice(0, seen.length));
  seen.length = 0;
  await createRemote({ url: elsewhere, device: 'd' }).state().catch(() => {});
  assert.deepEqual(seen, [['GET', undefined]]);
});
