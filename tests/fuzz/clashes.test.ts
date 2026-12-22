// Why a word ends up only on a device: each kept copy is classed by the server's writes since
// the version the device sent on, and each word by the first copy that holds it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Remote } from '../../src/store/sync/remote.ts';
import { classOfClash, lastKept, newBases, noSplit, splitKept, watched, writeRecord, type KeptCopy } from './lib/clashes.ts';
import { changeOn, newRun, runTick, viaStore, type Run } from './lib/run.ts';
import { settle } from './lib/settle.ts';
import { stepMark } from './lib/steps-ops.ts';
import { stepSameBase } from './lib/steps-walls.ts';
import type { Device } from './lib/world.ts';

const limit = { timeout: 90_000 };

async function withRun(seed: number, body: (run: Run) => Promise<void>) {
  const run = await newRun(seed);
  try { await body(run); } finally { await run.world.close(); }
}

test('the writers of a file since a version are those of the writes after it', () => {
  const record = writeRecord();
  const put = (path: string, version: string, device: string, msg = 'put') => { record.logged(msg, { path, version }); record.by(device); };
  put('a.md', 'v1', 'A');
  put('a.md', 'v2', 'B', 'put.merged');
  put('b.md', 'v9', 'B');
  put('a.md', 'v3', 'A');
  record.logged('rescan.changed', { path: 'a.md', version: 'v4' });
  record.by('B'); // nothing was written for B to claim
  assert.deepEqual([...record.since('a.md', 'v1')].sort(), ['A', 'B', 'origin']);
  assert.deepEqual([...record.since('a.md', 'v2')].sort(), ['A', 'origin']);
  assert.deepEqual([...record.since('a.md', 'v3')], ['origin']);
  assert.deepEqual([...record.since('a.md', 'v4')], []);
  assert.deepEqual([...record.since('a.md', null)].sort(), ['A', 'B', 'origin'], 'a new file: every write');
  put('b.md', 'v10', 'A', 'put');
  record.logged('remove', { path: 'b.md', version: 'v10' });
  record.by('B');
  record.logged('reconcile.changed', { path: 'b.md', version: 'v11' });
  assert.deepEqual([...record.since('b.md', 'v10')].sort(), ['B', 'unknown'], 'a removal leaves no version to start from');
});

test('a write a dead server never recorded is put down to the device that sent it, merged or not', () => {
  const record = writeRecord();
  // git's own ids of the two texts
  const [one, two] = ['5626abf0f72e58d7a153368ba57db4c673c0e171', 'f719efd430d52bcfc8566a43b2eb655688d38871'];
  record.sent('A', 'a.md', Buffer.from('one\n'));
  record.sent('B', 'a.md', Buffer.from('two\n'));
  record.logged('reconcile.changed', { path: 'a.md', version: one });
  assert.deepEqual([...record.since('a.md', null)], ['A']);
  record.logged('merge', { path: 'a.md', offline: two, merged: 'v9' });
  record.logged('reconcile.changed', { path: 'a.md', version: 'v9' });
  assert.deepEqual([...record.since('a.md', one)], ['B']);
  record.sent('A', 'a.md', null);
  record.logged('reconcile.vanished', { path: 'a.md' });
  assert.deepEqual([...record.since('a.md', 'v9')], ['A']);
  record.logged('reconcile.changed', { path: 'a.md', version: 'v10' });
  assert.deepEqual([...record.since('a.md', null)].at(-1), 'unknown', 'nobody sent that');
});

test('a kept copy is classed by what refused it and who wrote the winner', () => {
  const by = (...writers: string[]) => new Set(writers);
  assert.equal(classOfClash('refused', true, by('B'), 'A'), 'opRefused');
  assert.equal(classOfClash('refused', false, by('B'), 'A'), 'refusedFile');
  assert.equal(classOfClash('stale', false, by('A', 'B'), 'A'), 'clashWithOther');
  assert.equal(classOfClash('deleted-here', false, by('origin'), 'A'), 'clashWithOther');
  assert.equal(classOfClash('stale', false, by('A'), 'A'), 'clashWithSelf');
  assert.equal(classOfClash('stale', false, by('A'), 'B'), 'clashWithOther');
  assert.equal(classOfClash('stale', false, by(), 'A'), null);
  assert.equal(classOfClash('stale', false, by('A', 'unknown'), 'A'), null, 'an unattributed write may have been anyone');
  assert.equal(classOfClash('stale', false, by(), 'A', true), 'refusedOnTheWay');
  assert.equal(classOfClash('stale', false, by('B'), 'A', true), 'clashWithOther', 'somebody did write it meanwhile');
});

test('the base of a send is the one it named, or the one it left once taken whole', async () => {
  const replies = [{ ok: false, status: 409, code: 'stale' }, { ok: true, version: 'v5' }, { ok: true, version: 'v7', merged: true }];
  const pulls = ['v5', 'v8', 'v8', null];
  const bases = newBases();
  const remote = watched({
    put: async () => replies.shift(),
    remove: async () => ({ ok: true }),
    get: async () => { const version = pulls.shift(); return version ? { bytes: new Uint8Array(), version } : null; },
  } as unknown as Remote, bases);
  const bytes = new Uint8Array();
  await remote.put('a.md', bytes, 'v1');
  assert.equal(bases.sent.get('a.md'), 'v1');
  await remote.put('a.md', bytes, 'v2');
  assert.equal(bases.sent.get('a.md'), 'v5');
  await remote.put('a.md', bytes, 'v6');
  assert.equal(bases.sent.get('a.md'), 'v6');
  await remote.remove('b.md', 'v3');
  assert.deepEqual([...bases.sent], [['a.md', 'v6'], ['b.md', 'v3']]);
  // a pull of what is known changes nothing; a newer one keeps what was known before it
  await remote.get('a.md');
  assert.deepEqual([bases.known.get('a.md'), bases.before.get('a.md')], ['v5', undefined]);
  await remote.get('a.md');
  await remote.get('a.md');
  await remote.get('a.md');
  assert.deepEqual([bases.known.get('a.md'), bases.before.get('a.md')], ['v8', 'v5']);
});

