import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebStore } from '../../../src/web/store.ts';
import { load, memoryStorage, testServer, type TestServer } from './store-support.ts';

const say = (text: string) => text;
/** One load of the page with the store on it, looking at the server afresh at every call. */
function open(server: TestServer, options: Parameters<typeof load>[1] = {}, freshFor = 0) {
  const page = load(server, options);
  const neo = createWebStore({ files: page.files, writes: page.writes, t: say, freshFor, notify: (n) => page.notices.push(n) });
  return { ...page, neo };
}
const quiet = (t: { mock: { method(o: object, m: string, f: () => void): unknown } }) => {
  for (const level of ['warn', 'error', 'debug'] as const) t.mock.method(console, level, () => {});
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 300));
const unsaved = async (server: TestServer) => (await server.paths()).filter((p) => p.startsWith('Unsaved/'));
/** A book of `n` chapters another device made. */
async function book(server: TestServer, id: string, n = 2): Promise<string[]> {
  const chapterOrder = Array.from({ length: n }, (_, i) => `ch-${i + 1}`);
  for (const ch of chapterOrder) await server.put(`${id}/chapters/${ch}.html`, `<p>Words of ${id} ${ch}.</p>`);
  await server.put(`${id}/notes.html`, `notes of ${id}`);
  await server.put(`${id}/book.json`, JSON.stringify({ id, title: `Title of ${id}`, author: 'A. Writer', modified: '2026-01-02T03:04:05.000Z', chapterOrder }));
  return chapterOrder;
}

test('a server with no library gives the first-run one, and what is written reads back', async (t) => {
  const server = await testServer(t);
  const { neo } = open(server);
  const library = await neo.readLibrary();
  assert.deepEqual(library, { authorName: '', penNames: [], firstRunDone: false, pageTheme: 'night', shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }] });
  library.firstRunDone = true;
  assert.equal(await neo.writeLibrary(library), true);
  assert.equal((await server.json('library.json')).firstRunDone, true);
  assert.equal((await open(server, { session: 'two' }).neo.readLibrary()).firstRunDone, true);
});

test('a library that cannot be reached or read is an error, never an empty one', async (t) => {
  quiet(t);
  const server = await testServer(t);
  const offline = open(server);
  offline.net.down();
  await assert.rejects(offline.neo.readLibrary(), { name: 'SyncOffline' });
  // nor the copy waiting in this browser, over an index that would show every book as gone
  const storage = memoryStorage();
  const writer = open(server, { storage });
  writer.net.down();
  await writer.neo.writeLibrary({ shelves: [] });
  const reopened = open(server, { storage, session: 'two' });
  reopened.net.down();
  await assert.rejects(reopened.neo.readLibrary(), { name: 'SyncOffline' });
  await server.put('library.json', '{"shelves": [');
  await assert.rejects(open(server).neo.readLibrary(), /\[store:unreadable\]/);
});

test('another device\'s new shelf stays when this one writes its own change', async (t) => {
  const server = await testServer(t);
  await server.put('library.json', JSON.stringify({ shelves: [{ id: 'shelf-1', name: 'One', bookIds: [] }] }));
  const { neo } = open(server);
  const library = await neo.readLibrary();
  await server.put('library.json', JSON.stringify({ shelves: [{ id: 'shelf-1', name: 'One', bookIds: [] }, { id: 'shelf-desk', name: 'Desk', bookIds: [] }] }));
  library.shelves[0].name = 'Renamed here';
  await neo.writeLibrary(library);
  assert.deepEqual((await server.json('library.json')).shelves.map((s: { name: string }) => s.name), ['Renamed here', 'Desk']);
});

