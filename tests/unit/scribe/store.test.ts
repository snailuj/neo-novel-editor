import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { discard, hashFile, openStore, type Store } from '../../../src/scribe/store.ts';
import { folder, logged, sha } from './support.ts';

let dirs: Awaited<ReturnType<typeof folder>>;
let log: ReturnType<typeof logged>;
let store: Store;
let clock: number;
beforeEach(async () => {
  dirs = await folder();
  log = logged();
  clock = Date.UTC(2026, 4, 3, 1);
  store = await openStore(dirs.store, log.log, () => clock);
});
afterEach(() => dirs.remove());

const AUDIO = 'synthetic audio one';
async function dropped(name: string, content = AUDIO) {
  const file = path.join(dirs.drop, name);
  await writeFile(file, content);
  return file;
}
const keep = async (name: string, content = AUDIO) => store.keep(await dropped(name, content), sha(content), { name, size: content.length, modified: 1000 });
const itemDir = (content = AUDIO) => path.join(dirs.store, 'items', sha(content));
const record = async (content = AUDIO) => JSON.parse(await readFile(path.join(itemDir(content), 'record.json'), 'utf8'));

test('the hash is the sha256 of the contents', async () => {
  assert.equal(await hashFile(await dropped('a.wav')), sha(AUDIO));
  const big = Buffer.alloc(5 * 1024 * 1024 + 13, 7);
  await writeFile(path.join(dirs.root, 'big'), big);
  assert.equal(await hashFile(path.join(dirs.root, 'big')), sha(big));
});

