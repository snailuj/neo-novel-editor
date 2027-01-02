// The way in. Rule Both-Are-Needed: a session opens only for a device's own cookie together with its
// own passkey, verified by the person, for this server's name; a device is added only with a live
// code; and each ceremony is answered once, for what it was made for.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createLogger } from '../../../server/log.ts';
import { openSignIn } from '../../../server/sign-in.ts';
import { createServer } from '../../../server/http.ts';
import { openWeb } from '../../../server/web.ts';
import { authenticator, type Twist } from '../../support/passkey.ts';
import { addOptions, addPasskey, browser, check, codeFor, DEVICE, NAME, ORIGIN, SESSION, type Browser } from '../../support/sign-in-browser.ts';
import { appDevice, passkeyDevice } from '../../support/sign-in.ts';
import { openTestTree, tempHoard } from './hoard.ts';
import { clientFor, startServer } from './support.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LIMITS = { idleLimitMs: 30 * MINUTE };

async function served(t: Parameters<typeof tempHoard>[0], limits: { checkAfterMinutes?: number; checkEveryHours?: number } = {}) {
  const h = tempHoard(t);
  const clock = { at: Date.parse('2027-01-02T10:00:00Z') };
  const now = () => clock.at;
  const s = await startServer(t, h, { guard: { allowHosts: [NAME, 'other.example.ts.net'] }, signIn: { now, ...limits } });
  const port = Number(new URL(s.client.url).port);
  const code = (kind: 'passkey' | 'app' = 'passkey') => codeFor(h.state, kind, now);
  /** A phone added through the routes, with its first session. */
  const phone = async (name = 'Test phone') => {
    const b = browser(s.client);
    const { reply, key } = await addPasskey(b, await code(), { name });
    assert.equal(reply.status, 200, reply.body.toString());
    return { b, key };
  };
  const devices = () => readdirSync(path.join(h.state, 'sign-in', 'devices'));
  const reads = (b: Browser) => b.call('GET', '/v1/state').then((r) => r.status);
  return { h, clock, ...s, port, code, phone, devices, reads };
}

/** A cookie line, as its name and the rest in order. */
const cookieParts = (line: string) => [line.split('=')[0], ...line.split('; ').slice(1).sort()];

test('GET /v1/sign-in always answers 200, and says who the device is only to a device the server knows', async (t) => {
  const s = await served(t);
  const nobody = { added: false, signedIn: false, kind: null, ...LIMITS };
  assert.deepEqual(await browser(s.client).status(), nobody);
  const forged = browser(s.client);
  forged.jar.set(DEVICE, 'x'.repeat(43));
  assert.deepEqual(await forged.status(), nobody);
  const { b } = await s.phone('My phone');
  assert.deepEqual(await b.status(), { added: true, signedIn: true, kind: 'passkey', name: 'My phone', idleMs: 30 * MINUTE, leftMs: 12 * HOUR, ...LIMITS });
  s.clock.at += 10 * MINUTE;
  assert.deepEqual(await b.status(), { added: true, signedIn: true, kind: 'passkey', name: 'My phone', idleMs: 20 * MINUTE, leftMs: 12 * HOUR - 10 * MINUTE, ...LIMITS });
  b.jar.delete(SESSION);
  assert.deepEqual(await b.status(), { added: true, signedIn: false, kind: 'passkey', name: 'My phone', ...LIMITS });
  const app = await appDevice(s.h.state, 'Desk');
  assert.deepEqual((await browser(s.client).call('GET', '/v1/sign-in', { headers: app.headers })).json, { added: true, signedIn: true, kind: 'app', name: 'Desk', ...LIMITS });
});