test('a new book has the files the desktop makes, its list written last, and is on the shelf', async (t) => {
  const server = await testServer(t);
  const page = open(server);
  const made = await page.neo.createBook({ title: 'Été à la Mer', author: 'A. Writer' });
  assert.match(made.id, /^book-ete-a-la-mer-[0-9a-z]+-[0-9a-z]{5}$/);
  assert.deepEqual(Object.keys(made).sort(), ['author', 'chapterOrder', 'created', 'id', 'modified', 'series', 'subtitle', 'tabNames', 'title', 'wordGoal']);
  assert.deepEqual(await server.paths(), ['book.json', 'darlings.json', 'notes.html', 'outline.html', 'stickies.json'].map((f) => `${made.id}/${f}`));
  assert.equal(page.net.seen.filter((line) => line.startsWith('PUT')).at(-1), `PUT /v1/files/${made.id}/book.json`);
  assert.deepEqual(await page.neo.listBooks(), [{ id: made.id, title: 'Été à la Mer', author: 'A. Writer', modified: made.modified, kind: '' }]);
  const untitled = await page.neo.createBook();
  assert.deepEqual([untitled.title, untitled.author], ['Untitled', 'Anonymous']);
});

test('the shelf leaves out a book whose list cannot be read, and never answers empty when it cannot ask', async (t) => {
  quiet(t);
  const server = await testServer(t);
  await book(server, 'book-tide');
  await server.put('book-torn/book.json', '{"id": "book-to');
  await server.put('Deleted Books/book-old/book.json', JSON.stringify({ id: 'book-old' }));
  const page = open(server);
  assert.deepEqual((await page.neo.listBooks()).map((b) => b.id), ['book-tide']);
  const fresh = open(server);
  fresh.net.down();
  await assert.rejects(fresh.neo.listBooks(), { name: 'SyncOffline' });
});

test('a chapter is never read as empty: missing says so, and out of reach says so', async (t) => {
  quiet(t);
  const server = await testServer(t);
  await book(server, 'book-tide');
  const page = open(server);
  assert.equal((await page.neo.readBookMeta('book-tide'))!.title, 'Title of book-tide');
  assert.equal(await page.neo.readBookMeta('book-none'), null);
  assert.equal(await page.neo.readChapter('book-tide', 'ch-1'), '<p>Words of book-tide ch-1.</p>');
  await assert.rejects(page.neo.readChapter('book-tide', 'ch-9'), /\[store:not_found\]/);
  await settled();
  page.net.down();
  await assert.rejects(page.neo.readChapter('book-tide', 'ch-9'), /\[store:unreadable\]/);
  const fresh = open(server);
  await fresh.neo.readBookMeta('book-tide');
  fresh.net.down();
  await assert.rejects(fresh.neo.readChapter('book-tide', 'ch-1'), /\[store:unreadable\]/);
});

test('a chapter another device made a moment ago is found, not taken for missing', async (t) => {
  const server = await testServer(t);
  await book(server, 'book-tide');
  const { neo } = open(server, {}, 60_000); // the last look still counts as fresh
  await neo.readBookMeta('book-tide');
  await server.put('book-tide/chapters/ch-desk.html', '<p>Just made.</p>');
  assert.equal(await neo.readChapter('book-tide', 'ch-desk'), '<p>Just made.</p>');
});

test('chapter stamps change when another device writes, and reading then gives the new words', async (t) => {
  const server = await testServer(t);
  await book(server, 'book-tide');
  const { neo } = open(server);
  const before = await neo.chapterStamps('book-tide');
  assert.deepEqual(Object.keys(before).sort(), ['ch-1', 'ch-2']);
  await server.put('book-tide/chapters/ch-2.html', '<p>Changed.</p>');
  const after = await neo.chapterStamps('book-tide');
  assert.equal(after['ch-1'], before['ch-1']);
  assert.notEqual(after['ch-2'], before['ch-2']);
  assert.equal(await neo.readChapter('book-tide', 'ch-2'), '<p>Changed.</p>');
});

test('opening a book reads its chapters ahead, six at a time', async (t) => {
  const server = await testServer(t);
  const chapters = await book(server, 'book-tide', 15);
  let now = 0;
  let most = 0;
  const network = (await import('./store-support.ts')).net();
  const slow: typeof fetch = async (input, init) => {
    const chapter = String(input).includes('/chapters/');
    if (chapter) most = Math.max(most, now += 1);
    try {
      if (chapter) await new Promise((resolve) => setTimeout(resolve, 20));
      return await network.fetch(input, init);
    } finally { if (chapter) now -= 1; }
  };
  const page = open(server, { network: { ...network, fetch: slow } });
  await page.neo.readBookMeta('book-tide');
  assert.equal(network.seen.filter((l) => l.includes('/chapters/')).length, 0, 'the shelf reads every book\'s list, so that reads no chapters');
  await page.neo.readChapter('book-tide', chapters[0]);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(network.seen.filter((l) => l.includes('/chapters/')).length, 15);
  assert.ok(most > 1 && most <= 7, `at most six ahead and the one asked for, saw ${most}`);
});