test('a read of a dropped file ends when it is told to stop, though the file system never answers', async () => {
  const file = await dropped('a.wav');
  const never = new Promise<never>(() => {});
  const real = fs.promises.open;
  let stuck: 'open' | 'read' = 'open';
  let reached = () => {};
  mock.method(fs.promises, 'open', async (...args: Parameters<typeof real>) => {
    if (args[0] !== file) return real(...args);
    if (stuck === 'read') return { read: () => { reached(); return never; }, close: () => never };
    reached();
    return never;
  });
  syncBuiltinESMExports();
  try {
    for (stuck of ['open', 'read'] as const) {
      for (const act of [(signal: AbortSignal) => hashFile(file, signal), (signal: AbortSignal) => store.keep(file, sha(AUDIO), { name: 'a.wav', size: 1, modified: 1 }, signal)]) {
        const stop = new AbortController();
        const begun = new Promise<void>((resolve) => { reached = resolve; });
        const run = assert.rejects(act(stop.signal), /stopped/, stuck);
        await begun;
        stop.abort();
        await run;
      }
    }
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual((await store.list()).items, []);
});

test('a recording is copied into the store and recorded, and the dropped file is left as it was', async () => {
  const file = await dropped('Memo.M4A');
  const before = await stat(file);
  const item = await store.keep(file, sha(AUDIO), { name: 'Memo.M4A', size: AUDIO.length, modified: 1000 });
  assert.equal(await readFile(path.join(itemDir(), 'original.m4a'), 'utf8'), AUDIO);
  assert.equal(store.original(item), path.join(itemDir(), 'original.m4a'));
  assert.deepEqual(await record(), {
    sha256: sha(AUDIO), ext: 'm4a', names: ['Memo.M4A'], size: AUDIO.length, modified: 1000, firstSeen: '2026-05-03T01:00:00.000Z',
    duration: null, damage: null, plan: null, finished: [], photo: null, waiting: null, waitNote: null, tries: 0, state: 'waiting', reason: null, text: null, note: null,
  });
  assert.equal(await readFile(file, 'utf8'), AUDIO);
  assert.equal((await stat(file)).mtimeMs, before.mtimeMs);
  assert.deepEqual(await readdir(path.join(itemDir(), 'work')), []);
});

test('the same contents under another name are one item, copied once', async () => {
  await keep('first.wav');
  const copied = await stat(path.join(itemDir(), 'original.wav'));
  await keep('second.ogg');
  assert.deepEqual((await record()).names, ['first.wav', 'second.ogg']);
  assert.deepEqual((await readdir(itemDir())).sort(), ['original.wav', 'record.json', 'taken.json', 'work']);
  assert.equal((await stat(path.join(itemDir(), 'original.wav'))).ino, copied.ino);
  assert.equal((await store.list()).items.length, 1);
});

test('a copy that does not match the hash is thrown away and nothing is recorded', async () => {
  const file = await dropped('a.wav', 'changed since it was hashed');
  await assert.rejects(store.keep(file, sha(AUDIO), { name: 'a.wav', size: 1, modified: 1 }), /does not match/);
  assert.deepEqual(await readdir(itemDir()), ['work']);
  assert.deepEqual(await readdir(path.join(itemDir(), 'work')), []);
});

test('items are listed oldest first, and what is not an item is left alone', async () => {
  await keep('b.wav', 'two');
  clock -= 1000;
  await keep('a.wav', 'one');
  await mkdir(path.join(dirs.store, 'items', 'not-an-item'));
  await writeFile(path.join(dirs.store, 'items', 'stray'), '');
  assert.deepEqual((await store.list()).items.map((item) => item.names[0]), ['a.wav', 'b.wav']);
});

test('a record that cannot be read is set aside, never deleted, and reported without its words', async () => {
  await keep('a.wav');
  const file = path.join(itemDir(), 'record.json');
  // the first is the kind of parse error whose message quotes the input
  const broken = ['Kessendry said no', '{"sha256": "Kessendry"}'];
  for (const text of broken) {
    await writeFile(file, text);
    assert.equal(await store.load(sha(AUDIO)), null);
  }
  const aside = (await readdir(itemDir())).filter((name) => name.startsWith('record.unreadable')).sort();
  assert.equal(aside.length, 2);
  assert.deepEqual((await Promise.all(aside.map((name) => readFile(path.join(itemDir(), name), 'utf8')))).sort(), [...broken].sort());
  assert.deepEqual(log.events().filter((e) => e === 'record.unreadable').length, 2);
  assert.doesNotMatch(log.lines.join(''), /Kessendry/);
  // the recording is taken afresh the next time it is seen
  assert.equal((await keep('a.wav')).state, 'waiting');
});

const PHOTO = { turn: 90, pages: [{ left: 0, top: 0.1, right: 0.5, bottom: 0.9 }], read: ['a page'] };

test('a record keeps a photo\'s layout and pages, and one whose are spoilt is set aside', async () => {
  const item = await keep('a.jpg');
  const good = { ...item, photo: PHOTO, waiting: 5000 };
  const write = (value: object) => writeFile(path.join(itemDir(), 'record.json'), JSON.stringify(value));
  await write(good);
  assert.deepEqual(await store.load(sha(AUDIO)), good);
  // a record written before photos were taken has none of these
  const { photo: _photo, waiting: _waiting, waitNote: _waitNote, ...older } = item;
  await write(older);
  assert.equal((await store.load(sha(AUDIO)))?.state, 'waiting');
  const spoilt = [
    { photo: 'x' }, { photo: { ...PHOTO, turn: 45 } }, { photo: { ...PHOTO, looks: 'x' } }, { photo: { ...PHOTO, pages: 'x' } }, { photo: { ...PHOTO, pages: [{ left: 0 }] } },
    { photo: { ...PHOTO, read: [1] } }, { photo: { ...PHOTO, read: ['a', 'b'] } }, { waiting: 'x' }, { waitNote: { file: 1 } },
  ];
  for (const part of spoilt) {
    await write({ ...good, ...part });
    assert.equal(await store.load(sha(AUDIO)), null, JSON.stringify(part));
  }
  assert.doesNotMatch(log.lines.join(''), /a page/);
});

test('a kept recording whose record is lost waits to be done again', async () => {
  await keep('a.wav');
  await keep('b.ogg', 'two');
  await mkdir(path.join(itemDir('never copied'), 'work'), { recursive: true });
  await rm(path.join(itemDir(), 'record.json'));
  await writeFile(path.join(itemDir('two'), 'record.json'), 'not a record');
  const { items, unread } = await store.list();
  assert.equal(unread, 0);
  assert.deepEqual(items.map((item) => [item.sha256, item.ext, item.state, item.size]).sort(), [[sha(AUDIO), 'wav', 'waiting', AUDIO.length], [sha('two'), 'ogg', 'waiting', 3]].sort());
  const [wav, ogg] = ['wav', 'ogg'].map((ext) => items.find((item) => item.ext === ext)!);
  assert.deepEqual([wav.names, wav.modified, ogg.names, ogg.modified], [['a.wav'], 1000, ['b.ogg'], 1000], 'with the name and date it was dropped with');
  assert.deepEqual(await record(), wav, 'and is saved');
  assert.equal(log.events().filter((e) => e === 'record.remade').length, 2);
  await store.list();
  assert.equal(log.events().filter((e) => e === 'record.remade').length, 2, 'once each');
});

test('what a file was called is saved before its copy is in place', async () => {
  const real = fs.promises.rename;
  const seen: unknown[] = [];
  mock.method(fs.promises, 'rename', async (...args: Parameters<typeof real>) => {
    if (String(args[1]).endsWith('original.wav')) seen.push(JSON.parse(await readFile(path.join(itemDir(), 'taken.json'), 'utf8')));
    return real(...args);
  });
  syncBuiltinESMExports();
  try {
    await keep('a.wav');
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(seen, [{ name: 'a.wav', size: AUDIO.length, modified: 1000 }]);
});

test('a kept recording of which nothing is known has no name until its file is seen again', async () => {
  for (const taken of [null, 'not json', '{"name":7}']) {
    await keep('a.wav');
    await rm(path.join(itemDir(), 'record.json'));
    if (taken === null) await rm(path.join(itemDir(), 'taken.json'));
    else await writeFile(path.join(itemDir(), 'taken.json'), taken);
    assert.deepEqual((await store.list()).items.map((item) => item.names), [[]]);
    assert.deepEqual((await store.list()).items.map((item) => item.names), [[]], 'also when it is read back');
    const kept = await keep('b.wav');
    assert.deepEqual([kept.names, kept.modified, kept.size], [['b.wav'], 1000, AUDIO.length]);
    assert.deepEqual(await record(), kept);
    // an item with a name keeps the date it has
    assert.equal((await store.keep(path.join(dirs.drop, 'b.wav'), sha(AUDIO), { name: 'c.wav', size: AUDIO.length, modified: 5 })).modified, 1000);
    await rm(itemDir(), { recursive: true });
  }
});

test('a record that another program holds for a moment is read all the same', async () => {
  const item = await keep('a.wav');
  const real = fs.promises.readFile;
  let left = 2;
  mock.method(fs.promises, 'readFile', async (...args: Parameters<typeof real>) => {
    if (String(args[0]).endsWith('record.json') && (left -= 1) >= 0) throw Object.assign(new Error('held'), { code: 'EBUSY' });
    return real(...args);
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(await store.load(sha(AUDIO)), item);
    assert.equal(left < 0, true);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('a saved record is read back', async () => {
  const item = await keep('a.wav');
  item.plan = [{ from: 0, to: 9 }];
  item.tries = 2;
  await store.save(item);
  assert.deepEqual(await store.load(sha(AUDIO)), item);
  assert.equal(await store.load(sha('never seen')), null);
});

test('only what is in a work folder can be discarded', async () => {
  const inWork = path.join(dirs.store, 'work', 'x');
  await mkdir(path.dirname(inWork));
  await writeFile(inWork, '');
  await discard(inWork);
  assert.deepEqual(await readdir(path.join(dirs.store, 'work')), []);
  await discard(inWork);
  for (const outside of [await dropped('a.wav'), path.join(dirs.store, 'items'), path.join(dirs.store, 'work'), path.join(dirs.store, 'work', '..', 'drop')]) {
    await assert.rejects(discard(outside), /work folder/);
  }
  assert.deepEqual(await readdir(dirs.drop), ['a.wav']);
});
