// Devices added and removed from a signed-in browser. Rule Each-Change-Has-Its-Own-Check: an open
// session alone changes nothing; one fresh passkey check of the same device makes one change.
// Rule Code-Dies-With-Its-Maker: a code made in a browser is over once that device is removed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openCodes } from '../../../server/sign-in/codes.ts';
import { openFiles } from '../../../server/sign-in/files.ts';
import { authenticator, type Authenticator, type Twist } from '../../support/passkey.ts';
import { addOptions, addPasskey, browser, check, codeFor, DEVICE, NAME, ORIGIN, SESSION, type Browser } from '../../support/sign-in-browser.ts';
import { appDevice, passkeyDevice } from '../../support/sign-in.ts';
import { tempHoard } from './hoard.ts';
import { clientAt, launch, startServer } from './support.ts';

const DEVICES = path.resolve(import.meta.dirname, '../../../server/devices.ts');

async function served(t: Parameters<typeof tempHoard>[0], { allowHosts = [NAME, 'other.example.ts.net'], ...limits }: { allowHosts?: string[]; checkAfterMinutes?: number; checkEveryHours?: number } = {}) {
  const h = tempHoard(t);
  const clock = { at: Date.parse('2027-01-02T10:00:00Z') };
  const now = () => clock.at;
  const s = await startServer(t, h, { guard: { allowHosts: [NAME, 'other.example.ts.net'] }, signIn: { now, allowHosts, ...limits } });
  const dir = path.join(h.state, 'sign-in');
  /** A phone added through the routes, with its first session; each is a minute after the last. */
  const phone = async (name = 'Test phone', code?: string) => {
    const b = browser(s.client);
    clock.at += 60_000;
    const { reply, key } = await addPasskey(b, code ?? await codeFor(h.state, 'passkey', now), { name });
    assert.equal(reply.status, 200, reply.body.toString());
    const id = readdirSync(path.join(dir, 'devices')).map((f) => f.replace('.json', '')).find((d) => kept(d).name === name)!;
    return { b, key, id, name };
  };
  const kept = (id: string) => JSON.parse(readFileSync(path.join(dir, 'devices', `${id}.json`), 'utf8'));
  /** A code as the server's own module makes one for a browser of this device. */
  const codeBy = async ({ id, name }: { id: string; name: string }) => openCodes(await openFiles(h.state, () => {}), now).make('passkey', { id, name });
  const command = (...args: string[]) => execFileSync(process.execPath, [DEVICES, ...args, '--state', h.state]).toString();
  const reads = (b: Browser) => b.call('GET', '/v1/state').then((r) => r.status);
  return { h, clock, now, dir, ...s, phone, kept, codeBy, command, reads };
}

const outcome = (r: { status: number; json: any }) => [r.status, r.json?.code];

const DEVICES_URL = '/v1/sign-in/devices';
/** Every route of the screen, each with a body it would take. */
const ROUTES: [method: string, url: string, json?: object][] = [
  ['GET', DEVICES_URL],
  ['POST', `${DEVICES_URL}/code/options`, {}],
  ['POST', `${DEVICES_URL}/code`, { ceremony: 'x', response: {} }],
  ['POST', `${DEVICES_URL}/remove/options`, { id: 'x' }],
  ['POST', `${DEVICES_URL}/remove`, { ceremony: 'x', response: {} }],
];
const list = (b: Browser, headers?: Record<string, string>) => b.call('GET', DEVICES_URL, { headers });

type Change = 'code' | 'remove';
/** The options of a fresh check for one change, as the page asks for them. */
async function asked(b: Browser, change: Change, body: object = {}) {
  const r = await b.post(`${DEVICES_URL}/${change}/options`, body);
  assert.equal(r.status, 200, r.body.toString());
  return r.json as { ceremony: string; options: { challenge: string; rpId: string; userVerification: string; allowCredentials: { id: string }[] } };
}
/** The last call of a change: the passkey's answer to `held`. */
const answer = (b: Browser, change: Change, held: Awaited<ReturnType<typeof asked>>, key: Authenticator, twist?: Twist) =>
  b.post(`${DEVICES_URL}/${change}`, { ceremony: held.ceremony, response: key.assert(held.options, b.origin, twist) });
