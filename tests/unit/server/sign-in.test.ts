// Rule Nothing-Without-A-Sign-In: under /v1 a request is answered only with a live session or an
// app's token. A phone that is added but not signed in may send a new quick note and report its
// page's errors, and nothing else; everyone else may do neither. The sign-in routes are the way in
// and have rules of their own (sign-in-routes.test.ts).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync, unlinkSync } from 'node:fs';
import { request, METHODS } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders, servesFile } from '../../../server/folders.ts';
import { openHoardTools } from '../../../server/hoard.ts';
import { createServer } from '../../../server/http.ts';
import { openLibrary } from '../../../server/library.ts';
import { openOps } from '../../../server/ops.ts';
import { openSignIn } from '../../../server/sign-in.ts';
import { openPrinting } from '../../../server/printing.ts';
import { openWaiting } from '../../../server/waiting.ts';
import { filePath, TAKES } from '../../support/routes.ts';
import { addPasskey, browser, codeFor, DEVICE, NAME, ORIGIN, SESSION, type Browser } from '../../support/sign-in-browser.ts';
import { appDevice, passkeyDevice } from '../../support/sign-in.ts';
import { fakeClock } from './clock.ts';
import { git, LIBRARIAN } from './history-support.ts';
import { captureLog, tempHoard } from './hoard.ts';
import { clientFor, type Reply } from './support.ts';
import { LIST, vault, write } from './vault.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NEW = { 'If-None-Match': '*' };

/** Every part of the server behind sign-in, on a clock the test moves. */
async function served(t: Parameters<typeof tempHoard>[0]) {
  const h = vault(t);
  write(h.repo, 'lore/Tide.html', '<p>The tide.</p>');
  write(h.repo, 'projects/Plan.md', '# Plan\n');
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const clock = { at: Date.parse('2027-01-02T10:00:00Z') };
  const now = () => clock.at;
  const { lines, log } = captureLog();
  const library = await openLibrary({ repo: h.repo, library: h.library, folders: listFolders(LIST), state: h.state, log, author: null, librarian: LIBRARIAN, idleSeconds: 3600, syncSeconds: 0, uv: { command: 'uv' }, clock: fakeClock().clock });
  const ops = await openOps(library, { log, state: h.state });
  const repo = realpathSync(h.repo);
  const hoard = await openHoardTools({ repo, state: h.state, log, serves: (name) => servesFile(library.history.repo, path.join(repo, name)), uv: { command: process.execPath } });
  const waiting = await openWaiting({ store: path.join(h.root, 'scribe'), state: h.state, log });
  const printing = await openPrinting({ state: h.state, log, find: async () => null });
  const signIn = await openSignIn({ state: h.state, log, checkAfterMinutes: 30, checkEveryHours: 12, now });
  const server = createServer(library.tree, { log, ops, hoard, gate: library.history.gate, history: library.history, waiting, printing, signIn, guard: { allowHosts: [NAME] } });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await hoard.close();
    await ops.close();
    await library.close();
  });
  const client = clientFor(server, 'tablet');
  const port = (server.address() as AddressInfo).port;
  return { h, clock, now, lines, ops, library, client, port };
}
type Served = Awaited<ReturnType<typeof served>>;

/** A phone added through the routes, with its first session. */
async function phone(s: Served, name = 'Test phone') {
  const b = browser(s.client);
  const added = await addPasskey(b, await codeFor(s.h.state, 'passkey', s.now), { name });
  assert.equal(added.reply.status, 200, added.reply.body.toString());
  return { b, key: added.key };
}

const without = (b: Browser, cookie: string) => { b.jar.delete(cookie); return b; };
const removeDevices = (s: Served) => execFileSync(process.execPath, [path.resolve(import.meta.dirname, '../../../server/devices.ts'), 'remove', 'Test phone', '--state', s.h.state]);

interface Caller {
  code: 'sign_in' | 'not_added';
  /** Whether it holds a device token the server knows: what the two exceptions ask for. */
  added: boolean;
  /** Arranges the caller and gives how it asks. */
  asks(s: Served): Promise<{ headers?: Record<string, string>; b: Browser }>;
}