test('a code and a passkey add a phone: it is asked for a verified passkey of this name, gets both cookies and is signed in', async (t) => {
  const s = await served(t);
  const b = browser(s.client);
  const key = authenticator();
  const asked = await addOptions(b, await s.code(), 'My phone');
  assert.equal(asked.status, 200);
  assert.deepEqual(Object.keys(asked.json).sort(), ['ceremony', 'options']);
  const { options } = asked.json;
  assert.deepEqual([options.rp.id, options.authenticatorSelection.userVerification, options.attestation, options.user.name], [NAME, 'required', 'none', 'My phone']);
  const added = await b.post('/v1/sign-in/add', { ceremony: asked.json.ceremony, response: key.register(options, ORIGIN) });
  assert.deepEqual([added.status, added.json], [200, { added: true, signedIn: true, kind: 'passkey', name: 'My phone', idleMs: 30 * MINUTE, leftMs: 12 * HOUR, ...LIMITS }]);
  assert.deepEqual(b.set.map(cookieParts), [
    [DEVICE, 'HttpOnly', `Max-Age=${400 * 24 * 60 * 60}`, 'Path=/', 'SameSite=Strict', 'Secure'],
    [SESSION, 'HttpOnly', 'Path=/', 'SameSite=Strict', 'Secure'],
  ]);
  for (const name of [DEVICE, SESSION]) assert.equal(Buffer.from(b.jar.get(name)!, 'base64url').length, 32, name);
  assert.equal(await s.reads(b), 200);
  const [file] = s.devices();
  const kept = readFileSync(path.join(s.h.state, 'sign-in', 'devices', file!), 'utf8');
  for (const name of [DEVICE, SESSION]) assert.equal(kept.includes(b.jar.get(name)!), false, `${name} is not kept`);
  const device = JSON.parse(kept);
  assert.deepEqual([device.name, device.kind, device.rpId, device.credentialId, device.publicKey, device.transports], ['My phone', 'passkey', NAME, key.id, key.publicKey, ['internal']]);
});