/** Both calls, for a phone. */
const makeCode = async ({ b, key }: { b: Browser; key: Authenticator }) => answer(b, 'code', await asked(b, 'code'), key);
const remove = async ({ b, key }: { b: Browser; key: Authenticator }, id: string) => answer(b, 'remove', await asked(b, 'remove', { id }), key);

test('Code-Dies-With-Its-Maker: once the device that made a code is removed, the code adds nothing', async (t) => {
  const s = await served(t);
  const maker = await s.phone('Maker');
  const other = await s.phone('Other');
  const code = await s.codeBy(maker);
  assert.equal((await addOptions(browser(s.client), code)).status, 200, 'the twin: its maker is added');
  s.command('remove', 'Maker');
  assert.deepEqual(outcome(await addOptions(browser(s.client), code)), [403, 'bad_code']);
  assert.equal((await addOptions(browser(s.client), await s.codeBy(other))).status, 200, 'another device\'s code');
  assert.equal((await addOptions(browser(s.client), await codeFor(s.h.state, 'passkey', s.now))).status, 200, 'a code from the computer');
});

test('Code-Dies-With-Its-Maker: an add already under way comes to nothing', async (t) => {
  const s = await served(t);
  const maker = await s.phone('Maker');
  for (const removed of [false, true]) {
    const code = await s.codeBy(maker);
    const b = browser(s.client);
    const { json } = await addOptions(b, code, 'New phone');
    if (removed) s.command('remove', 'Maker');
    const r = await b.post('/v1/sign-in/add', { ceremony: json.ceremony, response: authenticator().register(json.options, ORIGIN) });
    assert.deepEqual(outcome(r), removed ? [403, 'bad_code'] : [200, undefined]);
  }
  assert.equal(readdirSync(path.join(s.dir, 'devices')).length, 1, 'the twin\'s device alone is left');
});

test('a maker whose file cannot be read, or a code that names its maker badly, adds nothing', async (t) => {
  const s = await served(t);
  const maker = await s.phone('Maker');
  const code = await s.codeBy(maker);
  const adds = async () => (await addOptions(browser(s.client), code)).status;
  const file = path.join(s.dir, 'code.json');
  const right = readFileSync(file, 'utf8');
  for (const by of [null, {}, { id: maker.id }, { id: '', name: 'Maker' }, maker.id]) {
    writeFileSync(file, JSON.stringify({ ...JSON.parse(right), by }));
    assert.equal(await adds(), 403, JSON.stringify(by));
  }
  writeFileSync(file, right);
  const device = path.join(s.dir, 'devices', `${maker.id}.json`);
  const added = readFileSync(device, 'utf8');
  writeFileSync(device, '{');
  assert.equal(await adds(), 403);
  writeFileSync(device, added);
  assert.equal(await adds(), 200, 'the twin');
});

test('a device added by a browser\'s code keeps who made it, and `list` says so', async (t) => {
  const s = await served(t);
  const maker = await s.phone('Maker');
  const added = await s.phone('Added', await s.codeBy(maker));
  assert.deepEqual(s.kept(added.id).addedBy, { id: maker.id, name: 'Maker' });
  assert.equal('addedBy' in s.kept(maker.id), false);
  const lines = s.command('list').split('\n');
  assert.match(lines.find((l) => l.startsWith(added.id))!, / {2}added from Maker$/);
  assert.doesNotMatch(lines.find((l) => l.startsWith(maker.id))!, /added from/);
  s.command('remove', 'Maker');
  assert.equal(await s.reads(added.b), 200, 'what it added stays');
  assert.match(s.command('list'), /added from Maker/);
});