const CALLERS: Record<string, Caller> = {
  'nobody': { code: 'not_added', added: false, asks: async (s) => ({ b: browser(s.client) }) },
  'a device token and no session': {
    code: 'sign_in', added: true,
    async asks(s) { return { b: without((await phone(s)).b, SESSION) }; },
  },
  'a session thirty minutes after its last reported use': {
    code: 'sign_in', added: true,
    async asks(s) { const { b } = await phone(s); s.clock.at += 30 * MINUTE; return { b }; },
  },
  'a session twelve hours after its check, used all the while': {
    code: 'sign_in', added: true,
    async asks(s) {
      const { b } = await phone(s);
      for (let i = 0; i < 24; i += 1) {
        s.clock.at += 29 * MINUTE;
        assert.equal((await b.post('/v1/sign-in/used')).status, 204);
      }
      s.clock.at += 12 * HOUR - 24 * 29 * MINUTE;
      return { b };
    },
  },
  'a live session of a device since removed': {
    code: 'not_added', added: false,
    async asks(s) { const { b } = await phone(s); removeDevices(s); return { b }; },
  },
  'a session without its device cookie': {
    code: 'not_added', added: false,
    async asks(s) { return { b: without((await phone(s)).b, DEVICE) }; },
  },
  'one device\'s cookie with another\'s session': {
    code: 'sign_in', added: true,
    async asks(s) {
      const first = await phone(s, 'First');
      const second = await phone(s, 'Second');
      second.b.jar.set(SESSION, first.b.jar.get(SESSION)!);
      return { b: second.b };
    },
  },
  'a passkey device\'s token as a bearer': {
    code: 'not_added', added: false,
    async asks(s) { const p = await passkeyDevice(s.h.state, { rpId: NAME }); return { b: browser(s.client), headers: { Authorization: `Bearer ${p.token}` } }; },
  },
  'an app\'s token as a device cookie': {
    code: 'not_added', added: false,
    async asks(s) {
      const app = await appDevice(s.h.state);
      const b = browser(s.client);
      b.jar.set(DEVICE, app.headers.Authorization.split(' ')[1]!);
      return { b };
    },
  },
  'a made-up token of each kind': {
    code: 'not_added', added: false,
    async asks(s) {
      await appDevice(s.h.state);
      const b = browser(s.client);
      b.jar.set(DEVICE, 'x'.repeat(43));
      b.jar.set(SESSION, 'y'.repeat(43));
      return { b, headers: { Authorization: `Bearer ${'z'.repeat(43)}` } };
    },
  },
};

/** Every route with every method, and every channel the server registers. */
const everyRequest = (s: Served): [method: string, url: string][] => [
  ...Object.values(TAKES).flatMap(([url]) => METHODS.filter((m) => m !== 'CONNECT').map((m) => [m, url] as [string, string])),
  ...s.ops.channels.flatMap((c) => [['POST', `/v1/ops/${c}`], ['GET', `/v1/ops/${c}`]] as [string, string][]),
  ...['/v1', '/v1/', '/v1/nowhere', '/v1/sign-in/nowhere', '/v1/hoard', '/v1/ops', '/v1/log/more', '/v1/files'].map((url) => ['GET', url] as [string, string]),
];

const answeredNo = (r: Reply, method: string, code: string) => r.status === 401 && (method === 'HEAD' || r.json.code === code) && r.headers['cache-control'] === 'no-store';

