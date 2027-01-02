// Rule One-Code-Adds-One-Device: a code adds at most one device of the kind it was made for, only
// while it lasts. Wrong tries do not end it: whoever reaches the server could end it for the person
// at the computer. Only its hash is kept.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openCodes } from '../../../server/sign-in/codes.ts';
import { newDevice, openFiles, type Kind } from '../../../server/sign-in/files.ts';
import { tempDir } from './history/git-support.ts';

const DEVICES = fileURLToPath(new URL('../../../server/devices.ts', import.meta.url));
const SHAPE = /^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/;

/** A state folder and its codes, on a clock the test moves. */
async function codes(t: { after(fn: () => void): void }) {
  const state = tempDir(t, 'neo-sign-in-');
  const clock = { at: Date.parse('2027-01-02T10:00:00Z') };
  const files = await openFiles(state, () => {});
  return { state, clock, files, codes: openCodes(files, () => clock.at) };
}

/** A code that is not `code`: its last letter is another. */
const wrong = (code: string) => code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A');

/** What a code is good for now: as the route does it, looked at and then spent. */
async function adds(c: Awaited<ReturnType<typeof codes>>['codes'], given: string, kind: Kind) {
  const hash = await c.match(given, kind);
  return hash !== null && await c.spend(hash);
}

const stored = (state: string) => readFileSync(path.join(state, 'sign-in', 'code.json'), 'utf8');

test('a code is ten letters and digits with none that looks like another, shown in two halves', async (t) => {
  const { codes: c } = await codes(t);
  const made = [];
  for (let i = 0; i < 60; i += 1) made.push(await c.make('passkey'));
  for (const code of made) assert.match(code, SHAPE);
  assert.equal(new Set(made).size, made.length);
  assert.ok(new Set(made.join('').replaceAll('-', '')).size > 20, 'drawn from the whole alphabet');
});

test('a right code adds once, typed in any case with or without its dash, and only its hash is kept', async (t) => {
  const { state, codes: c } = await codes(t);
  const code = await c.make('passkey');
  assert.equal(stored(state).includes(code), false);
  assert.equal(stored(state).includes(code.replace('-', '')), false);
  assert.deepEqual(Object.keys(JSON.parse(stored(state))).sort(), ['expiresAt', 'hash', 'kind']);
  assert.equal(await adds(c, ` ${code.toLowerCase().replace('-', ' ')} `, 'passkey'), true);
  assert.equal(await adds(c, code, 'passkey'), false, 'spent');
});

test('two tries at the same moment with the right code: one of them adds', async (t) => {
  const { codes: c } = await codes(t);
  const code = await c.make('app');
  const got = await Promise.all([adds(c, code, 'app'), adds(c, code, 'app')]);
  assert.deepEqual(got.sort(), [false, true]);
  const next = await c.make('app');
  const hash = (await c.match(next, 'app'))!;
  assert.deepEqual((await Promise.all([c.spend(hash), c.spend(hash)])).sort(), [false, true]);
});

test('on a disk that tells two deletes at once that both took the file away, one try adds all the same', async (t) => {
  const { files, clock } = await codes(t);
  // as Windows was seen to answer: each caller hears that the file was there
  const c = openCodes({ ...files, dropCode: async () => { await files.dropCode(); return true; } }, () => clock.at);
  const hash = (await c.match(await c.make('passkey'), 'passkey'))!;
  assert.deepEqual((await Promise.all([c.spend(hash), c.spend(hash), c.spend(hash)])).sort(), [false, false, true]);
  const next = (await c.match(await c.make('passkey'), 'passkey'))!;
  assert.equal(await c.spend(next), true, 'the next code is its own');
});

test('a code whose file could not be taken away is not used up', async (t) => {
  const { files, clock } = await codes(t);
  let held = true;
  const c = openCodes({ ...files, dropCode: () => (held ? Promise.reject(new Error('held open')) : files.dropCode()) }, () => clock.at);
  const hash = (await c.match(await c.make('passkey'), 'passkey'))!;
  await assert.rejects(c.spend(hash), /held open/);
  held = false;
  assert.equal(await c.spend(hash), true);
});