test('the devices screen\'s routes take a live session of a passkey device, and nothing else', async (t) => {
  const s = await served(t, { checkAfterMinutes: 30 });
  const phone = await s.phone('Phone');
  const app = await appDevice(s.h.state);
  const nobody = browser(s.client);
  const asAll = async (b: Browser, headers?: Record<string, string>) => {
    const got = [];
    for (const [method, url, json] of ROUTES) got.push(outcome(await b.call(method, url, { json, headers })));
    return got;
  };
  const all = (status: number, code: string) => ROUTES.map(() => [status, code]);
  assert.deepEqual(await asAll(nobody), all(401, 'not_added'));
  assert.deepEqual(await asAll(nobody, app.headers), all(403, 'no_passkey'));
  assert.deepEqual(await asAll(phone.b, app.headers), all(403, 'no_passkey'), 'a token beside a session is the app\'s request');
  assert.equal((await list(phone.b)).status, 200, 'the twin');
  s.clock.at += 30 * 60_000;
  assert.deepEqual(await asAll(phone.b), all(401, 'sign_in'));
});

test('the list names each device, oldest first, with who added it and which one asks, and no secret', async (t) => {
  const s = await served(t);
  const maker = await s.phone('Maker');
  const added = await s.phone('Added', await s.codeBy(maker));
  const app = await appDevice(s.h.state, 'Desk');
  writeFileSync(path.join(s.dir, 'devices', 'broken.json'), '{');
  const r = await list(added.b);
  const day = (id: string) => s.kept(id).addedAt;
  assert.deepEqual([r.status, r.json], [200, {
    devices: [
      { id: maker.id, name: 'Maker', kind: 'passkey', addedAt: '2027-01-02T10:01:00.000Z', this: false },
      { id: added.id, name: 'Added', kind: 'passkey', addedAt: '2027-01-02T10:02:00.000Z', addedFrom: 'Maker', addedFromId: maker.id, this: true },
      { id: app.id, name: 'Desk', kind: 'app', addedAt: day(app.id), this: false },
    ].sort((a, b) => a.addedAt.localeCompare(b.addedAt)),
    unreadable: 1,
  }]);
  assert.equal(day(maker.id), '2027-01-02T10:01:00.000Z');
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('looking at the list is not use: the session ends when it would have', async (t) => {
  const s = await served(t);
  const { b } = await s.phone();
  s.clock.at += 29 * 60_000;
  assert.equal((await list(b)).status, 200);
  s.clock.at += 60_000;
  assert.deepEqual(outcome(await list(b)), [401, 'sign_in']);
});

const CODE = /^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/;

test('a fresh check of this device\'s own passkey makes a code that adds one phone or browser, never an app', async (t) => {
  const s = await served(t);
  const maker = await s.phone('Maker');
  await s.phone('Other');
  const held = await asked(maker.b, 'code');
  assert.deepEqual([held.options.rpId, held.options.userVerification, held.options.allowCredentials.map((c) => c.id)], [NAME, 'required', [maker.key.id]]);
  const r = await answer(maker.b, 'code', held, maker.key);
  assert.deepEqual([r.status, Object.keys(r.json).sort(), r.json.minutes, r.json.address], [200, ['address', 'code', 'minutes'], 10, ORIGIN]);
  assert.match(r.json.code, CODE);
  assert.equal(r.headers['set-cookie'], undefined, 'no session is opened');
  const app = await browser(s.client).post('/v1/sign-in/app', { code: r.json.code, name: 'Desk' });
  assert.deepEqual(outcome(app), [403, 'bad_code']);
  const added = await s.phone('Added', r.json.code);
  assert.deepEqual(s.kept(added.id).addedBy, { id: maker.id, name: 'Maker' });
  assert.deepEqual(outcome(await addOptions(browser(s.client), r.json.code)), [403, 'bad_code'], 'one device');
  assert.ok(s.lines.some((l) => l.msg === 'signin.code_made' && l.id === maker.id));
});

test('Each-Change-Has-Its-Own-Check: an answer counts once, and only for the purpose and device its ceremony was opened for', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const two = await s.phone('Two');
  const code = path.join(s.dir, 'code.json');
  const none = async (what: string, r: { status: number; json: any; headers: Record<string, unknown> }) => {
    assert.deepEqual([...outcome(r), r.headers['set-cookie']], [403, 'check_failed', undefined], what);
    assert.equal(existsSync(code), false, `${what}: no code`);
  };
  const ordinary = async () => (await one.b.post('/v1/sign-in/check/options')).json;

  await none('an open session alone', await one.b.post(`${DEVICES_URL}/code`, {}));
  await none('an ordinary check\'s ceremony', await answer(one.b, 'code', await ordinary(), one.key));
  const forCode = await asked(one.b, 'code');
  const session = one.b.jar.get(SESSION);
  await none('a code\'s ceremony at the check', await one.b.post('/v1/sign-in/check', { ceremony: forCode.ceremony, response: one.key.assert(forCode.options, ORIGIN) }));
  assert.equal(one.b.jar.get(SESSION), session);
  await none('and it is used up', await answer(one.b, 'code', forCode, one.key));
  const adding = (await addOptions(one.b, await codeFor(s.h.state, 'passkey', s.now))).json;
  rmSync(code);
  await none('an add\'s ceremony', await answer(one.b, 'code', { ceremony: adding.ceremony, options: { ...forCode.options, challenge: adding.options.challenge } }, one.key));

  const ones = await asked(one.b, 'code');
  await none('another device\'s ceremony, with one\'s passkey', await answer(two.b, 'code', ones, one.key));
  const again = await asked(one.b, 'code');
  await none('another device\'s ceremony, with its own', await answer(two.b, 'code', again, two.key));

  const twice = await asked(one.b, 'code');
  const response = one.key.assert(twice.options, ORIGIN);
  const post = () => one.b.post(`${DEVICES_URL}/code`, { ceremony: twice.ceremony, response });
  assert.equal((await post()).status, 200, 'the twin');
  rmSync(code);
  await none('the same answer again', await post());
  // the counter refuses a replay by itself; a fresh signature is refused by the ceremony alone
  await none('a fresh signature for a used ceremony', await answer(one.b, 'code', twice, one.key));
});

/** Each way an answer can be wrong. */
const TWISTS: [what: string, twist: Twist][] = [
  ['the person was not verified', { uv: false }],
  ['another origin', { origin: 'https://other.example.ts.net' }],
  ['another name\'s passkey', { rpId: 'example.ts.net' }],
  ['another challenge', { challenge: 'A'.repeat(43) }],
  ['a registration\'s type', { type: 'webauthn.create' }],
];

test('a code takes a verified answer of the device\'s own passkey, asked at the name it was added at', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const two = await s.phone('Two');
  for (const [what, twist] of TWISTS) {
    assert.deepEqual(outcome(await answer(one.b, 'code', await asked(one.b, 'code'), one.key, twist)), [403, 'check_failed'], what);
  }
  assert.deepEqual(outcome(await answer(one.b, 'code', await asked(one.b, 'code'), two.key)), [403, 'check_failed'], 'another passkey');
  assert.equal(existsSync(path.join(s.dir, 'code.json')), false);
  const elsewhere = { Host: 'other.example.ts.net', Origin: 'https://other.example.ts.net' };
  assert.deepEqual(outcome(await one.b.post(`${DEVICES_URL}/code/options`, {}, elsewhere)), [401, 'not_added']);
  const held = await asked(one.b, 'code');
  const response = one.key.assert(held.options, ORIGIN);
  assert.deepEqual(outcome(await one.b.post(`${DEVICES_URL}/code`, { ceremony: held.ceremony, response }, elsewhere)), [403, 'check_failed']);
  assert.equal((await makeCode(one)).status, 200, 'the twin');
});