for (const [who, { code, added, asks }] of Object.entries(CALLERS)) {
  test(`${who}: every route and every op answers 401 ${code}${added ? ', but a report of a page\'s error' : ''}`, async (t) => {
    const s = await served(t);
    const { b, headers } = await asks(s);
    const seq = s.library.tree.currentSeq();
    const let_by: string[] = [];
    const requests = everyRequest(s);
    assert.ok(requests.length > 400 && s.ops.channels.length > 30, 'the routes and the channels are there to be asked');
    for (const [method, url] of requests) {
      const r = await b.call(method, url, { headers });
      if (!answeredNo(r, method, code)) let_by.push(`${method} ${url} ${r.status}`);
    }
    // an empty log is refused for its body, which is past the sign-in rule
    assert.deepEqual(let_by, added ? ['POST /v1/log 400'] : []);
    assert.equal(s.library.tree.currentSeq(), seq, 'nothing was written');
  });
}

test('the twin: with a live session, and with an app\'s token, no route asks for a sign-in', async (t) => {
  const s = await served(t);
  const { b } = await phone(s);
  const app = await appDevice(s.h.state);
  for (const headers of [undefined, app.headers]) {
    const asker = headers ? browser(s.client) : b;
    for (const [url, method = 'GET'] of Object.values(TAKES)) {
      assert.notEqual((await asker.call(method, url, { headers })).status, 401, `${method} ${url}`);
    }
    for (const channel of s.ops.channels) assert.notEqual((await asker.call('POST', `/v1/ops/${channel}`, { json: null, headers })).status, 401, channel);
  }
  s.clock.at += 30 * 24 * HOUR;
  assert.equal((await browser(s.client).call('GET', '/v1/state', { headers: app.headers })).status, 200, 'an app is never asked to check');
});

/** A quick note as the phone saves one. */
const note = (b: Browser, p: string, body: string, headers: Record<string, string> = NEW) => b.call('PUT', filePath(p), { body, headers });

const blob = (repo: string, text: string) => execFileSync('git', ['hash-object', '--no-filters', '--stdin'], { cwd: repo, input: text }).toString().trim();

test('Quick-Note-Needs-No-Check: an added phone without a session may make a new page in inbox, and nothing else of the files', async (t) => {
  const s = await served(t);
  const b = without((await phone(s)).b, SESSION);
  const made = await note(b, 'inbox/Harbour lights.html', 'one');
  const version = blob(s.h.repo, 'one');
  assert.deepEqual([made.status, made.json, made.headers.etag, made.headers['cache-control']], [200, { version, seq: 0, sent: version }, `"${version}"`, 'no-store'], 'seq: a number, which the page\'s client needs, and no count of the library');
  assert.equal((await s.library.tree.read('inbox/Harbour lights.html')).bytes.toString(), 'one');

  const refusedTo: [method: string, url: string, headers: Record<string, string>][] = [
    ['PUT', filePath('inbox/New.html'), {}],
    ['PUT', filePath('inbox/New.html'), { 'If-Match': `"${version}"` }],
    ['PUT', filePath('inbox/New.html'), { 'If-None-Match': '*', 'If-Match': `"${version}"` }],
    ['PUT', filePath('inbox/New.html'), { 'If-None-Match': '"*"' }],
    ...['New.html', 'lore/New.html', 'inbox/New.md', 'inbox/New.HTML', 'INBOX/New.html', 'Inbox/New.html', 'inbox/deep/New.html', 'inbox/.html', 'library/inbox/New.html', 'inbox/New.html/x', 'inbox']
      .map((p): [string, string, Record<string, string>] => ['PUT', filePath(p), NEW]),
    ['PUT', '/v1/files/inbox/deep%2FNew.html', NEW],
    ['PUT', '/v1/files/inbox/..%2Flore%2FNew.html', NEW],
    ['PUT', '/v1/files/inbox/%2e%2e/lore/New.html', NEW],
    ['PUT', '/v1/files/lore/..%2Finbox/New.html', NEW],
    ['PUT', '/v1/files/inbox/%E0%A4%A.html', NEW],
    ...['GET', 'HEAD', 'DELETE', 'POST', 'PATCH', 'OPTIONS'].map((m): [string, string, Record<string, string>] => [m, filePath('inbox/Harbour lights.html'), NEW]),
  ];
  const seq = s.library.tree.currentSeq();
  for (const [method, url, headers] of refusedTo) {
    const r = await b.call(method, url, { headers, ...(method === 'PUT' ? { body: 'two' } : {}) });
    assert.ok(answeredNo(r, method, 'sign_in'), `${method} ${url} ${JSON.stringify(headers)}: ${r.status}`);
  }
  assert.equal(s.library.tree.currentSeq(), seq);
  assert.equal((await note(browser(s.client), 'inbox/Other.html', 'x')).json.code, 'not_added', 'and only an added phone');
});

