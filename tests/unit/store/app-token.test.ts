// Rules for the desktop's key to a server: it goes to the address that gave it and no other; it is written only as
// the system's own encryption leaves it; and what cannot be read back is no key, which asks for a new code.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { connectServer, createAppTokens, type Vault } from '../../../src/store/sync/app-token.ts';

const lines: string[] = [];
const log = (line: string) => { lines.push(line); };
/** A file, and a system that encrypts by turning every byte round. */
function computer({ encrypts = true } = {}) {
  const self = { file: null as unknown, encrypts };
  const turned = (bytes: Uint8Array) => Buffer.from(bytes).map((b) => b ^ 0xff) as Buffer;
  const vault: Vault = {
    encrypts: () => self.encrypts, encrypt: (text) => turned(Buffer.from(text)), decrypt: (bytes) => turned(bytes).toString(),
    read: () => self.file, write: (value) => { self.file = value; },
  };
  return { self, start: () => createAppTokens(vault, log) };
}

/** A server that lets in who shows a token it gave for `code`. */
async function server(t: TestContext, code: string) {
  const seen: { route: string; auth: string | undefined; body: string }[] = [];
  const given = new Set<string>();
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ route: `${req.method} ${req.url}`, auth: req.headers.authorization, body });
    const answer = (status: number, json: object) => { res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json)); };
    if (req.url === '/v1/sign-in/app') {
      if (JSON.parse(body).code !== code) return answer(403, { code: 'bad_code', message: 'no' });
      const token = `${code}-${given.size}`;
      given.add(token);
      return answer(200, { token });
    }
    if (!given.has((req.headers.authorization ?? '').replace('Bearer ', ''))) return answer(401, { code: 'not_added', message: 'no' });
    return answer(200, { epoch: 'e', seq: 0 });
  });
  await new Promise<void>((resolve) => { http.listen(0, '127.0.0.1', resolve); });
  t.after(() => { http.closeAllConnections(); http.close(); });
  return { seen, given, url: `http://127.0.0.1:${(http.address() as { port: number }).port}` };
}

test('a server that asks for a code gets one, and the key it gives is there after a restart', async (t) => {
  const at = await server(t, 'ABCDE-FGHJK');
  const pc = computer();
  const tokens = pc.start();
  const ask = (code?: string) => connectServer({ url: `${at.url}/x`, code, device: 'desk', tokens });
  assert.deepEqual(await ask(), { ok: false, reason: 'not_added', server: at.url });
  assert.deepEqual(await ask('WRONG-WRONG'), { ok: false, reason: 'bad_code', server: at.url });
  assert.equal(pc.self.file, null);
  assert.deepEqual(await ask(' abcde fghjk'), { ok: true, server: at.url, kept: true });
  assert.deepEqual(JSON.parse(at.seen.find((one) => one.body.includes('ABCDE'))!.body), { code: 'ABCDE-FGHJK', name: 'desk' });
  const token = pc.start().get(at.url);
  assert.ok(token && at.given.has(token));
  assert.deepEqual(await connectServer({ url: at.url, device: 'desk', tokens: pc.start() }), { ok: true, server: at.url, kept: true });
  assert.equal(at.given.size, 1, 'and no second code is asked for');
});

test('the key goes to no other address, a near one included', async (t) => {
  const [one, other] = [await server(t, 'ABCDE-FGHJK'), await server(t, 'LMNPQ-RSTUV')];
  const pc = computer();
  await connectServer({ url: one.url, code: 'ABCDE-FGHJK', device: 'desk', tokens: pc.start() });
  const tokens = pc.start();
  assert.equal((await connectServer({ url: other.url, device: 'desk', tokens })).ok, false);
  assert.deepEqual(other.seen.map(({ auth }) => auth), [undefined]);
  for (const near of [one.url.replace('http:', 'https:'), `${one.url}0`, one.url.replace('127.0.0.1', 'localhost'), '', 'null']) assert.equal(tokens.get(near), null, near);
  assert.ok(tokens.get(`${one.url}/any/page`));
});

test('the file holds neither the key nor the address in plain words, and without encryption there is no file', async (t) => {
  const at = await server(t, 'ABCDE-FGHJK');
  const pc = computer();
  await connectServer({ url: at.url, code: 'ABCDE-FGHJK', device: 'desk', tokens: pc.start() });
  const [token] = at.given;
  assert.ok(pc.self.file);
  for (const plain of [token!, at.url, Buffer.from(token!).toString('base64')]) assert.ok(!JSON.stringify(pc.self.file).includes(plain));

  const bare = computer({ encrypts: false });
  const tokens = bare.start();
  assert.deepEqual(await connectServer({ url: at.url, code: 'ABCDE-FGHJK', device: 'desk', tokens }), { ok: true, server: at.url, kept: false });
  assert.equal(bare.self.file, null);
  assert.ok(tokens.get(at.url), 'it serves until the app is closed');
  assert.equal(bare.start().get(at.url), null);
  assert.ok(!lines.join().includes(token!));
});

test('a file that cannot be read back is no key, and the next code writes a good one', async (t) => {
  const at = await server(t, 'ABCDE-FGHJK');
  for (const bad of ['', 'text', 7, { value: 'AAAA' }, { value: '' }, [], { value: 3 }]) {
    const pc = computer();
    pc.self.file = bad;
    assert.equal(pc.start().get(at.url), null, JSON.stringify(bad));
    assert.equal((await connectServer({ url: at.url, code: 'ABCDE-FGHJK', device: 'desk', tokens: pc.start() })).ok, true);
    assert.ok(pc.start().get(at.url));
  }
  // the system's own key was changed, and its encryption with it
  const pc = computer();
  await connectServer({ url: at.url, code: 'ABCDE-FGHJK', device: 'desk', tokens: pc.start() });
  const gone: Vault = { encrypts: () => true, encrypt: () => assert.fail(), decrypt: () => { throw new Error('cannot decrypt'); }, read: () => pc.self.file, write: () => {} };
  assert.equal(createAppTokens(gone, log).get(at.url), null);
});

test('a server that is not there, or is another, is said as ever, with or without a code', async (t) => {
  const tokens = computer().start();
  for (const code of [undefined, 'ABCDE-FGHJK']) {
    assert.deepEqual(await connectServer({ url: 'http://127.0.0.1:9', code, device: 'desk', tokens }), { ok: false, reason: 'unreachable' });
    assert.deepEqual(await connectServer({ url: 'desk', code, device: 'desk', tokens }), { ok: false, reason: 'bad_address' });
  }
});