test('Session-And-Check-Same-Device: a session ended, or a device removed, after the options makes nothing', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const held = await asked(one.b, 'code');
  await one.b.post('/v1/sign-in/out');
  assert.deepEqual(outcome(await answer(one.b, 'code', held, one.key)), [401, 'sign_in']);
  assert.equal((await check(one.b, one.key)).status, 200);
  const next = await asked(one.b, 'code');
  s.command('remove', 'One');
  assert.deepEqual(outcome(await answer(one.b, 'code', next, one.key)), [401, 'not_added']);
  assert.equal(existsSync(path.join(s.dir, 'code.json')), false);
});

test('a body sent slowly does not outlast the device: who asks is looked at once it has all come', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  for (const removed of [false, true]) {
    const held = await asked(one.b, 'code');
    const body = JSON.stringify({ ceremony: held.ceremony, response: one.key.assert(held.options, ORIGIN) });
    const req = httpRequest({
      host: '127.0.0.1', port: Number(new URL(s.client.url).port), method: 'POST', path: `${DEVICES_URL}/code`,
      headers: { Host: NAME, Origin: ORIGIN, Cookie: [...one.b.jar].map((c) => c.join('=')).join('; '), 'Content-Length': Buffer.byteLength(body) },
    });
    const status = new Promise((resolve, reject) => { req.on('response', (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject); });
    req.write(body.slice(0, 10));
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (removed) s.command('remove', 'One');
    req.end(body.slice(10));
    assert.equal(await status, removed ? 401 : 200);
  }
});