test('words still waiting are what the page is given back, and they reach the server later', async (t) => {
  quiet(t);
  const server = await testServer(t);
  await book(server, 'book-tide');
  const storage = memoryStorage();
  const page = open(server, { storage });
  await page.neo.readBookMeta('book-tide');
  const was = await page.neo.readChapter('book-tide', 'ch-1');
  await settled();
  page.net.down();
  await assert.rejects(page.neo.writeChapter('book-tide', 'ch-1', '<p>On the train.</p>', was), { name: 'SyncOffline' });
  assert.equal(await page.neo.readChapter('book-tide', 'ch-1'), '<p>On the train.</p>');
  await assert.rejects(page.neo.writeAux('book-tide', 'notes', 'train notes', 'notes of book-tide'), { name: 'SyncOffline' });
  assert.equal(await page.neo.readAux('book-tide', 'notes'), 'train notes');
  assert.equal(await page.neo.writeJSON('book-tide', 'stickies', [{ id: 's1' }]), true);
  assert.deepEqual(await page.neo.readJSON('book-tide', 'stickies', []), [{ id: 's1' }]);
  page.net.up();
  const later = open(server, { storage, session: 'two' });
  await later.neo.readLibrary();
  assert.equal(await server.text('book-tide/chapters/ch-1.html'), '<p>On the train.</p>');
  assert.equal(await server.text('book-tide/notes.html'), 'train notes');
  assert.deepEqual(await server.json('book-tide/stickies.json'), [{ id: 's1' }]);
  assert.deepEqual(await unsaved(server), []);
});

test('with the server out of reach a list is taken as saved once this browser holds it, and refused when it cannot', async (t) => {
  quiet(t);
  const server = await testServer(t);
  await book(server, 'book-tide');
  const storage = memoryStorage();
  const page = open(server, { storage });
  const library = await page.neo.readLibrary();
  const meta = (await page.neo.readBookMeta('book-tide'))!;
  page.net.down();
  library.authorName = 'Wren Ashby';
  assert.equal(await page.neo.writeLibrary(library), true);
  meta.subtitle = 'written on the train';
  const stamp = await page.neo.writeBookMeta('book-tide', meta, ['ch-1', 'ch-2']);
  assert.equal(stamp, meta.modified);
  storage.full = true;
  await assert.rejects(page.neo.writeJSON('book-tide', 'darlings', [{ id: 'd1' }]), { name: 'SyncOffline' });
  storage.full = false;
  page.net.up();
  await open(server, { storage, session: 'two' }).neo.readLibrary();
  assert.equal((await server.json('library.json')).authorName, 'Wren Ashby');
  assert.equal((await server.json('book-tide/book.json')).subtitle, 'written on the train');
});

test('a page of notes or a list is absent only when the server says so', async (t) => {
  quiet(t);
  const server = await testServer(t);
  await book(server, 'book-tide');
  const page = open(server);
  assert.equal(await page.neo.readAux('book-tide', 'outline'), null);
  assert.deepEqual(await page.neo.readJSON('book-tide', 'darlings', ['fallback']), ['fallback']);
  await server.put('book-tide/darlings.json', '[{');
  await assert.rejects(page.neo.readJSON('book-tide', 'darlings', []), /\[store:unreadable\]/);
  page.net.down();
  await assert.rejects(page.neo.readAux('book-tide', 'outline'), /\[store:unreadable\]/);
  await assert.rejects(page.neo.readJSON('book-tide', 'other', []), /\[store:unreadable\]/);
});