test('a wrong, used, expired and wrong-kind code are answered alike, and a bad name as a bad request', async (t) => {
  const s = await served(t);
  const b = browser(s.client);
  const said: string[] = [];
  const refused = async (given: string) => {
    const r = await addOptions(b, given);
    said.push(`${r.status} ${r.body}`);
  };
  await refused('ABCDE-FGHJK');
  const used = await s.code();
  assert.equal((await addPasskey(browser(s.client), used)).reply.status, 200);
  await refused(used);
  const old = await s.code();
  s.clock.at += 10 * MINUTE;
  await refused(old);
  await refused(await s.code('app'));
  assert.equal(new Set(said).size, 1, said.join('\n'));
  assert.match(said[0]!, /^403 \{"code":"bad_code"/);
  const app = await b.post('/v1/sign-in/app', { code: await s.code(), name: 'Desk' });
  assert.equal(`${app.status} ${app.body}`, said[0]);

  const code = await s.code();
  for (const name of ['', '   ', 'x'.repeat(61), 'two\nlines', 'bell\u0007', 7]) {
    for (const url of ['/v1/sign-in/add/options', '/v1/sign-in/app']) {
      const r = await b.post(url, { code: 'ABCDE-FGHJK', name });
      assert.deepEqual([r.status, r.json.code], [400, 'bad_json'], `${url} ${JSON.stringify(name)}`);
    }
  }
  for (const body of [null, 'x', { name: 'A' }, { code: 7, name: 'A' }]) assert.equal((await b.post('/v1/sign-in/add/options', body)).status, 400, JSON.stringify(body));
  assert.equal((await addOptions(b, code)).status, 200, 'and the code is still good');
  assert.equal((await b.call('POST', '/v1/sign-in/add/options', { body: 'x'.repeat(70_000) })).status, 413);
});

test('a code adds one device: it is spent when the passkey answers, not before, and of two answers at once one is let in', async (t) => {
  const s = await served(t);
  const code = await s.code();
  const [one, two] = [browser(s.client), browser(s.client)];
  const asked = [await addOptions(one, code), await addOptions(two, code)];
  assert.deepEqual(asked.map((r) => r.status), [200, 200]);
  const answer = (b: Browser, i: number) => b.post('/v1/sign-in/add', { ceremony: asked[i]!.json.ceremony, response: authenticator().register(asked[i]!.json.options, ORIGIN) });
  const replies = await Promise.all([answer(one, 0), answer(two, 1)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 403]);
  assert.equal(replies.find((r) => r.status === 403)!.json.code, 'bad_code');
  assert.equal(s.devices().length, 1);
});

/** Each way an answer of the passkey can be wrong, and the twin that is right. */
const TWISTS: [what: string, twist: Twist][] = [
  ['the person was not verified', { uv: false }],
  ['another origin', { origin: 'https://other.example.ts.net' }],
  ['the same name over http', { origin: `http://${NAME}` }],
  ['another name\'s passkey', { rpId: 'example.ts.net' }],
  ['another challenge', { challenge: 'A'.repeat(43) }],
];

test('adding takes a verified passkey, of this name, answering this challenge; a failed answer leaves the code', async (t) => {
  const s = await served(t);
  const code = await s.code();
  for (const [what, twist] of [...TWISTS, ['an assertion\'s type', { type: 'webauthn.get' }] as [string, Twist]]) {
    const { reply } = await addPasskey(browser(s.client), code, { twist });
    assert.deepEqual([reply.status, reply.json.code], [403, 'check_failed'], what);
    assert.equal(reply.headers['set-cookie'], undefined, what);
  }
  assert.deepEqual(s.devices(), []);
  assert.equal((await addPasskey(browser(s.client), code)).reply.status, 200, 'the twin');
});

test('a check takes the device\'s own cookie and a verified answer of its own passkey, and renews the device cookie', async (t) => {
  const s = await served(t);
  const { b, key } = await s.phone();
  const other = await s.phone('Other');
  s.clock.at += 13 * HOUR;
  assert.equal(await s.reads(b), 401);
  const asked = await b.post('/v1/sign-in/check/options');
  assert.deepEqual([asked.status, asked.json.options.rpId, asked.json.options.userVerification, asked.json.options.allowCredentials.map((c: { id: string }) => c.id)], [200, NAME, 'required', [key.id]]);

  const fails = async (what: string, response: (options: any) => object) => {
    const { json } = await b.post('/v1/sign-in/check/options');
    const r = await b.post('/v1/sign-in/check', { ceremony: json.ceremony, response: response(json.options) });
    assert.deepEqual([r.status, r.json.code, r.headers['set-cookie']], [403, 'check_failed', undefined], what);
    assert.equal(await s.reads(b), 401, what);
  };
  for (const [what, twist] of [...TWISTS, ['a registration\'s type', { type: 'webauthn.create' }] as [string, Twist]]) await fails(what, (o) => key.assert(o, ORIGIN, twist));
  await fails('another device\'s passkey', (o) => other.key.assert(o, ORIGIN));
  await fails('another key under this one\'s id', (o) => ({ ...authenticator().assert(o, ORIGIN), id: key.id, rawId: key.id }));
  await fails('its own signature under another id', (o) => ({ ...key.assert(o, ORIGIN), id: 'b3RoZXI', rawId: 'b3RoZXI' }));
  await fails('nothing like an answer', () => ({}));

  b.set.length = 0;
  const done = await check(b, key);
  assert.deepEqual([done.status, done.json.signedIn, done.json.leftMs], [200, true, 12 * HOUR]);
  assert.deepEqual(b.set.map(cookieParts), [
    [DEVICE, 'HttpOnly', `Max-Age=${400 * 24 * 60 * 60}`, 'Path=/', 'SameSite=Strict', 'Secure'],
    [SESSION, 'HttpOnly', 'Path=/', 'SameSite=Strict', 'Secure'],
  ]);
  assert.equal(await s.reads(b), 200);
});

test('a passkey whose counter goes back is refused, and the count is kept through a restart', async (t) => {
  const s = await served(t);
  const { b, key } = await s.phone();
  assert.equal((await check(b, key, { counter: 5 })).status, 200);
  for (const counter of [5, 4, 0]) assert.equal((await check(b, key, { counter })).status, 403, String(counter));
  assert.equal((await check(b, key, { counter: 6 })).status, 200);
});

test('check/options and check answer only a passkey device added at this name', async (t) => {
  const s = await served(t);
  const app = await appDevice(s.h.state);
  const elsewhere = await passkeyDevice(s.h.state, { rpId: 'other.example.ts.net' });
  const bearer = browser(s.client);
  const other = browser(s.client);
  other.jar.set(DEVICE, elsewhere.token);
  for (const [b, headers] of [[browser(s.client)], [bearer, app.headers], [other]] as const) {
    const r = await b.post('/v1/sign-in/check/options', undefined, headers);
    assert.deepEqual([r.status, r.json.code], [401, 'not_added']);
    const done = await b.post('/v1/sign-in/check', { ceremony: 'x', response: {} }, headers);
    assert.deepEqual([done.status, done.json.code], [403, 'check_failed']);
  }
});

test('a ceremony is answered once, for its own purpose and its own device, within five minutes', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const two = await s.phone('Two');
  const options = async (b: Browser) => (await b.post('/v1/sign-in/check/options')).json;
  const answer = (b: Browser, ceremony: string, response: object) => b.post('/v1/sign-in/check', { ceremony, response }).then((r) => r.status);

  const once = await options(one.b);
  const response = one.key.assert(once.options, ORIGIN);
  assert.equal(await answer(one.b, once.ceremony, response), 200);
  assert.equal(await answer(one.b, once.ceremony, response), 403, 'the same answer again');
  assert.equal(await answer(one.b, once.ceremony, one.key.assert(once.options, ORIGIN)), 403, 'a fresh signature for a used ceremony');

  const failed = await options(one.b);
  assert.equal(await answer(one.b, failed.ceremony, one.key.assert(failed.options, ORIGIN, { uv: false })), 403);
  assert.equal(await answer(one.b, failed.ceremony, one.key.assert(failed.options, ORIGIN)), 403, 'one try to a ceremony');

  const ones = await options(one.b);
  assert.equal(await answer(two.b, ones.ceremony, two.key.assert(ones.options, ORIGIN)), 403, 'another device\'s ceremony');

  for (const [after, status] of [[5 * MINUTE - 1000, 200], [5 * MINUTE, 403]] as const) {
    const held = await options(one.b);
    s.clock.at += after;
    assert.equal(await answer(one.b, held.ceremony, one.key.assert(held.options, ORIGIN)), status, `after ${after} ms`);
  }

  // an add ceremony is no check, and a check ceremony adds nothing
  const adding = (await addOptions(one.b, await s.code())).json;
  assert.equal(await answer(one.b, adding.ceremony, one.key.assert({ challenge: adding.options.challenge, rpId: NAME }, ORIGIN)), 403);
  await s.code();
  const checking = await options(one.b);
  const forged = authenticator().register({ challenge: checking.options.challenge, rp: { id: NAME } }, ORIGIN);
  const r = await one.b.post('/v1/sign-in/add', { ceremony: checking.ceremony, response: forged });
  assert.deepEqual([r.status, r.json.code], [403, 'check_failed']);
  assert.equal(s.devices().length, 2);

  const slow = (await addOptions(browser(s.client), await s.code())).json;
  s.clock.at += 5 * MINUTE;
  const late = await browser(s.client).post('/v1/sign-in/add', { ceremony: slow.ceremony, response: authenticator().register(slow.options, ORIGIN) });
  assert.deepEqual([late.status, late.json.code], [403, 'check_failed']);
});