test('the passkey\'s counter is stored after a check for a code, and the session is not made longer', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  s.clock.at += 29 * 60_000;
  const left = (await one.b.status()).leftMs;
  assert.equal((await answer(one.b, 'code', await asked(one.b, 'code'), one.key, { counter: 7 })).status, 200);
  assert.deepEqual([(await one.b.status()).idleMs, (await one.b.status()).leftMs], [60_000, left]);
  assert.deepEqual(outcome(await answer(one.b, 'code', await asked(one.b, 'code'), one.key, { counter: 7 })), [403, 'check_failed']);
  assert.equal((await check(one.b, one.key, { counter: 7 })).status, 403);
  assert.equal((await check(one.b, one.key, { counter: 8 })).status, 200);
});

test('ordinary checks, which ask for no session, push out no check for a change', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const held = await asked(one.b, 'code');
  for (let i = 0; i < 3; i += 1) await one.b.post('/v1/sign-in/check/options');
  assert.equal((await answer(one.b, 'code', held, one.key)).status, 200);
});

test('the address to open is the one asked by; asked over localhost, a name the server was given', async (t) => {
  const addressAt = async (allowHosts: string[], host: string, origin: string) => {
    const s = await served(t, { allowHosts });
    const b = browser(s.client, host, origin);
    const { key } = await addPasskey(b, await codeFor(s.h.state, 'passkey', s.now));
    return (await makeCode({ b, key })).json.address;
  };
  assert.equal(await addressAt([], `${NAME}:8443`, `${ORIGIN}:8443`), `${ORIGIN}:8443`);
  assert.equal(await addressAt([NAME], NAME, ORIGIN), ORIGIN);
  const local = ['localhost:8417', 'http://localhost:8417'] as const;
  assert.equal(await addressAt(['100.64.0.5', 'localhost', NAME, 'other.example.ts.net'], ...local), ORIGIN);
  assert.equal(await addressAt(['100.64.0.5', 'localhost'], ...local), null);
  assert.equal(await addressAt([], ...local), null);
});

test('the server as started gives the names of --allow-host for the address', async (t) => {
  const h = tempHoard(t);
  const port = await launch(t, ['--repo', h.repo, '--state', h.state, '--allow-host', NAME]);
  const phone = await passkeyDevice(h.state);
  // launch adds an app's token to every request of its client; a browser sends none
  const client = clientAt(port);
  const b = browser({ ...client, call: (method, url, o) => client.call(method, url, { ...o, headers: { ...o?.headers, Authorization: '' } }) }, `localhost:${port}`, `http://localhost:${port}`);
  b.jar.set(phone.deviceCookie.name, phone.token);
  assert.equal((await check(b, phone.key)).status, 200);
  assert.equal((await makeCode({ b, key: phone.key })).json.address, ORIGIN);
});

