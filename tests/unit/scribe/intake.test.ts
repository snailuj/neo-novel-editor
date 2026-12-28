import assert from 'node:assert/strict';
import { mkdir, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { createIntake, type Intake } from '../../../src/scribe/intake.ts';
import { hashFile, openStore, type Store } from '../../../src/scribe/store.ts';
import { folder, logged, sha } from './support.ts';

const SUFFIXES = ['m4a', 'mp3', 'wav', 'ogg', 'opus', 'aac', 'flac', 'amr', '3gp', 'mp4', 'mov', 'webm'];

let dirs: Awaited<ReturnType<typeof folder>>;
let log: ReturnType<typeof logged>;
let store: Store;
let intake: Intake;
let hashed: string[];
let failing: Set<string>;
let code: string;
let stop: AbortController;
beforeEach(async () => {
  dirs = await folder();
  log = logged();
  store = await openStore(dirs.store, log.log, () => 0);
  hashed = [];
  stop = new AbortController();
  failing = new Set();
  code = 'EIO';
  intake = createIntake(dirs.drop, SUFFIXES, store, log.log, stop.signal, async (file) => {
    hashed.push(path.basename(file));
    if (failing.has(path.basename(file))) throw Object.assign(new Error('not downloaded yet'), { code, syscall: 'open' });
    return hashFile(file);
  });
});
afterEach(() => dirs.remove());

const put = (name: string, content = name) => writeFile(path.join(dirs.drop, name), content);
const touch = (name: string, seconds: number) => utimes(path.join(dirs.drop, name), seconds, seconds);
const names = (look: { present: { name: string }[] }) => look.present.map((f) => f.name);
const look = async (at: number) => { const got = await intake.look(at); return [names(got), got.ripening.size]; };
const settled = async () => { await intake.look(0); return intake.look(30_000); };

test('a file is taken at a second look 30 s or more after the first, and not before', async () => {
  await put('memo.wav');
  assert.deepEqual(await look(1000), [[], 1]);
  assert.deepEqual(await look(30_999), [[], 1]);
  assert.deepEqual((await store.list()).items, []);
  assert.deepEqual(await look(31_000), [['memo.wav'], 0]);
  assert.deepEqual((await store.list()).items.map((item) => item.sha256), [sha('memo.wav')]);
});

test('a change of size or of modified time starts the 30 s again', async () => {
  await put('memo.wav', 'short');
  await touch('memo.wav', 100);
  assert.deepEqual(await look(0), [[], 1]);
  await put('memo.wav', 'longer now');
  await touch('memo.wav', 100);
  assert.deepEqual(await look(30_000), [[], 1]);
  await touch('memo.wav', 200);
  assert.deepEqual(await look(60_000), [[], 1]);
  assert.deepEqual(await look(89_999), [[], 1]);
  assert.deepEqual(await look(90_000), [['memo.wav'], 0]);
});

test('an unchanged file is hashed once, and a changed one again', async () => {
  await put('memo.wav');
  await touch('memo.wav', 100);
  await settled();
  await intake.look(60_000);
  await intake.look(90_000);
  assert.deepEqual(hashed, ['memo.wav']);
  await touch('memo.wav', 200);
  await intake.look(120_000);
  await intake.look(150_000);
  assert.deepEqual(hashed, ['memo.wav', 'memo.wav']);
});

test('a file that cannot be read is logged and tried again at the next look', async () => {
  await put('memo.wav');
  await put('other.wav');
  failing.add('memo.wav');
  assert.deepEqual(names(await settled()), ['other.wav']);
  assert.deepEqual(await look(60_000), [['other.wav'], 1]);
  assert.equal(log.events().filter((e) => e === 'file.not-taken').length, 2);
  failing.clear();
  assert.deepEqual(await look(90_000), [['memo.wav', 'other.wav'], 0]);
  assert.deepEqual((await store.list()).items.map((item) => item.tries), [0, 0]);
});

test('a file that is there but cannot be found when it is opened is not taken, rather than gone', async () => {
  await put('memo.wav');
  failing.add('memo.wav');
  code = 'ENOENT';
  assert.deepEqual([(await settled()).ripening.size, log.events()], [1, ['file.not-taken']]);
  failing.clear();
  // it had settled already, so it need not wait again
  assert.deepEqual(await look(30_001), [['memo.wav'], 0]);
});

test('one read that passes five minutes is warned of once, and a quicker one is not', async () => {
  await put('memo.wav');
  const waiting: (() => void)[] = [];
  const slow = createIntake(dirs.drop, SUFFIXES, store, log.log, stop.signal, async (file) => {
    await new Promise<void>((resolve) => { waiting.push(resolve); });
    return hashFile(file);
  });
  await slow.look(0);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const taking = slow.look(30_000);
    while (waiting.length === 0) await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(299_999);
    assert.deepEqual(log.events(), []);
    mock.timers.tick(1);
    assert.deepEqual(log.events(), ['file.slow-read']);
    mock.timers.tick(900_000);
    waiting[0]();
    assert.deepEqual(names(await taking), ['memo.wav']);
  } finally {
    mock.timers.reset();
  }
  assert.equal(log.events().filter((e) => e === 'file.slow-read').length, 1);
});