test('a clash over a send is judged from what that send named, a copy kept without one from the last pull', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-fuzz-kept-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const record = writeRecord();
  for (const [version, device] of [['v0', 'A'], ['v1', 'B'], ['v2', 'A']]) { record.logged('put', { path: 'a.md', version }); record.by(device); }
  const bases = newBases();
  bases.sent.set('a.md', 'v1');
  bases.before.set('a.md', 'v0');
  fs.mkdirSync(path.join(root, '.neo-sync'));
  fs.writeFileSync(path.join(root, 'copy.md'), 'wA1b');
  const line = (o: object) => fs.appendFileSync(path.join(root, '.neo-sync', 'clashes.jsonl'), `${JSON.stringify({ at: 't', path: 'a.md', kind: 'stale', ...o })}\n`);
  const cls = () => lastKept(root, 'A', bases, record, new Set())?.cls;
  line({ kept: 'copy.md', version: 'v2' });
  assert.deepEqual(lastKept(root, 'A', bases, record, new Set()), { at: 't', text: 'wA1b', cls: 'clashWithSelf' });
  line({ kept: 'copy.md' });
  assert.equal(cls(), 'clashWithOther');
  line({ version: 'v2' });
  assert.equal(cls(), undefined, 'a line that keeps nothing');
});

test('a word counts once, for the earliest copy that holds it', () => {
  const copies: KeptCopy[] = [
    { at: '2027-01-02T00:00:02.000Z', text: 'wA1b wA2c wA3d', cls: 'clashWithSelf' },
    { at: '2027-01-02T00:00:01.000Z', text: 'wA2c wA3d', cls: 'clashWithOther' },
    { at: '2027-01-02T00:00:03.000Z', text: 'wB4f', cls: 'refusedFile' },
    { at: '2027-01-02T00:00:00.000Z', text: 'wB5g', cls: null },
  ];
  assert.deepEqual(splitKept(['wA1b', 'wA2c', 'wA3d', 'wB4f', 'wB5g', 'wB6h'], copies),
    { ...noSplit(), clashWithSelf: 1, clashWithOther: 2, refusedFile: 1, unexplained: 2 });
});

test('a page neither side can merge, changed on both devices, counts as a clash with the other', limit, async () => {
  await withRun(3, async (run) => {
    const { A, B } = run.world.devices;
    const rewrite = (d: Device) => changeOn(run, d, 'notes.md', (_before, mint) => ({ name: 'rewrite', after: `${mint()}\n` }));
    await rewrite(A);
    await settle(run);
    A.link.online = false;
    await rewrite(A);
    await rewrite(B);
    await runTick(run, B, true);
    await settle(run);
    const owed = run.found.counts!.keptOnDeviceOnly;
    assert.ok(owed > 0, run.steps.join('\n'));
    assert.deepEqual(run.found.kept, { ...noSplit(), clashWithOther: owed });
    assert.deepEqual(run.found.violations, []);
  });
});

test('a page refused between device and server on the version it was sent on is kept as such', limit, async () => {
  await withRun(3, async (run) => {
    await stepSameBase(run, { d: run.world.devices.A, path: 'notes.md', other: 'wiki/Harbour.html' });
    const owed = run.found.counts!.keptOnDeviceOnly;
    assert.ok(owed > 0, run.steps.join('\n'));
    assert.deepEqual(run.found.kept, { ...noSplit(), refusedOnTheWay: owed });
  });
});

test('a file the server will not take, its name differing only by case, counts as a refused file', limit, async () => {
  await withRun(3, async (run) => {
    const { A, B } = run.world.devices;
    A.link.online = false;
    await viaStore(run, A, 'wiki/Harbour.html');
    await viaStore(run, B, 'wiki/harbour.html');
    await runTick(run, B, true);
    A.link.online = true;
    await runTick(run, A, true);
    const copies = run.world.keptCopies();
    assert.deepEqual(copies.map((c) => c.cls), ['refusedFile']);
  });
});

test('the files of a refused op are kept as such, not as a refused file', limit, async () => {
  await withRun(3, async (run) => {
    const { A } = run.world.devices;
    await settle(run);
    A.link.online = false;
    await stepMark(run, { d: A, chapter: ['book-a', 'c1'], fault: null });
    // the server's own final refusal: it cannot read the sidecar the op is to write
    const sidecar = path.join(run.world.repo, 'library', '.neo', 'book-a', 'chapters', 'c1.json');
    fs.mkdirSync(path.dirname(sidecar), { recursive: true });
    fs.writeFileSync(sidecar, 'not json');
    A.link.online = true;
    await runTick(run, A, true);
    assert.deepEqual(run.world.keptCopies().map((c) => c.cls), ['opRefused']);
  });
});
