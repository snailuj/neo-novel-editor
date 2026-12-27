import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { startServer, tempHoard } from '../server/support.ts';
import { faulty, lister, type Faulty } from './sync-support.ts';

// A device that already has files connects for the first time. It uploads them only when the
// server is empty. Else those the server lacks stay on the device, untouched, until the writer
// asks for them to go; `staying` names them.

interface Cleanup { after(fn: () => void | Promise<void>): void }
const book = (order: string[], more = {}) => JSON.stringify({ id: 'book-a', title: 'A', chapterOrder: order, ...more }, null, 2);
const shelf = (bookIds: string[]) => JSON.stringify({ authorName: '', shelves: [{ id: 'shelf-1', name: 'Works', bookIds }] }, null, 2);
const shelved = (text: string | null) => (JSON.parse(text!) as { shelves: { bookIds: string[] }[] }).shelves.flatMap((s) => s.bookIds).sort();
const chapters = (text: string | null) => (JSON.parse(text!) as { chapterOrder: string[] }).chapterOrder;

async function setup(t: Cleanup, onIt: Record<string, string> = {}) {
  const { client } = await startServer(t, tempHoard(t));
  const server = lister(client.url);
  const clock = { now: Date.now() };
  const [a, b] = ['a', 'b'].map((name) => faulty(t, client.url, { remote: server.remote(name), now: () => clock.now }));
  const put = async (p: string, text: string) => {
    const etag = (await client.get(p)).headers.etag;
    const out = await client.put(p, text, etag ? { 'If-Match': String(etag) } : { 'If-None-Match': '*' });
    assert.ok(out.status < 300, `${p}: ${out.status}`);
  };
  for (const [p, text] of Object.entries(onIt)) await put(p, text);
  const onServer = async (p: string) => { const got = await client.get(p); return got.status === 200 ? got.body.toString('utf8') : null; };
  return { a, b, server, clock, put, onServer };
}
const fill = async (d: Faulty, files: Record<string, string>) => { for (const [p, text] of Object.entries(files)) await d.write(p, text); };
const ticks = async (n: number, ...ds: Faulty[]) => { for (let i = 0; i < n; i += 1) for (const d of ds) await d.sync.tick(); };
const names = (d: Faulty) => d.sync.staying().map((e) => [e.path, e.files]);
const calm = (...ds: Faulty[]) => { for (const d of ds) assert.deepEqual([d.sync.pending(), d.clashes(), d.sync.status().online], [[], [], true]); };

const MINE = {
  'book-a/book.json': book(['c1']), 'book-a/chapters/c1.html': '<p>mine</p>', '.neo/book-a/chapters/c1.json': '{}',
  'lore/Mine.html': '<p>my note</p>', '.neo/marks/lore/Mine.html.json': '["a comment"]',
};

test('an empty server gets everything a device has', async (t) => {
  const { a, b } = await setup(t);
  await fill(a, { ...MINE, 'library.json': shelf(['book-a']) });
  await ticks(2, a, b);
  assert.deepEqual(b.files(), a.files());
  assert.deepEqual([names(a), a.sync.status().staying], [[], 0]);
  calm(a, b);
});

// Rule: a first upload that was cut off goes on, though the server now holds the part that got there.
test('a first upload cut off after some files goes on, also in a new process', async (t) => {
  for (const crash of [false, true]) {
    const { a, b } = await setup(t);
    await fill(a, MINE);
    a.faults.push({ kind: 'drop', call: 'put', path: 'lore/Mine.html', times: 1 }, { kind: 'drop', call: 'put', path: 'book-a/chapters/c1.html', times: 1 });
    await a.sync.push();
    assert.ok(a.sync.pending().length > 0 && a.sync.pending().length < Object.keys(MINE).length, 'cut off part way');
    if (crash) a.crash();
    await ticks(3, a, b);
    assert.deepEqual(b.files(), MINE, `crash: ${crash}`);
    assert.deepEqual(names(a), []);
  }
});

// Rule: what was settled at the first connect stands, though a crash loses the index and the server does not say which file it took.
test('a first upload whose first file landed unheard, just before a crash, goes on', async (t) => {
  const { a, b } = await setup(t);
  await fill(a, MINE);
  a.faults.push({ kind: 'lost', call: 'put' }, { kind: 'drop', call: 'put', times: 10 });
  await a.sync.push();
  a.faults.length = 0; a.crash();
  await ticks(3, a, b);
  assert.deepEqual([b.files(), names(a)], [MINE, []]);
});