test('a book list save hands back a chapter added elsewhere, then keeps both changes', async (t) => {
  const server = await testServer(t);
  await book(server, 'book-tide', 1);
  const { neo } = open(server);
  const meta = (await neo.readBookMeta('book-tide'))!;
  const taken = { key: 'window-1', text: JSON.stringify(meta) };
  await server.put('book-tide/book.json', JSON.stringify({ ...meta, chapterOrder: ['ch-1', 'ch-desk'], subtitle: 'from the desk' }));
  meta.title = 'Renamed here';
  const was = meta.modified;
  assert.deepEqual(await neo.writeBookMeta('book-tide', meta, ['ch-1'], taken), { unseen: ['ch-desk'] });
  assert.equal(meta.modified, was);
  meta.chapterOrder = ['ch-1', 'ch-desk'];
  const stamp = await neo.writeBookMeta('book-tide', meta, ['ch-1', 'ch-desk'], taken);
  assert.equal(stamp, meta.modified);
  assert.notEqual(stamp, was);
  const held = await server.json('book-tide/book.json');
  assert.deepEqual([held.title, held.subtitle, held.chapterOrder, held.modified], ['Renamed here', 'from the desk', ['ch-1', 'ch-desk'], stamp]);
});

test('a copy of a book holds every file but spare copies, under its own id, its list written last', async (t) => {
  const server = await testServer(t);
  await book(server, 'book-tide');
  await server.put('book-tide/notes.html.bak', 'old');
  await server.put('book-tide/notes.html.bak2', 'older');
  await server.put('book-tide/snapshots/s1/ch-1.html', '<p>then</p>');
  const page = open(server);
  const copy = await page.neo.duplicateBook('book-tide', 'Tide again');
  assert.equal(copy.title, 'Tide again');
  assert.notEqual(copy.id, 'book-tide');
  assert.deepEqual((await server.paths()).filter((p) => p.startsWith(`${copy.id}/`)), ['book.json', 'chapters/ch-1.html', 'chapters/ch-2.html', 'notes.html', 'snapshots/s1/ch-1.html'].map((f) => `${copy.id}/${f}`));
  assert.equal(page.net.seen.filter((line) => line.startsWith('PUT')).at(-1), `PUT /v1/files/${copy.id}/book.json`);
  assert.equal((await server.json(`${copy.id}/book.json`)).id, copy.id);
});

test('a copy that cannot be finished leaves no half book behind', async (t) => {
  quiet(t);
  const server = await testServer(t);
  await book(server, 'book-tide');
  const before = await server.paths();
  const page = open(server);
  let puts = 0;
  // nor does it go when it is sent once more
  for (const nth of [3, 4]) page.net.before((method) => method === 'PUT' && (nth === 3 ? (puts += 1) : puts) === 3, async () => { throw new TypeError('gone'); });
  await assert.rejects(page.neo.duplicateBook('book-tide', 'Half'), { name: 'SyncOffline' });
  assert.deepEqual(await server.paths(), before);
});

test('a deleted book moves to Deleted Books with its list last, and a delete cut short finishes there', async (t) => {
  quiet(t);
  const server = await testServer(t);
  await book(server, 'book-tide');
  // changed since the list was, so the server names them after it and only the rule moves it last
  for (const p of ['chapters/ch-1.html', 'chapters/ch-2.html', 'notes.html']) await server.put(`book-tide/${p}`, `<p>Later ${p}.</p>`);
  const files = (await server.paths()).map((p) => p.replace('book-tide/', 'Deleted Books/book-tide/'));
  const page = open(server);
  let moves = 0;
  for (const nth of [3, 4]) page.net.before((method) => method === 'POST' && (nth === 3 ? (moves += 1) : moves) === 3, async () => { throw new TypeError('gone'); });
  assert.equal(await page.neo.deleteBook('book-tide', 'Tide'), false);
  assert.ok((await server.paths()).includes('book-tide/book.json'), 'still on the shelf');
  assert.equal(page.notices.length, 1);
  assert.equal(await page.neo.deleteBook('book-tide', 'Tide'), true);
  assert.deepEqual(await server.paths(), files);
});