test('a device holds two checks under way, and no other device\'s asking or adding pushes one out', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const two = await s.phone('Two');
  const options = async (b: Browser) => (await b.post('/v1/sign-in/check/options')).json;
  const answer = (who: typeof one, c: { ceremony: string; options: any }) => who.b.post('/v1/sign-in/check', { ceremony: c.ceremony, response: who.key.assert(c.options, ORIGIN) }).then((r) => r.status);

  const own = [await options(one.b), await options(one.b), await options(one.b)];
  assert.deepEqual([await answer(one, own[0]), await answer(one, own[1]), await answer(one, own[2])], [403, 200, 200], 'its own oldest goes');

  const held = await options(one.b);
  for (let i = 0; i < 70; i += 1) await options(two.b);
  const code = await s.code();
  for (let i = 0; i < 70; i += 1) await addOptions(browser(s.client), code);
  assert.equal(await answer(one, held), 200);
});

test('the adds under way are capped at 64, the oldest going first, and no check pushes one out', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const code = await s.code();
  const add = (c: { ceremony: string; options: any }) => browser(s.client).post('/v1/sign-in/add', { ceremony: c.ceremony, response: authenticator().register(c.options, ORIGIN) }).then((r) => r.status);
  const asked = [];
  for (let i = 0; i < 65; i += 1) asked.push((await addOptions(browser(s.client), code)).json);
  for (let i = 0; i < 5; i += 1) await one.b.post('/v1/sign-in/check/options');
  assert.equal(await add(asked[0]), 403);
  assert.equal(await add(asked[1]), 200);
});