// Rule: a computer with a new library, which has one empty shelf and nothing else, leaves the server as good as empty.
test('a server that only has an empty shelf counts as empty; one with a book on it does not', async (t) => {
  for (const [ids, stays] of [[[], 0], [['book-z'], 2]] as const) {
    const { a, onServer } = await setup(t, { 'library.json': shelf([...ids]) });
    await fill(a, { ...MINE, 'library.json': shelf(['book-a']) });
    await ticks(2, a);
    assert.equal(a.sync.status().staying, stays);
    assert.equal(await onServer('lore/Mine.html') === null, stays > 0);
    assert.deepEqual(shelved(await onServer('library.json')), ['book-a', ...ids], 'the shelf always goes');
  }
});

for (const first of ['tick', 'push', 'pull'] as const) {
  test(`a server with files gets none it lacks, whether a ${first} comes first, and they stay here as they were`, async (t) => {
    const theirs = { 'lore/Theirs.html': '<p>theirs</p>', 'library.json': shelf([]) };
    const { a, b, server, onServer } = await setup(t, theirs);
    await fill(a, { ...MINE, 'library.json': shelf(['book-a']) });
    await a.sync[first]();
    await ticks(3, a, b);
    for (const [p, text] of Object.entries(MINE)) {
      assert.equal(await onServer(p), null, p);
      assert.equal(a.read(p), text, p);
    }
    assert.deepEqual(server.asked.filter((r) => Object.keys(MINE).some((p) => r.endsWith(` ${p}`))), [], 'nor is the server asked about them');
    assert.deepEqual(names(a), [['book-a', 3], ['lore/Mine.html', 2]]);
    assert.equal(a.sync.status().staying, 2);
    assert.equal(a.read('lore/Theirs.html'), '<p>theirs</p>');
    assert.deepEqual(shelved(a.read('library.json')), ['book-a'], 'the book is still on the shelf here');
    assert.equal(a.logs.filter((l) => /stay on this device/.test(l)).length, 1, a.logs.join('\n'));
    calm(a, b);
    // the program starts again
    a.sync.saveIndex(); a.crash(); await ticks(2, a);
    assert.deepEqual(names(a), [['book-a', 3], ['lore/Mine.html', 2]]);
    assert.equal(await onServer('lore/Mine.html'), null);
  });
}

// Rule: what was decided is not lost in a crash, whatever moment it comes at.
test('a crash straight after the first connect neither sends nor forgets what stays', async (t) => {
  const { a, onServer } = await setup(t, { 'lore/Theirs.html': 'x' });
  await fill(a, MINE);
  a.faults.push({ kind: 'drop', call: 'get' });
  await a.sync.tick(); a.crash(); await ticks(2, a);
  assert.deepEqual(names(a), [['book-a', 3], ['lore/Mine.html', 2]]);
  assert.equal(await onServer('lore/Mine.html'), null);
  assert.deepEqual(a.sync.pending(), []);
});

test('work done after connecting goes up, but for work inside what stays', async (t) => {
  const { a, b, onServer } = await setup(t, { 'lore/Theirs.html': 'theirs' });
  await fill(a, MINE);
  await ticks(1, a);
  await fill(a, { 'lore/New.html': '<p>new</p>', 'lore/Mine.html': '<p>my note, more</p>', 'book-a/chapters/c2.html': '<p>two</p>', 'book-a/book.json': book(['c1', 'c2']), 'book-b/notes.html': 'b' });
  await a.write('lore/Theirs.html', 'theirs, edited here');
  await ticks(2, a, b);
  assert.deepEqual(b.files(), { 'lore/Theirs.html': 'theirs, edited here', 'lore/New.html': '<p>new</p>', 'book-b/notes.html': 'b' });
  assert.deepEqual(names(a), [['book-a', 4], ['lore/Mine.html', 2]]);
  assert.equal(await onServer('lore/Mine.html'), null);
  // deleted here, there is nothing to stay and nothing to tell the server
  await a.remove('lore/Mine.html'); await a.remove('.neo/marks/lore/Mine.html.json');
  await ticks(1, a);
  assert.deepEqual(names(a), [['book-a', 4]]);
  calm(a, b);
});