test('a second book of a deleted name is filed beside the first, never over it', async (t) => {
  const server = await testServer(t);
  await book(server, 'book-tide', 1);
  const { neo } = open(server);
  assert.equal(await neo.deleteBook('book-tide'), true);
  await book(server, 'book-tide', 1);
  await server.put('book-tide/chapters/ch-1.html', '<p>The second one.</p>');
  assert.equal(await neo.deleteBook('book-tide'), true);
  assert.equal(await server.text('Deleted Books/book-tide/chapters/ch-1.html'), '<p>Words of book-tide ch-1.</p>');
  assert.equal(await server.text('Deleted Books/book-tide-2/chapters/ch-1.html'), '<p>The second one.</p>');
  assert.deepEqual((await server.paths()).filter((p) => p.startsWith('book-tide/')), []);
});

test('a snapshot file is written once, listed, read and removed with its folder', async (t) => {
  quiet(t);
  const server = await testServer(t);
  await book(server, 'book-tide');
  const page = open(server);
  assert.equal(await page.neo.snapshotWrite('book-tide', '20260101T0000Z-k-1-2-abc', 'ch-1.html', '<p>then</p>'), true);
  assert.equal(await page.neo.snapshotWrite('book-tide', '20260101T0000Z-k-1-2-abc', 'ch-1.html', '<p>now</p>'), false);
  await page.neo.snapshotWrite('book-tide', '20260101T0000Z-k-1-2-abc', 'snapshot.json', '{}');
  assert.equal(await open(server, { session: 'two' }).neo.snapshotWrite('book-tide', '20260101T0000Z-k-1-2-abc', 'ch-1.html', 'x'), false);
  assert.deepEqual(await page.neo.snapshotList('book-tide'), [{ name: '20260101T0000Z-k-1-2-abc', files: ['ch-1.html', 'snapshot.json'] }]);
  assert.equal(await page.neo.snapshotRead('book-tide', '20260101T0000Z-k-1-2-abc', 'ch-1.html'), '<p>then</p>');
  await assert.rejects(page.neo.snapshotRead('book-tide', '20260101T0000Z-k-1-2-abc', 'ch-2.html'), /\[store:not_found\]/);
  await assert.rejects(page.neo.snapshotRead('book-tide', '../x', 'ch-1.html'), /\[store:bad_name\]/);
  assert.equal(await page.neo.snapshotRemove('book-tide', '20260101T0000Z-k-1-2-abc'), true);
  assert.deepEqual(await page.neo.snapshotList('book-tide'), []);
  page.net.down();
  await assert.rejects(page.neo.snapshotList('book-tide'), { name: 'SyncOffline' });
});

test('a cover of any size reads as base64 with its kind, and anything else is no cover', async (t) => {
  quiet(t);
  const server = await testServer(t);
  await book(server, 'book-tide');
  const picture = Buffer.from(Array.from({ length: 400_000 }, (_, i) => (i * 7 + 3) % 256));
  const got = await server.client.put('book-tide/cover-1700000000000.png', picture, { 'If-None-Match': '*' });
  assert.equal(got.status, 200);
  const { neo } = open(server);
  assert.deepEqual(await neo.readCover('book-tide', 'cover-1700000000000.png'), { base64: picture.toString('base64'), mime: 'image/png', ext: 'png' });
  assert.equal(await neo.readCover('book-tide', 'cover-9.png'), null);
  assert.equal(await neo.readCover('book-tide', 'notes.html'), null);
});

test('a name that could leave the book is refused', async (t) => {
  const server = await testServer(t);
  const { neo } = open(server);
  await assert.rejects(neo.readChapter('..', 'ch-1'), /\[store:bad_name\]/);
  await assert.rejects(neo.writeChapter('book-tide', '../library', 'x'), /\[store:bad_name\]/);
  await assert.rejects(neo.writeJSON('book-tide', 'a/b', []), /\[store:bad_name\]/);
  await assert.rejects(neo.writeAux('book-tide', '', 'x'), /\[store:bad_name\]/);
  assert.throws(() => neo.keepUnsaved('..', 'ch-1', 'x'), /\[store:bad_name\]/);
  assert.deepEqual(await server.paths(), []);
});