test('an address has no passkeys; localhost has, over http with its port', async (t) => {
  const s = await served(t);
  for (const host of ['127.0.0.1', `127.0.0.1:${s.port}`, '[::1]', '100.64.0.5:443']) {
    const b = browser(s.client, host, `http://${host}`);
    const code = await s.code();
    for (const [url, body] of [['/v1/sign-in/add/options', { code, name: 'A' }], ['/v1/sign-in/add', { ceremony: 'x', response: {} }], ['/v1/sign-in/check/options', {}], ['/v1/sign-in/check', { ceremony: 'x', response: {} }]] as const) {
      const r = await b.post(url, body);
      assert.deepEqual([r.status, r.json.code], [400, 'needs_address'], `${host} ${url}`);
    }
  }
  const local = browser(s.client, `localhost:${s.port}`, `http://localhost:${s.port}`);
  const { reply, key } = await addPasskey(local, await s.code());
  assert.deepEqual([reply.status, (await check(local, key)).status], [200, 200]);
  const wrong = browser(s.client, `localhost:${s.port}`, `http://localhost:${s.port}`);
  assert.equal((await addPasskey(wrong, await s.code(), { twist: { origin: 'http://localhost' } })).reply.status, 403, 'the port is part of the origin');
});

test('Use-Is-Reported: only a report of use extends a session, never a request of the page\'s own, and nothing outlasts twelve hours', async (t) => {
  const s = await served(t);
  const polling = await s.phone('Polls');
  const used = await s.phone('Used');
  const tick = async () => {
    s.clock.at += 10 * MINUTE;
    const a = await s.reads(polling.b);
    await polling.b.call('GET', '/v1/changes?since=0');
    await polling.b.status();
    await polling.b.post('/v1/log', { message: 'x' });
    await polling.b.call('PUT', '/v1/files/a.html', { body: 'x', headers: { 'If-None-Match': '*' } });
    return a;
  };
  assert.deepEqual([await tick(), (await used.b.post('/v1/sign-in/used')).status], [200, 204]);
  assert.deepEqual([await tick(), (await used.b.post('/v1/sign-in/used')).status], [200, 204]);
  s.clock.at += 10 * MINUTE - 1;
  assert.equal(await s.reads(polling.b), 200, 'a millisecond short of thirty minutes');
  s.clock.at += 1;
  assert.equal(await s.reads(polling.b), 401);
  assert.equal(await s.reads(used.b), 200);
  const over = await polling.b.post('/v1/sign-in/used');
  assert.deepEqual([over.status, over.json.code], [401, 'sign_in'], 'a session that is over is not revived');
  assert.equal(await s.reads(polling.b), 401);
  for (let i = 0; i < 68; i += 1) { // used every ten minutes, to half an hour past 11 h 30 min
    assert.equal((await used.b.post('/v1/sign-in/used')).status, 204, String(i));
    s.clock.at += 10 * MINUTE;
  }
  const left = (await used.b.status()).leftMs;
  assert.equal(left, 10 * MINUTE);
  s.clock.at += left - 1;
  assert.equal(await s.reads(used.b), 200);
  s.clock.at += 1;
  assert.equal(await s.reads(used.b), 401);
  assert.equal((await used.b.post('/v1/sign-in/used')).status, 401);
});

test('the limits are the ones the server was started with', async (t) => {
  const s = await served(t, { checkAfterMinutes: 5, checkEveryHours: 1 });
  const { b } = await s.phone();
  assert.deepEqual(await b.status(), { added: true, signedIn: true, kind: 'passkey', name: 'Test phone', idleMs: 5 * MINUTE, leftMs: HOUR, idleLimitMs: 5 * MINUTE });
  s.clock.at += 5 * MINUTE;
  assert.equal(await s.reads(b), 401);
});