test('a quick note\'s answer tells nothing of what is there', async (t) => {
  const s = await served(t);
  const { b: signed } = await phone(s);
  const b = without((await phone(s, 'Second')).b, SESSION);
  const secret = 'Zorblat words of another page';
  assert.equal((await note(signed, 'inbox/Harbour.html', secret)).status, 200);
  assert.equal((await note(signed, 'inbox/Quixwol.html/Vellum.md', secret)).status, 200);
  const hidden = blob(s.h.repo, secret);
  const clean = (r: Reply, what: string) => {
    const said = JSON.stringify(r.headers) + r.body.toString();
    for (const no of [hidden, 'Zorblat', 'Harbour', 'Vellum']) assert.equal(said.includes(no), false, `${what} says ${no}: ${said}`);
    assert.equal(r.headers['cache-control'], 'no-store');
  };
  const refused: [what: string, p: string, headers: Record<string, string>, status: number, code: string][] = [
    ['a name that is taken', 'inbox/Harbour.html', NEW, 412, 'stale'],
    ['a name taken, with a save id', 'inbox/Harbour.html', { ...NEW, 'Idempotency-Key': 'a-1' }, 412, 'stale'],
    ['a name that differs by case', 'inbox/HARBOUR.html', NEW, 409, 'case_clash'],
    ['a name that a folder has', 'inbox/Quixwol.html', NEW, 409, 'path_conflict'],
  ];
  for (const [what, p, headers, status, code] of refused) {
    const r = await note(b, p, 'mine', headers);
    assert.deepEqual([r.status, r.json.code, Object.keys(r.json).sort()], [status, code, ['code', 'message']], what);
    clean(r, what);
  }
  // the phone's own note, sent again under its id after the page was edited: in, and not a word of the edit
  const id = { ...NEW, 'Idempotency-Key': 'b-1' };
  const first = await note(b, 'inbox/Mine.html', 'mine', id);
  const mine = blob(s.h.repo, 'mine');
  assert.equal((await signed.call('PUT', filePath('inbox/Mine.html'), { body: secret, headers: { 'If-Match': `"${mine}"` } })).status, 200);
  for (const what of ['after an edit', 'after a delete']) {
    const again = await note(b, 'inbox/Mine.html', 'mine', id);
    assert.deepEqual([again.status, again.json, again.headers.etag], [200, { version: mine, seq: 0, sent: mine }, first.headers.etag], what);
    clean(again, what);
    if (what === 'after an edit') assert.equal((await signed.call('DELETE', filePath('inbox/Mine.html'), { headers: { 'If-Match': `"${hidden}"` } })).status, 200);
  }
  const reused = await note(b, 'inbox/Mine.html', 'other words', id);
  assert.deepEqual([reused.status, reused.json.code, Object.keys(reused.json).sort()], [422, 'key_reused', ['code', 'message']]);
  // the twin: signed in, the same refusals say what is there
  assert.equal((await note(signed, 'inbox/Harbour.html', 'mine')).json.version, hidden);
  assert.equal((await note(signed, 'inbox/HARBOUR.html', 'mine')).json.path, 'inbox/Harbour.html');
  assert.equal((await note(signed, 'inbox/Quixwol.html', 'mine')).json.path, 'inbox/Quixwol.html/Vellum.md');
});

const MIB = 1024 * 1024;

/** A PUT sent in pieces, which says no length ahead. */
function inPieces(port: number, url: string, headers: Record<string, string>, body: Buffer): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method: 'PUT', path: url, headers: { ...headers, 'Transfer-Encoding': 'chunked' } }, (res) => { res.resume(); resolve(res.statusCode!); });
    req.on('error', reject);
    for (let at = 0; at < body.length; at += 64 * 1024) req.write(body.subarray(at, at + 64 * 1024));
    req.end();
  });
}

