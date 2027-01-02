// Devices added and removed from a signed-in browser. Rule Each-Change-Has-Its-Own-Check: an open
// session alone changes nothing; one fresh passkey check of the same device makes one change.
// Rule Code-Dies-With-Its-Maker: a code made in a browser is over once that device is removed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openCodes } from '../../../server/sign-in/codes.ts';
import { openFiles } from '../../../server/sign-in/files.ts';
import { authenticator } from '../../support/passkey.ts';
import { addOptions, addPasskey, browser, codeFor, NAME, ORIGIN, type Browser } from '../../support/sign-in-browser.ts';
import { tempHoard } from './hoard.ts';
import { startServer } from './support.ts';

const DEVICES = path.resolve(import.meta.dirname, '../../../server/devices.ts');

async function served(t: Parameters<typeof tempHoard>[0], { allowHosts = [NAME, 'other.example.ts.net'], ...limits }: { allowHosts?: string[]; checkAfterMinutes?: number; checkEveryHours?: number } = {}) {
  const h = tempHoard(t);
  const clock = { at: Date.parse('2027-01-02T10:00:00Z') };
  const now = () => clock.at;
  const s = await startServer(t, h, { guard: { allowHosts: [NAME, 'other.example.ts.net'] }, signIn: { now, ...limits } });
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