test('a wrong or late try writes nothing, and no number of wrong tries ends a code', async (t) => {
  const { state, clock, codes: c } = await codes(t);
  const code = await c.make('passkey');
  const file = path.join(state, 'sign-in', 'code.json');
  const kept = () => [stored(state), statSync(file).ino];
  const before = kept();
  for (let i = 0; i < 30; i += 1) assert.equal(await c.match(wrong(code), 'passkey'), null);
  await Promise.all(Array.from({ length: 30 }, () => c.match(wrong(code), 'passkey')));
  assert.deepEqual(kept(), before);
  assert.equal(await adds(c, code, 'passkey'), true);

  const late = await c.make('passkey');
  const asKept = kept();
  clock.at += 11 * 60_000;
  assert.equal(await c.match(late, 'passkey'), null);
  assert.deepEqual(kept(), asKept, 'a code that is over is left for the computer to write over');
});

test('a code of one kind adds no device of the other', async (t) => {
  const { codes: c } = await codes(t);
  for (const [made, asked] of [['passkey', 'app'], ['app', 'passkey']] as const) {
    const code = await c.make(made);
    assert.equal(await adds(c, code, asked), false, `${made} as ${asked}`);
    assert.equal(await adds(c, code, made), true, 'the twin');
  }
});

test('a code lasts ten minutes, and a new one ends the one before', async (t) => {
  const { clock, codes: c } = await codes(t);
  const minutes = (n: number) => { clock.at += n * 60_000; };
  const first = await c.make('passkey');
  minutes(9.9);
  assert.notEqual(await c.match(first, 'passkey'), null);
  minutes(0.1);
  assert.equal(await adds(c, first, 'passkey'), false, 'expired');
  const held = await c.make('passkey');
  const hash = (await c.match(held, 'passkey'))!;
  minutes(11);
  assert.equal(await c.spend(hash), false, 'expired between the look and the spend');
  const old = await c.make('passkey');
  const oldHash = (await c.match(old, 'passkey'))!;
  const next = await c.make('passkey');
  assert.equal(await c.spend(oldHash), false, 'replaced between the look and the spend');
  assert.equal(await adds(c, old, 'passkey'), false);
  assert.equal(await adds(c, next, 'passkey'), true);
});

test('a code file that cannot be read adds nothing', async (t) => {
  const { state, codes: c } = await codes(t);
  const code = await c.make('passkey');
  const file = path.join(state, 'sign-in', 'code.json');
  const right = readFileSync(file, 'utf8');
  for (const text of ['{', 'null', '{"hash":1}', JSON.stringify({ ...JSON.parse(right), expiresAt: 'never' }), JSON.stringify({ ...JSON.parse(right), kind: 'admin' })]) {
    writeFileSync(file, text);
    assert.equal(await adds(c, code, 'passkey'), false, text);
  }
  writeFileSync(file, right);
  assert.equal(await adds(c, code, 'passkey'), true, 'the twin');
});

test('what is kept is the owner\'s alone where the system has modes', { skip: process.platform === 'win32' }, async (t) => {
  const { state, files, codes: c } = await codes(t);
  await c.make('passkey');
  const { device } = newDevice('app', 'Desk', new Date());
  await files.addDevice(device);
  await files.writeUsed(device.id, { counter: 3, checkedAt: new Date().toISOString() });
  const dir = path.join(state, 'sign-in');
  const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);
  assert.deepEqual([dir, path.join(dir, 'devices'), path.join(dir, 'use')].map(mode), ['700', '700', '700']);
  const kept = [path.join(dir, 'code.json'), path.join(dir, 'devices', `${device.id}.json`), path.join(dir, 'use', `${device.id}.json`)];
  assert.deepEqual(kept.map(mode), ['600', '600', '600']);
});

test('a device is kept by the hash of its token, never the token', async (t) => {
  const { state, files } = await codes(t);
  const { device, token } = newDevice('app', 'Desk', new Date('2027-01-02T10:00:00Z'));
  await files.addDevice(device);
  const text = readFileSync(path.join(state, 'sign-in', 'devices', `${device.id}.json`), 'utf8');
  assert.equal(text.includes(token), false);
  assert.match(device.tokenHash, /^[0-9a-f]{64}$/);
  assert.ok(Buffer.from(token, 'base64url').length >= 32);
  assert.deepEqual((await files.devices()).devices, [device]);
});