test('a stop while the journal lets go of what stays leaves nothing waiting on it', async (t) => {
  const { a, onServer } = await setup(t, { 'lore/Theirs.html': '<p></p>' });
  await fill(a, { 'lore/Mine.html': '<p></p>' });
  const open = fs.openSync;
  let stopped = false;
  t.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    const index = path.join(a.root, '.neo-sync', 'state.json');
    if (String(args[0]).endsWith('journal.jsonl') && fs.existsSync(index) && fs.readFileSync(index, 'utf8').includes('"stays"')) { stopped = true; throw new Error('the program stops here'); }
    return open(...args);
  });
  await assert.rejects(a.sync.push(), /stops here/);
  t.mock.restoreAll();
  assert.ok(stopped);
  a.crash(); await ticks(1, a);
  await a.remove('lore/Theirs.html'); await ticks(1, a);
  assert.deepEqual([names(a), await onServer('lore/Mine.html'), await onServer('lore/Theirs.html')], [[['lore/Mine.html', 1]], null, null]);
});

// Rule: a delete never waits for a file that stays, though the two hold the same bytes.
test('a file deleted here goes from the server too, though one that stays has the same words', async (t) => {
  const { a, onServer } = await setup(t, { 'lore/Theirs.html': '<p></p>' });
  await fill(a, { 'lore/Mine.html': '<p></p>' });
  await ticks(1, a);
  await a.remove('lore/Theirs.html');
  await ticks(1, a);
  assert.equal(await onServer('lore/Theirs.html'), null);
  assert.equal(a.read('lore/Mine.html'), '<p></p>');
});

test('of a file both have, the same words are in step and other words give way to the server’s, kept aside', async (t) => {
  const { a, onServer } = await setup(t, { 'lore/Same.html': '<p>same</p>', 'lore/Both.html': '<p>theirs</p>' });
  await fill(a, { 'lore/Same.html': '<p>same</p>', 'lore/Both.html': '<p>mine</p>' });
  // the send fails, and the next one comes when the library has been read
  a.faults.push({ kind: 'drop', call: 'put', path: 'lore/Both.html' });
  await ticks(3, a);
  assert.deepEqual(a.files(), { 'lore/Same.html': '<p>same</p>', 'lore/Both.html': '<p>theirs</p>' });
  assert.equal(await onServer('lore/Both (2).html'), null);
  assert.deepEqual(a.clashes(), [['stale', 'lore/Both.html', '<p>mine</p>']]);
  assert.deepEqual(names(a), []);
});

// Rule: a book's list on the server never names a chapter that stays here, since other devices would wait for it.
test('a chapter only here of a book both have stays, and the server’s list goes without it until it is uploaded', async (t) => {
  const { a, b, clock, onServer } = await setup(t, { 'book-a/book.json': book(['c1']), 'book-a/chapters/c1.html': 'one' });
  await fill(a, { 'book-a/book.json': book(['c1', 'c2']), 'book-a/chapters/c1.html': 'one', 'book-a/chapters/c2.html': 'two' });
  for (let i = 0; i < 4; i += 1) { await ticks(1, a, b); clock.now += 11 * 60_000; }
  assert.deepEqual([chapters(await onServer('book-a/book.json')), chapters(a.read('book-a/book.json'))], [['c1'], ['c1']]);
  assert.equal(a.read('book-a/chapters/c2.html'), 'two');
  assert.deepEqual(names(a), [['book-a', 1]]);
  assert.deepEqual(a.clashes().map(([kind, p]) => [kind, p]), [['stale', 'book-a/book.json']]);
  // the book's list still travels
  await a.write('book-a/book.json', book(['c1'], { title: 'Renamed' })); await ticks(1, a, b);
  assert.match(b.read('book-a/book.json')!, /Renamed/);

  await a.sync.upload();
  for (let i = 0; i < 4; i += 1) { await ticks(1, a, b); clock.now += 11 * 60_000; }
  assert.deepEqual([names(a), b.read('book-a/chapters/c2.html'), chapters(b.read('book-a/book.json'))], [[], 'two', ['c1', 'c2']]);
});

test('what stays goes up when the writer asks, all of it or the named part, also if asked while offline', async (t) => {
  const { a, b, onServer } = await setup(t, { 'lore/Theirs.html': 'theirs' });
  await fill(a, { ...MINE, 'library.json': shelf(['book-a']) });
  await ticks(1, a);
  await a.sync.upload(['lore/Mine.html']);
  await ticks(1, a, b);
  assert.equal(b.read('.neo/marks/lore/Mine.html.json'), '["a comment"]');
  assert.deepEqual([names(a), await onServer('book-a/book.json')], [[['book-a', 3]], null]);
  const remote = a.sync.remote();
  a.sync.setRemote(null);
  await a.sync.upload();
  assert.deepEqual([names(a), a.sync.pending().length], [[], 3], 'it waits to be sent as any edit does');
  a.crash();
  a.sync.setRemote(remote);
  await ticks(2, a, b);
  assert.deepEqual(b.files(), a.files());
  calm(a, b);
});