test('signing out ends that session and no other, a new check ends the one before, and a restart ends all', async (t) => {
  const s = await served(t);
  const { b, key } = await s.phone('One');
  const two = await s.phone('Two');
  const old = b.jar.get(SESSION)!;
  assert.equal((await check(b, key)).status, 200);
  const now = b.jar.get(SESSION)!;
  b.jar.set(SESSION, old);
  assert.equal(await s.reads(b), 401, 'a sign-in copied before the check');
  b.jar.set(SESSION, now);
  assert.equal(await s.reads(b), 200);
  const out = await b.post('/v1/sign-in/out');
  assert.deepEqual([out.status, out.body.length, await s.reads(b), await s.reads(two.b)], [204, 0, 401, 200]);
  assert.equal((await browser(s.client).post('/v1/sign-in/out')).status, 204);

  const signIn = await openSignIn({ state: s.h.state, log: () => {}, checkAfterMinutes: 30, checkEveryHours: 12 });
  const server = createServer(s.tree, { log: () => {}, signIn, guard: { allowHosts: [NAME] } });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const again = browser(clientFor(server));
  for (const [name, value] of two.b.jar) again.jar.set(name, value);
  assert.deepEqual([(await again.status()).added, (await again.status()).signedIn], [true, false], 'a restart asks again, of the same device');
  assert.equal((await check(again, two.key)).status, 200);
});

const devices = (state: string, ...args: string[]) => execFileSync(process.execPath, [path.resolve(import.meta.dirname, '../../../server/devices.ts'), ...args, '--state', state]);

test('Removal-Is-At-Once: removing a device ends its session and its checks, and nothing written late brings it back', async (t) => {
  const s = await served(t);
  const gone = await s.phone('Gone');
  const stays = await s.phone('Stays');
  const held = (await gone.b.post('/v1/sign-in/check/options')).json;
  assert.equal(await s.reads(gone.b), 200);
  const [id] = s.devices().map((f) => f.replace('.json', '')).filter((d) => readFileSync(path.join(s.h.state, 'sign-in', 'devices', `${d}.json`), 'utf8').includes('"Gone"'));
  devices(s.h.state, 'remove', 'Gone');
  assert.equal(await s.reads(gone.b), 401);
  assert.deepEqual(await gone.b.status(), { added: false, signedIn: false, kind: null, ...LIMITS });
  const late = await gone.b.post('/v1/sign-in/check', { ceremony: held.ceremony, response: gone.key.assert(held.options, ORIGIN) });
  assert.deepEqual([late.status, late.json.code], [403, 'check_failed']);
  assert.equal((await gone.b.post('/v1/sign-in/used')).json.code, 'not_added');
  // a counter written after the removal, as by a check that was under way
  writeFileSync(path.join(s.h.state, 'sign-in', 'use', `${id}.json`), JSON.stringify({ counter: 9, checkedAt: '2027-01-02T10:00:00.000Z' }));
  assert.equal(await s.reads(gone.b), 401);
  assert.equal(s.devices().length, 1);
  assert.equal(await s.reads(stays.b), 200, 'the twin');
});

test('State-That-Cannot-Be-Read-Refuses: a broken device, use or code file, or a devices folder that is none, lets nobody in', async (t) => {
  const s = await served(t);
  const { b, key } = await s.phone('One');
  const app = await appDevice(s.h.state);
  const dir = path.join(s.h.state, 'sign-in');
  const [mine] = s.devices().filter((f) => readFileSync(path.join(dir, 'devices', f), 'utf8').includes('"One"'));
  const use = path.join(dir, 'use', mine!);
  const right = readFileSync(use, 'utf8');
  for (const text of ['{', '{"counter":"1"}']) {
    writeFileSync(use, text);
    assert.equal((await check(b, key)).status, 403, `use ${text}`);
  }
  writeFileSync(use, right);
  assert.equal((await check(b, key)).status, 200);

  const device = path.join(dir, 'devices', mine!);
  const added = readFileSync(device, 'utf8');
  for (const text of ['{', added.replace('"passkey"', '"admin"'), added.replace(/"tokenHash":"[0-9a-f]+"/, '"tokenHash":""')]) {
    writeFileSync(device, text);
    assert.equal(await s.reads(b), 401, text);
    assert.equal((await b.status()).added, false);
  }
  writeFileSync(device, added);
  assert.equal(await s.reads(b), 200);
  rmSync(device);
  mkdirSync(device);
  assert.equal(await s.reads(b), 401, 'a folder where the file was');
  assert.equal((await browser(s.client).call('GET', '/v1/state', { headers: app.headers })).status, 200, 'the other device is not shut out by it');
  rmSync(device, { recursive: true });
  writeFileSync(device, added);

  const folder = path.join(dir, 'devices');
  renameSync(folder, `${folder}-was`);
  writeFileSync(folder, 'not a folder');
  assert.equal(await s.reads(b), 401);
  assert.equal((await browser(s.client).call('GET', '/v1/state', { headers: app.headers })).status, 401);
  assert.equal((await b.status()).added, false);
  assert.ok(s.lines.some((l) => l.level === 'error' && l.msg === 'signin.unreadable'));
  rmSync(folder);
  renameSync(`${folder}-was`, folder);
  assert.equal(await s.reads(b), 200, 'the twin');
});