test('a look ends when it is told to stop, and that is not logged as trouble with the file', async () => {
  await put('a.wav');
  await put('b.wav');
  const taken: string[] = [];
  const stuck = createIntake(dirs.drop, SUFFIXES, store, log.log, stop.signal, async (file, signal) => {
    taken.push(path.basename(file));
    stop.abort();
    signal!.throwIfAborted();
    return '';
  });
  await stuck.look(0);
  await stuck.look(30_000);
  assert.deepEqual([taken, log.lines], [['a.wav'], []]);
});

test('a file is named in the log by a hash of its name, and by its own id once it has one', async () => {
  await put('memo.wav');
  failing.add('memo.wav');
  await settled();
  const keep = mock.method(store, 'keep', async () => { throw Object.assign(new Error(dirs.drop), { code: 'EIO', syscall: 'read' }); });
  failing.clear();
  await intake.look(60_000);
  keep.mock.restore();
  assert.deepEqual(log.lines.map((line) => JSON.parse(line)).map(({ msg, file, id, error }) => ({ msg, file, id, error })), [
    { msg: 'file.not-taken', file: sha('memo.wav').slice(0, 8), id: undefined, error: 'EIO (open)' },
    { msg: 'file.not-taken', file: undefined, id: sha('memo.wav').slice(0, 12), error: 'EIO (read)' },
  ]);
});

test('each of the suffixes is taken, in any case', async () => {
  const all = SUFFIXES.map((suffix, i) => `r${i}.${i % 2 ? suffix.toUpperCase() : suffix}`);
  for (const name of all) await put(name);
  assert.deepEqual(names(await settled()).sort(), [...all].sort());
});

test('temporary files, links, folders and our own notes are passed over without a word', async (t) => {
  for (const name of [
    '~$memo.wav', '.tmp.memo.wav', '.TMPfile.mp3', 'desktop.ini', 'Desktop.INI', 'a.tmp', 'memo.wav.part', 'memo.wav.crdownload',
    'memo.wav.txt', 'memo.wav (2).txt', 'Memo.M4A.txt', 'memo.wav.failed.txt', 'memo.wav.failed (3).txt',
    'shortened~0123456789ab.txt', 'shortened~0123456789ab.failed (2).txt',
  ]) await put(name);
  await mkdir(path.join(dirs.drop, 'folder.wav'));
  await writeFile(path.join(dirs.root, 'outside.wav'), 'outside');
  try {
    await symlink(path.join(dirs.root, 'outside.wav'), path.join(dirs.drop, 'linked.wav'));
  } catch (e) {
    t.diagnostic(`links cannot be made here: ${(e as NodeJS.ErrnoException).code}`);
  }
  assert.deepEqual(await look(0), [[], 0]);
  assert.deepEqual(await look(30_000), [[], 0]);
  assert.deepEqual(log.lines, []);
  assert.deepEqual(hashed, []);
});

test('each unknown type of file is warned of once', async () => {
  for (const name of ['one.pdf', 'two.PDF', 'notes.txt', 'memo.failed.txt', 'bare']) await put(name);
  await settled();
  await intake.look(60_000);
  const warned = log.lines.map((line) => JSON.parse(line)).filter((l) => l.msg === 'file.unknown-type');
  assert.deepEqual(warned.map((l) => [l.level, l.suffix]).sort(), [['warn', ''], ['warn', 'pdf'], ['warn', 'txt']]);
});

test('a file that goes away is forgotten, and waits again if it comes back', async () => {
  await put('memo.wav');
  await touch('memo.wav', 100);
  await intake.look(0);
  await rm(path.join(dirs.drop, 'memo.wav'));
  assert.deepEqual(await look(10_000), [[], 0]);
  await put('memo.wav');
  await touch('memo.wav', 100);
  assert.deepEqual(await look(40_000), [[], 1]);
});

test('a drop folder that cannot be listed is logged and looked at again', async () => {
  await rm(dirs.drop, { recursive: true });
  assert.deepEqual(await intake.look(0), { present: [], ripening: new Set(), refused: 0, names: null });
  assert.deepEqual(log.events(), ['drop.unreadable']);
  await mkdir(dirs.drop);
  assert.deepEqual(await look(1), [[], 0]);
});

test('the dropped files are all still there, and nothing else is', async () => {
  await put('a.wav');
  await put('b.pdf');
  await settled();
  assert.deepEqual((await readdir(dirs.drop)).sort(), ['a.wav', 'b.pdf']);
});