test('a fresh check removes the one device named at its options: it is signed out at once and what it made is dead', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const gone = await s.phone('Gone');
  const stays = await s.phone('Stays');
  const code = (await makeCode(gone)).json.code;
  const held = await asked(one.b, 'remove', { id: gone.id });
  assert.deepEqual([held.options.userVerification, held.options.allowCredentials.map((c) => c.id)], ['required', [one.key.id]]);
  const file = path.join(s.dir, 'devices', `${gone.id}.json`);
  const added = readFileSync(file, 'utf8');
  const r = await one.b.post(`${DEVICES_URL}/remove`, { ceremony: held.ceremony, response: one.key.assert(held.options, ORIGIN), id: stays.id });
  assert.deepEqual([r.status, r.json, r.headers['set-cookie']], [200, { removed: gone.id }, undefined]);
  assert.deepEqual(outcome(await gone.b.call('GET', '/v1/state')), [401, 'not_added']);
  assert.equal(existsSync(path.join(s.dir, 'use', `${gone.id}.json`)), false);
  assert.deepEqual(outcome(await addOptions(browser(s.client), code)), [403, 'bad_code']);
  assert.deepEqual([await s.reads(one.b), await s.reads(stays.b)], [200, 200]);
  assert.deepEqual(s.lines.filter((l) => l.msg === 'signin.removed'), [{ level: 'info', msg: 'signin.removed', id: gone.id, by: one.id }]);
  writeFileSync(file, added); // back, so that only its session can tell
  assert.deepEqual(outcome(await gone.b.call('GET', '/v1/state')), [401, 'sign_in'], 'its session ended too');
});

test('an app\'s device can be removed too', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const app = await appDevice(s.h.state, 'Desk');
  const asApp = () => browser(s.client).call('GET', '/v1/state', { headers: app.headers }).then((r) => r.status);
  assert.equal(await asApp(), 200);
  assert.equal((await remove(one, app.id)).status, 200);
  assert.equal(await asApp(), 401);
});

test('removing the device that asks clears both its cookies, and the last device may go', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const r = await remove(one, one.id);
  assert.deepEqual([r.status, r.json], [200, { removed: one.id }]);
  assert.deepEqual([r.headers['set-cookie']].flat(), [DEVICE, SESSION].map((name) => `${name}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict`));
  assert.deepEqual(readdirSync(path.join(s.dir, 'devices')), []);
  assert.deepEqual(await one.b.status(), { added: false, signedIn: false, kind: null, idleLimitMs: 30 * 60_000 });
});

test('only a device that is there can be asked to go: an unreadable file is for the computer', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const two = await s.phone('Two');
  writeFileSync(path.join(s.dir, 'devices', 'broken.json'), '{');
  for (const body of [null, 'x', {}, { id: 7 }, { id: 'nobody' }, { id: 'broken' }, { id: '../code' }, { id: 'Two' }]) {
    assert.deepEqual(outcome(await one.b.post(`${DEVICES_URL}/remove/options`, body as object)), [404, 'no_device'], JSON.stringify(body));
  }
  assert.equal(readdirSync(path.join(s.dir, 'devices')).length, 3);
  const held = await asked(one.b, 'remove', { id: two.id });
  s.command('remove', 'Two');
  assert.deepEqual(outcome(await answer(one.b, 'remove', held, one.key)), [404, 'no_device']);
  assert.equal(s.lines.some((l) => l.msg === 'signin.removed'), false);
});