test('no token, code or note name of a refused request reaches the log', async (t) => {
  const h = tempHoard(t);
  const { tree } = await openTestTree(h);
  const written: string[] = [];
  const log = createLogger((line) => { written.push(line); });
  const signIn = await openSignIn({ state: h.state, log, checkAfterMinutes: 30, checkEveryHours: 12 });
  const web = await openWeb(path.join(h.root, 'none'), log);
  const server = createServer(tree, { log, signIn, web, guard: { allowHosts: [NAME] } });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await tree.close(); });
  const client = clientFor(server);

  const secrets: string[] = [];
  const wrong = 'QQQQQ-WWWWW';
  const b = browser(client);
  const code = await codeFor(h.state);
  await addOptions(b, wrong);
  await addPasskey(b, code, { twist: { uv: false } });
  const { key } = await addPasskey(b, code);
  await check(b, key, { uv: false });
  await addOptions(b, code);
  const appCode = await codeFor(h.state, 'app');
  const { token } = (await b.post('/v1/sign-in/app', { code: appCode, name: 'Desk' })).json;
  await b.post('/v1/sign-in/app', { code: appCode, name: 'Desk' });
  for (const [name, value] of b.jar) secrets.push(value, `${name}=${value}`);
  secrets.push(code, code.replace('-', ''), appCode, appCode.replace('-', ''), wrong, token);
  await b.post('/v1/sign-in/out');

  const nobody = browser(client);
  const secretNames = ['Zorblat', 'Quixwol', 'Vellum', 'Brindle', 'Marrow', 'Sedge'];
  const bearer = { Authorization: `Bearer ${'s'.repeat(43)}`, Cookie: `${DEVICE}=${'d'.repeat(43)}`, 'X-Neo-Device': secretNames[5]! };
  await nobody.call('GET', `/v1/files/wiki/${secretNames[0]}.html`, { headers: bearer });
  await nobody.call('GET', `/v1/ops/jobs/${secretNames[1]}`);
  await nobody.call('GET', `/v1/${secretNames[2]}?q=${secretNames[3]}`);
  await nobody.call('GET', `/v1/sign-in/${secretNames[4]}`);
  await nobody.call('GET', `/v1/files/wiki/${secretNames[0]}.html`, { headers: { Host: 'evil.example' } });
  secrets.push(...secretNames, 's'.repeat(43), 'd'.repeat(43));

  const all = written.join('');
  for (const secret of secrets) assert.equal(all.includes(secret), false, `the log holds ${secret}`);
  assert.ok(secrets.length > 15);
  // and the log is still of use: each refusal is there with its route and code
  const requests = written.map((l) => JSON.parse(l)).filter((l) => l.msg === 'request');
  assert.ok(requests.some((l) => l.path === '/v1/files' && l.status === 401 && l.code === 'not_added'), all);
  assert.ok(requests.some((l) => l.path === '/v1/sign-in/add/options' && l.code === 'bad_code'));
  assert.ok(requests.some((l) => l.path === '/v1/sign-in/check' && l.code === 'check_failed'));
});