interface Ran { code: number; out: string }

/** `npm run devices -- …`, as the computer's own terminal runs it. */
function devices(args: string[], env: Record<string, string> = {}): Promise<Ran> {
  return new Promise((resolve) => {
    execFile(process.execPath, [DEVICES, ...args], { env: { ...process.env, NEO_SERVER_STATE: '', ...env } }, (error, stdout, stderr) => {
      resolve({ code: error ? Number(error.code) : 0, out: stdout + stderr });
    });
  });
}

const codeIn = (out: string) => /[A-Z2-9]{5}-[A-Z2-9]{5}/.exec(out)![0];

test('Devices-Are-Managed-On-The-Computer: add prints a code for one kind, list names every device, remove takes one by name or id', async (t) => {
  const { state, files, codes: c } = await codes(t);
  const passkey = await devices(['add', '--state', state]);
  assert.equal(passkey.code, 0, passkey.out);
  assert.equal(await adds(c, codeIn(passkey.out), 'app'), false);
  assert.equal(await adds(c, codeIn(passkey.out), 'passkey'), true);
  const app = await devices(['add', '--app'], { NEO_SERVER_STATE: state });
  assert.equal(await adds(c, codeIn(app.out), 'app'), true);

  const made = [newDevice('app', 'Desk', new Date('2027-01-01T08:00:00Z')), newDevice('passkey', 'Phone', new Date('2027-01-02T09:00:00Z')), newDevice('app', 'Desk', new Date('2027-01-02T09:30:00Z'))].map((m) => m.device);
  for (const d of made) await files.addDevice(d.kind === 'passkey' ? { ...d, rpId: 'host.example.ts.net', credentialId: 'aaaa', publicKey: 'bbbb' } : d);
  await files.writeUsed(made[1]!.id, { counter: 0, checkedAt: '2027-01-02T09:45:00.000Z' });
  const listed = await devices(['list', '--state', state]);
  const line = (id: string) => listed.out.split('\n').find((l) => l.includes(id)) ?? '';
  assert.match(line(made[1]!.id), /Phone.*passkey.*2027-01-02 09:00.*2027-01-02 09:45/);
  assert.match(line(made[0]!.id), /Desk.*app.*2027-01-01 08:00.*never/);

  const twice = await devices(['remove', 'Desk', '--state', state]);
  assert.equal(twice.code, 1);
  assert.ok(twice.out.includes(made[0]!.id) && twice.out.includes(made[2]!.id), twice.out);
  assert.equal((await files.devices()).devices.length, 3, 'neither went');
  assert.equal((await devices(['remove', made[0]!.id, '--state', state])).code, 0);
  assert.equal((await devices(['remove', 'Phone', '--state', state])).code, 0);
  assert.deepEqual((await files.devices()).devices.map((d) => d.id), [made[2]!.id]);
  assert.deepEqual(readdirSync(path.join(state, 'sign-in', 'use')), []);
  assert.equal((await devices(['remove', 'Nobody', '--state', state])).code, 1);
});

test('the command says what it needs, and a file it cannot read is listed and can be removed', async (t) => {
  const { state } = await codes(t);
  for (const [args, said] of [[['add'], /--state/], [['list', '--state', path.join(state, 'nowhere')], /state folder/], [['frob', '--state', state], /add.*list.*remove/s], [['remove', '--state', state], /name or id/]] as const) {
    const ran = await devices([...args]);
    assert.equal(ran.code, 1, args.join(' '));
    assert.match(ran.out, said);
  }
  const dir = path.join(state, 'sign-in', 'devices');
  writeFileSync(path.join(dir, 'broken.json'), '{');
  mkdirSync(path.join(dir, 'folder.json'));
  const listed = await devices(['list', '--state', state]);
  assert.match(listed.out, /broken.*cannot be read/);
  assert.equal((await devices(['remove', 'broken', '--state', state])).code, 0);
  assert.equal(readdirSync(dir).includes('broken.json'), false);
});