test('without a session a quick note is read to one mebibyte; signed in, to the usual limit', async (t) => {
  const s = await served(t);
  const { b: signed } = await phone(s);
  const b = without((await phone(s, 'Second')).b, SESSION);
  const cookie = { ...NEW, Cookie: `${DEVICE}=${b.jar.get(DEVICE)}` };
  assert.equal((await note(b, 'inbox/Full.html', 'a'.repeat(MIB))).status, 200);
  const seq = s.library.tree.currentSeq();
  const over = await note(b, 'inbox/Zorblat.html', 'a'.repeat(MIB + 1));
  assert.deepEqual([over.status, over.json.code], [413, 'too_large']);
  assert.equal(await inPieces(s.port, filePath('inbox/Zorblat.html'), cookie, Buffer.alloc(MIB + 1, 'a')), 413);
  assert.equal(s.library.tree.currentSeq(), seq);
  assert.equal((await note(signed, 'inbox/Zorblat.html', 'a'.repeat(MIB + 1))).status, 200, 'the same note goes once there is a session');
  const app = await appDevice(s.h.state);
  assert.equal((await note(browser(s.client), 'inbox/Vellum.html', 'a'.repeat(MIB + 1), { ...NEW, ...app.headers })).status, 200);
  const logged = s.lines.filter((l) => l.msg === 'request' && l.status === 413);
  assert.deepEqual(logged.map((l) => [l.path, l.code]), [['/v1/files', 'too_large'], ['/v1/files', 'too_large']]);
});

test('a note too long is refused only once all of it has come, so the answer is not lost with the connection', async (t) => {
  const s = await served(t);
  const b = without((await phone(s)).b, SESSION);
  const headers = { ...NEW, Cookie: `${DEVICE}=${b.jar.get(DEVICE)}`, 'Content-Length': String(MIB + 2) };
  let status: number | undefined;
  const answered = new Promise<void>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: s.port, method: 'PUT', path: filePath('inbox/Zorblat.html'), headers }, (res) => { status = res.statusCode; res.resume(); resolve(); });
    req.on('error', reject);
    req.write(Buffer.alloc(MIB + 1, 'a'));
    setTimeout(() => { assert.equal(status, undefined, 'refused while the last byte was still to come'); req.end('a'); }, 200);
  });
  await answered;
  assert.equal(status, 413);
});

test('without a session a device makes 200 new notes in any hour, then is told how long to wait', async (t) => {
  const s = await served(t);
  const { b: signed } = await phone(s);
  const b = without((await phone(s, 'Second')).b, SESSION);
  const other = without((await phone(s, 'Third')).b, SESSION);
  // what is not saved takes no place
  assert.equal((await note(signed, 'inbox/Taken.html', 'one')).status, 200);
  assert.equal((await note(b, 'inbox/Taken.html', 'two')).status, 412);
  assert.equal((await note(b, 'inbox/Long.html', 'a'.repeat(MIB + 1))).status, 413);

  assert.equal((await note(b, 'inbox/First.html', 'first')).status, 200);
  s.clock.at += 10 * MINUTE;
  // all at once, so that none is counted only after it is saved
  const many = await Promise.all(Array.from({ length: 205 }, (_, i) => note(b, `inbox/Note ${i}.html`, `n${i}`)));
  assert.deepEqual([many.filter((r) => r.status === 200).length, many.filter((r) => r.status === 429).length], [199, 6]);
  const seq = s.library.tree.currentSeq();
  const refused = await note(b, 'inbox/Quixwol.html', 'more');
  assert.deepEqual([refused.status, refused.json.code, refused.headers['retry-after']], [429, 'too_many', String(50 * 60)]);
  assert.equal(s.library.tree.currentSeq(), seq);

  assert.equal((await note(other, 'inbox/Other.html', 'x')).status, 200, 'each device has its own count');
  const own = without((await phone(s, 'Fourth')).b, SESSION);
  assert.equal((await note(own, 'inbox/Own.html', 'x')).status, 200);
  assert.equal((await note(signed, 'inbox/Signed.html', 'x')).status, 200);

  s.clock.at += 50 * MINUTE - 1;
  assert.equal((await note(b, 'inbox/Quixwol.html', 'more')).headers['retry-after'], '1');
  s.clock.at += 1;
  assert.equal((await note(b, 'inbox/Quixwol.html', 'more')).status, 200, 'the first is an hour old');
  assert.equal((await note(b, 'inbox/Vellum.html', 'more')).status, 429, 'and only the first');
  assert.equal(s.lines.some((l) => JSON.stringify(l).includes('Quixwol') && l.status === 429), false);
  assert.ok(s.lines.some((l) => l.msg === 'request' && l.status === 429 && l.path === '/v1/files' && l.code === 'too_many'));
});