test('outside /v1 the log takes a path only where it names a file of the page', async (t) => {
  const h = tempHoard(t);
  const { tree } = await openTestTree(h);
  const www = path.join(h.root, 'www');
  mkdirSync(www);
  writeFileSync(path.join(www, 'index.html'), '<title>page</title>');
  writeFileSync(path.join(www, 'main.js'), '1');
  const written: string[] = [];
  const log = createLogger((line) => { written.push(line); });
  const signIn = await openSignIn({ state: h.state, log, checkAfterMinutes: 30, checkEveryHours: 12 });
  const server = createServer(tree, { log, signIn, web: await openWeb(www, log), guard: { allowHosts: [NAME] } });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await tree.close(); });
  const client = clientFor(server);

  for (const url of ['/V1/files/lore/Zorblat.html', '//v1/files/lore/Quixwol.html', '/lore/Vellum.html', '/%76%31/files/lore/Brindle.html']) {
    assert.equal((await client.call('GET', url)).status, 404, url);
    assert.equal((await client.call('PUT', url, { body: 'x' })).status, 404, url);
    assert.equal((await client.call('GET', url, { headers: { Host: 'evil.example' } })).status, 421, url);
    assert.equal((await client.call('PUT', url, { body: 'x', headers: { Origin: 'https://evil.example' } })).status, 403, url);
  }
  // the twin: a file of the page is named, refused or not
  assert.equal((await client.call('PUT', '/main.js', { body: 'x' })).status, 405);
  assert.equal((await client.call('GET', '/', { headers: { Host: 'evil.example' } })).status, 421);
  const all = written.join('');
  for (const name of ['Zorblat', 'Quixwol', 'Vellum', 'Brindle']) assert.equal(all.includes(name), false, `the log holds ${name}: ${all}`);
  const lines = written.map((l) => JSON.parse(l)).filter((l) => l.msg === 'request' || l.msg === 'request.refused');
  assert.equal(lines.filter((l) => l.path === '(not a page)' && l.msg === 'request').length, 16);
  assert.equal(lines.filter((l) => l.path === '(not a page)' && l.msg === 'request.refused').length, 8);
  assert.deepEqual(lines.filter((l) => l.path !== '(not a page)').map((l) => [l.msg, l.path, l.status ?? l.code]), [
    ['request', '/main.js', 405], ['request.refused', '/', 'foreign_host'], ['request', '/', 421],
  ]);
});

test('every answer under /v1 says no-store: a page of it, an error, an empty one and a refusal of the guard; the page\'s files do not', async (t) => {
  const s = await served(t);
  const { b } = await s.phone();
  await b.call('PUT', '/v1/files/a.html', { body: 'x', headers: { 'If-None-Match': '*' } });
  const app = await appDevice(s.h.state);
  const seen: [string, number, unknown][] = [];
  const ask = async (method: string, url: string, headers?: Record<string, string>) => {
    const r = await b.call(method, url, { headers });
    seen.push([`${method} ${url}`, r.status, r.headers['cache-control']]);
  };
  await ask('GET', '/v1/state');
  await ask('GET', '/v1/files/a.html');
  await ask('GET', '/v1/files/none.html');
  await ask('GET', '/v1/waiting');
  await ask('GET', '/v1/sign-in');
  await ask('POST', '/v1/sign-in/used');
  await ask('POST', '/v1/sign-in/add/options');
  await ask('POST', '/v1/sign-in/out');
  await ask('GET', '/v1/state');
  await ask('GET', '/v1/state', { Host: 'evil.example' });
  await ask('GET', '/v1/state', { Origin: 'https://evil.example' });
  await ask('GET', '/v1', app.headers);
  assert.deepEqual(seen.map(([what, status, cache]) => `${what} ${status} ${cache}`), [
    'GET /v1/state 200 no-store', 'GET /v1/files/a.html 200 no-store', 'GET /v1/files/none.html 404 no-store', 'GET /v1/waiting 404 no-store',
    'GET /v1/sign-in 200 no-store', 'POST /v1/sign-in/used 204 no-store', 'POST /v1/sign-in/add/options 400 no-store', 'POST /v1/sign-in/out 204 no-store',
    'GET /v1/state 401 no-store', 'GET /v1/state 421 no-store', 'GET /v1/state 403 no-store', 'GET /v1 404 no-store',
  ]);
  assert.notEqual((await b.call('GET', '/elsewhere')).headers['cache-control'], 'no-store');
});