// Rule: once the server has a file of that name, the file here no longer stays: the same words are in step, other words give way and are kept aside.
test('another device uploads what stays here too: the server’s words come, and mine are kept aside', async (t) => {
  const { a, b, onServer } = await setup(t, { 'lore/Theirs.html': 'theirs' });
  await fill(a, { ...MINE, 'lore/Other.html': 'other' });
  await ticks(1, a, b);
  await fill(b, { ...MINE, 'lore/Mine.html': '<p>from b</p>', 'book-a/chapters/c1.html': '<p>c1 from b</p>' });
  await ticks(3, b, a);
  assert.deepEqual(names(a), [['lore/Other.html', 1]]);
  assert.deepEqual([a.read('lore/Mine.html'), a.read('book-a/chapters/c1.html')], ['<p>from b</p>', '<p>c1 from b</p>']);
  assert.deepEqual(a.clashes().sort(), [['stale', 'book-a/chapters/c1.html', '<p>mine</p>'], ['stale', 'lore/Mine.html', '<p>my note</p>']]);
  assert.equal(await onServer('lore/Mine (2).html'), null);
  assert.deepEqual(a.sync.pending(), []);
});

test('another device uploads part of a book that stays here: the rest of it still stays', async (t) => {
  const { a, b, onServer } = await setup(t, { 'lore/Theirs.html': 'theirs' });
  await fill(a, { ...MINE, 'book-a/book.json': book(['c1', 'c2']), 'book-a/chapters/c2.html': 'two' });
  await ticks(1, a, b);
  await fill(b, { 'book-a/book.json': book(['c1']), 'book-a/chapters/c1.html': '<p>mine</p>' });
  await ticks(3, b, a);
  assert.deepEqual(chapters(await onServer('book-a/book.json')), ['c1']);
  assert.equal(await onServer('book-a/chapters/c2.html'), null);
  assert.equal(a.read('book-a/chapters/c2.html'), 'two');
  assert.deepEqual(names(a), [['book-a', 2], ['lore/Mine.html', 2]]);
});

// Rule: only a first connect asks this. A device that has read the library sends what it has, whatever the server says since.
test('a device in step sends what it wrote offline, also to a server that starts again', async (t) => {
  const { a, b, server } = await setup(t, { 'lore/Theirs.html': 'theirs' });
  await ticks(1, a, b);
  await fill(a, MINE);
  await server.restart(undefined);
  a.sync.saveIndex(); a.crash();
  await ticks(2, a, b);
  assert.deepEqual(names(a), []);
  assert.deepEqual(b.files(), { ...MINE, 'lore/Theirs.html': 'theirs' });
});

// Rule: a list of the server that cannot be read whole decides nothing.
test('a first connect cut off while it looks at the server sends nothing and decides later', async (t) => {
  const { a, onServer } = await setup(t, { 'lore/Theirs.html': 'theirs' });
  await fill(a, MINE);
  a.faults.push({ kind: 'drop', call: 'changes' });
  await a.sync.tick();
  assert.deepEqual([names(a), a.sync.status().online, await onServer('lore/Mine.html')], [[], false, null]);
  assert.equal(a.sync.pending().length, Object.keys(MINE).length);
  await ticks(1, a);
  assert.deepEqual(names(a), [['book-a', 3], ['lore/Mine.html', 2]]);
});

test('a file edited by another program while it stays is as it was left', async (t) => {
  const { a, onServer } = await setup(t, { 'lore/Theirs.html': 'theirs' });
  await fill(a, MINE);
  await ticks(1, a);
  fs.writeFileSync(path.join(a.root, 'lore', 'Mine.html'), 'edited outside');
  await ticks(2, a);
  assert.deepEqual([a.read('lore/Mine.html'), await onServer('lore/Mine.html')], ['edited outside', null]);
  calm(a);
});

// Rule: an index that cannot be read was in use, so its device is no new one.
test('a device whose index was damaged sends what it has, as before', async (t) => {
  const { a, b, onServer } = await setup(t, { 'lore/Theirs.html': 'theirs' });
  await ticks(1, a, b);
  await fill(a, MINE);
  a.sync.saveIndex();
  fs.writeFileSync(path.join(a.root, '.neo-sync', 'state.json'), '{"format":1,');
  fs.rmSync(path.join(a.root, '.neo-sync', 'journal.jsonl'));
  a.crash(); await ticks(2, a);
  assert.deepEqual([names(a), await onServer('lore/Mine.html')], [[], MINE['lore/Mine.html']]);
});