test('a device with a session is not counted, however many it saves', async (t) => {
  const s = await served(t);
  const { b } = await phone(s);
  const many = await Promise.all(Array.from({ length: 201 }, (_, i) => note(b, `inbox/Note ${i}.html`, `n${i}`)));
  assert.deepEqual([...new Set(many.map((r) => r.status))], [200]);
});

test('without a session a page\'s error reports are counted too, apart from the notes', async (t) => {
  const s = await served(t);
  const { b: signed } = await phone(s);
  const b = without((await phone(s, 'Second')).b, SESSION);
  const report = (who: Browser) => who.post('/v1/log', { message: 'x' });
  const many = [];
  for (let i = 0; i < 201; i += 1) many.push((await report(b)).status);
  assert.deepEqual([many.filter((status) => status === 200).length, many.at(-1)], [200, 429]);
  assert.equal((await report(b)).headers['retry-after'], String(60 * 60));
  assert.equal((await report(signed)).status, 200);
  assert.equal((await note(b, 'inbox/Still.html', 'x')).status, 200);
});

/** The status of a request whose body never ends, or 'waits' when the server wants it first. */
function unfinished(port: number, method: string, url: string, headers: Record<string, string>): Promise<number | 'waits'> {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, method, path: url, headers: { ...headers, 'Transfer-Encoding': 'chunked' } }, (res) => { resolve(res.statusCode!); req.destroy(); });
    req.on('error', () => {});
    req.write('{');
    setTimeout(() => { resolve('waits'); req.destroy(); }, 2000).unref();
  });
}

test('a refused request is refused before its body is read', async (t) => {
  const s = await served(t);
  const app = await appDevice(s.h.state);
  for (const [method, url] of [['PUT', filePath('lore/Tide.html')], ['POST', '/v1/moves'], ['POST', '/v1/ops/ping'], ['POST', '/v1/log'], ['PUT', filePath('inbox/New.html')], ['POST', `/v1/waiting/${'0'.repeat(64)}/keep`]] as const) {
    assert.equal(await unfinished(s.port, method, url, { 'Idempotency-Key': 'k' }), 401, `${method} ${url}`);
  }
  assert.equal(await unfinished(s.port, 'POST', '/v1/moves', app.headers), 'waits', 'the twin: a request let by is read');
});

test('the files of the page hold no notes and stay open', async (t) => {
  const s = await served(t);
  assert.equal((await browser(s.client).call('GET', '/elsewhere')).status, 404);
  assert.equal((await browser(s.client, NAME, ORIGIN).call('GET', '/')).status, 404, 'no page is built here, and no sign-in is asked for');
});

test('what stands for the computer itself gets no exception: a request from loopback with no token is refused', async (t) => {
  const s = await served(t);
  unlinkSync(path.join(s.h.repo, 'secret.txt'));
  for (const host of ['127.0.0.1', 'localhost']) {
    assert.equal((await s.client.call('GET', '/v1/state', { headers: { Host: host } })).status, 401, host);
  }
});