test('Each-Change-Has-Its-Own-Check: no other ceremony removes, and a removal\'s does nothing else', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const two = await s.phone('Two');
  const three = await s.phone('Three');
  const count = () => readdirSync(path.join(s.dir, 'devices')).length;
  const none = async (what: string, r: { status: number; json: any; headers: Record<string, unknown> }) => {
    assert.deepEqual([...outcome(r), r.headers['set-cookie']], [403, 'check_failed', undefined], what);
    assert.deepEqual([count(), existsSync(path.join(s.dir, 'code.json'))], [3, false], what);
  };
  const forThree = () => asked(one.b, 'remove', { id: three.id });

  await none('an open session alone', await one.b.post(`${DEVICES_URL}/remove`, { id: three.id }));
  await none('an ordinary check\'s ceremony', await answer(one.b, 'remove', (await one.b.post('/v1/sign-in/check/options')).json, one.key));
  await none('a code\'s ceremony', await answer(one.b, 'remove', await asked(one.b, 'code'), one.key));
  await none('a removal\'s ceremony for a code', await answer(one.b, 'code', await forThree(), one.key));
  const atCheck = await forThree();
  const session = one.b.jar.get(SESSION);
  await none('a removal\'s ceremony at the check', await one.b.post('/v1/sign-in/check', { ceremony: atCheck.ceremony, response: one.key.assert(atCheck.options, ORIGIN) }));
  assert.equal(one.b.jar.get(SESSION), session);
  await none('another device\'s ceremony, with its maker\'s passkey', await answer(two.b, 'remove', await forThree(), one.key));
  await none('another device\'s ceremony, with its own', await answer(two.b, 'remove', await forThree(), two.key));
  await none('no user verification', await answer(one.b, 'remove', await forThree(), one.key, { uv: false }));
  await none('another passkey', await answer(one.b, 'remove', await forThree(), two.key));

  const held = await forThree();
  const response = one.key.assert(held.options, ORIGIN);
  const post = () => one.b.post(`${DEVICES_URL}/remove`, { ceremony: held.ceremony, response });
  assert.equal((await post()).status, 200, 'the twin');
  assert.deepEqual(outcome(await post()), [403, 'check_failed'], 'the same answer again');
  // the counter refuses a replay by itself; a fresh signature is refused by the ceremony alone
  assert.deepEqual(outcome(await answer(one.b, 'remove', held, one.key)), [403, 'check_failed']);
  assert.equal(count(), 2);
});

test('Session-And-Check-Same-Device: a session ended, or a device removed, after the options removes nothing', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const two = await s.phone('Two');
  const held = await asked(one.b, 'remove', { id: two.id });
  await one.b.post('/v1/sign-in/out');
  assert.deepEqual(outcome(await answer(one.b, 'remove', held, one.key)), [401, 'sign_in']);
  assert.equal((await check(one.b, one.key)).status, 200);
  const next = await asked(one.b, 'remove', { id: two.id });
  s.command('remove', 'One');
  assert.deepEqual(outcome(await answer(one.b, 'remove', next, one.key)), [401, 'not_added']);
  assert.equal(await s.reads(two.b), 200);
});

test('the passkey\'s counter is stored after a check for a removal', async (t) => {
  const s = await served(t);
  const one = await s.phone('One');
  const two = await s.phone('Two');
  assert.equal((await answer(one.b, 'remove', await asked(one.b, 'remove', { id: two.id }), one.key, { counter: 7 })).status, 200);
  assert.equal((await check(one.b, one.key, { counter: 7 })).status, 403);
  assert.equal((await check(one.b, one.key, { counter: 8 })).status, 200);
});

test('no secret is in an answer or a log line, and a refused request is logged by its route', async (t) => {
  const s = await served(t);
  const one = await s.phone('Zorblat');
  const app = await appDevice(s.h.state, 'Quixwol');
  const code: string = (await makeCode(one)).json.code;
  const two = await s.phone('Vellum', code);
  const kept = [one.id, two.id, app.id].map(s.kept).flatMap((d) => [d.tokenHash, d.credentialId, d.publicKey].filter(Boolean));
  const secrets = [...one.b.jar.values(), ...two.b.jar.values(), ...kept, app.headers.Authorization.split(' ')[1]!, code, code.replace('-', '')];
  const answers = [await list(one.b), await remove(one, app.id), await remove(one, two.id)].map((r) => r.body.toString()).join('');
  const nobody = browser(s.client);
  for (const [method, url, json] of ROUTES) await nobody.call(method, url, { json });
  await nobody.call('GET', `${DEVICES_URL}/Marrow`);
  await nobody.call('POST', `${DEVICES_URL}/code/Marrow`);

  const log = JSON.stringify(s.lines);
  assert.ok(secrets.length > 10);
  for (const secret of secrets) assert.equal((log + answers).includes(secret), false, secret);
  for (const name of ['Zorblat', 'Quixwol', 'Vellum', 'Marrow']) assert.equal(log.includes(name), false, name);
  const refused = s.lines.filter((l) => l.msg === 'request' && l.status === 401).map((l) => l.path);
  assert.deepEqual(refused, [...ROUTES.map(([, url]) => url), DEVICES_URL, `${DEVICES_URL}/code`]);
});
