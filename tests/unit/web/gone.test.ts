// What becomes of words typed into a chapter or a book that another device has deleted: the place is
// never made again, and what only this page held is in Unsaved/ with a notice that says so.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebStore } from '../../../src/web/store.ts';
import { load, memoryStorage, testServer, type TestServer } from './store-support.ts';

const BOOK = 'book-tide';
const CH = `${BOOK}/chapters/c1.html`;
const list = (chapterOrder: string[], more = {}) => JSON.stringify({ id: BOOK, title: 'Tide', author: 'A. Writer', chapterOrder, ...more });

function open(server: TestServer, options: Parameters<typeof load>[1] = {}) {
  const page = load(server, options);
  const neo = createWebStore({ files: page.files, writes: page.writes, t: (text) => text, freshFor: 0, notify: (n) => page.notices.push(n) });
  return { ...page, neo };
}
async function shelf(t: Parameters<typeof testServer>[0]): Promise<TestServer> {
  const server = await testServer(t);
  await server.put('library.json', JSON.stringify({ firstRunDone: true, shelves: [{ id: 's', name: 'S', bookIds: [BOOK] }] }));
  await server.put(CH, '<p>One.</p>');
  await server.put(`${BOOK}/chapters/c2.html`, '<p>Two.</p>');
  await server.put(`${BOOK}/notes.html`, 'notes');
  await server.put(`${BOOK}/darlings.json`, '[{"id":"d1"}]');
  await server.put(`${BOOK}/book.json`, list(['c1', 'c2']));
  return server;
}
const quiet = (t: { mock: { method(o: object, m: string, f: () => void): unknown } }) => {
  for (const level of ['warn', 'error', 'debug'] as const) t.mock.method(console, level, () => {});
};
const under = async (server: TestServer, prefix: string) => {
  const names = (await server.paths()).filter((p) => p.startsWith(prefix));
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await server.text(name)] as const)));
};
/** The chapter goes from the list and the disk, as the desktop's delete does it. */
async function deleteChapter(server: TestServer): Promise<void> {
  await server.put(`${BOOK}/book.json`, list(['c2'], { removedChapters: ['c1'] }));
  await server.remove(CH);
}
const deleteBook = async (server: TestServer) => assert.equal(await open(server, { session: 'desk' }).neo.deleteBook(BOOK), true);
const BIN = `Deleted Books/${BOOK}`;

for (const looked of [false, true]) {
  const seen = looked ? 'that this page has seen' : 'unseen by this page';
  test(`words typed on in a chapter deleted elsewhere, ${seen}, are kept in one file with one notice`, (t) => typedOn(t, looked));
}
async function typedOn(t: Parameters<typeof testServer>[0], looked: boolean): Promise<void> {
  const server = await shelf(t);
  const page = open(server);
  await page.neo.readBookMeta(BOOK);
  let was = await page.neo.readChapter(BOOK, 'c1');
  await deleteChapter(server);
  if (looked) await page.neo.refreshBook!();
  for (const more of ['<p>NEW</p>', '<p>NEWER</p>', '<p>NEWEST</p>']) {
    assert.equal(await page.neo.writeChapter(BOOK, 'c1', was + more, was), true);
    was += more;
  }
  assert.equal(await server.text(CH), null);
  const kept = await under(server, 'Unsaved/');
  assert.deepEqual(Object.values(kept), ['<p>One.</p><p>NEW</p><p>NEWER</p><p>NEWEST</p>']);
  assert.match(Object.keys(kept)[0]!, /^Unsaved\/book-tide-c1-[-0-9TZ]+\.html$/);
  assert.deepEqual(page.notices, [{ kind: 'chapter-gone', path: CH, file: Object.keys(kept)[0], name: 'Tide' }]);
  assert.deepEqual(page.unsent.list(), []);
  assert.deepEqual((await server.json(`${BOOK}/book.json`)).chapterOrder, ['c2']);
}

test('a copy kept of a deleted chapter that someone has changed since is not written over', async (t) => {
  const server = await shelf(t);
  const page = open(server);
  await page.neo.readChapter(BOOK, 'c1');
  await deleteChapter(server);
  await page.neo.writeChapter(BOOK, 'c1', '<p>One. Two.</p>', '<p>One.</p>');
  const [first] = Object.keys(await under(server, 'Unsaved/'));
  await server.put(first!, '<p>Rescued, and edited.</p>');
  await page.neo.writeChapter(BOOK, 'c1', '<p>One. Two. Three.</p>', '<p>One. Two.</p>');
  assert.deepEqual(Object.values(await under(server, 'Unsaved/')).sort(), ['<p>One. Two. Three.</p>', '<p>Rescued, and edited.</p>']);
});

test('a copy whose last answer was lost is still this page\'s to bring up to date', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = open(server);
  await page.neo.readChapter(BOOK, 'c1');
  await deleteChapter(server);
  await page.neo.writeChapter(BOOK, 'c1', '<p>One. a</p>', '<p>One.</p>');
  page.net.loseAnswer((method) => method === 'PUT');
  await assert.rejects(page.neo.writeChapter(BOOK, 'c1', '<p>One. a b</p>', '<p>One. a</p>') as Promise<unknown>);
  assert.equal(await page.neo.writeChapter(BOOK, 'c1', '<p>One. a b c</p>', '<p>One. a</p>'), true);
  assert.deepEqual(Object.values(await under(server, 'Unsaved/')), ['<p>One. a b c</p>']);
});

test('a chapter that is new, or put back by an undo, is saved where it belongs', async (t) => {
  const server = await shelf(t);
  const page = open(server);
  const was = await page.neo.readChapter(BOOK, 'c1');
  assert.equal(await page.neo.writeChapter(BOOK, 'c9', '<p>New.</p>'), true);
  assert.equal(await page.neo.writeChapter(BOOK, 'c9', '<p>New. More.</p>', '<p>New.</p>'), true);
  await server.put(`${BOOK}/book.json`, list(['c2']));
  await page.neo.deleteChapter(BOOK, 'c1', [was]);
  // leaving at once: the server does not hold these words any more
  assert.deepEqual(page.neo.keepUnsaved!(BOOK, 'c1', was), { file: 'this browser' });
  assert.equal(await page.neo.writeChapter(BOOK, 'c1', was, ''), true);
  assert.equal(await server.text(CH), was);
  assert.equal(await server.text(`${BOOK}/chapters/c9.html`), '<p>New. More.</p>');
  // a file that is only missing, its chapter still in the list, is made again
  await server.put(`${BOOK}/book.json`, list(['c1', 'c2']));
  await server.remove(CH);
  assert.equal(await page.neo.writeChapter(BOOK, 'c1', '<p>One more.</p>', was), true);
  assert.equal(await server.text(CH), '<p>One more.</p>');
  assert.deepEqual([page.notices, await under(server, 'Unsaved/')], [[], {}]);
});

test('no save of any kind brings a deleted book back, and what only this page held is kept with one notice', async (t) => {
  const server = await shelf(t);
  const page = open(server);
  const library = await page.neo.readLibrary();
  const meta = (await page.neo.readBookMeta(BOOK))!;
  await page.neo.readChapter(BOOK, 'c1');
  await page.neo.readAux(BOOK, 'notes');
  const darlings = await page.neo.readJSON(BOOK, 'darlings', []);
  await deleteBook(server);
  const bin = await under(server, BIN);
  assert.equal(Object.keys(bin).length, 5);
  // nothing new in these
  await page.neo.writeAux(BOOK, 'notes', 'notes', 'notes');
  await page.neo.writeJSON(BOOK, 'darlings', darlings);
  meta.lastPosition = { chapterId: 'c1' };
  assert.equal(typeof await page.neo.writeBookMeta(BOOK, meta, ['c1', 'c2']), 'string');
  assert.equal(await page.neo.writeChapter(BOOK, 'c1', '<p>One.</p>', '<p>One.</p>'), true);
  assert.deepEqual([await under(server, 'Unsaved/'), page.notices], [{}, []]);
  // and something new in each
  for (const [was, now] of [['<p>One.</p>', '<p>One. a</p>'], ['<p>One. a</p>', '<p>One. a b</p>']]) assert.equal(await page.neo.writeChapter(BOOK, 'c1', now!, was), true);
  assert.equal(await page.neo.writeChapter(BOOK, 'c3', '<p>A new chapter.</p>'), true);
  assert.equal(await page.neo.writeAux(BOOK, 'notes', 'notes and more', 'notes'), true);
  await page.neo.writeJSON(BOOK, 'darlings', [{ id: 'd2' }, ...darlings]);
  meta.subtitle = 'a new one';
  await page.neo.writeBookMeta(BOOK, meta, ['c1', 'c2']);
  await assert.rejects(page.neo.snapshotWrite(BOOK, '20260101T000000Z-d-1-2-abc', 'c1.html', '<p>One.</p>'), /\[store:not_found\]/);
  await page.neo.writeLibrary(library);
  assert.deepEqual(await under(server, `${BOOK}/`), {});
  assert.deepEqual(await under(server, BIN), bin);
  const kept = Object.entries(await under(server, 'Unsaved/')).map(([name, words]) => [name.replace(/-\d{4}-.*Z/, ''), words]);
  assert.deepEqual(kept.map(([name]) => name), ['book', 'c1', 'c3', 'darlings', 'notes'].map((n) => `Unsaved/book-tide-${n}.${n === 'book' || n === 'darlings' ? 'json' : 'html'}`));
  assert.deepEqual([kept[1]![1], kept[2]![1], kept[4]![1]], ['<p>One. a b</p>', '<p>A new chapter.</p>', 'notes and more']);
  assert.deepEqual(JSON.parse(kept[3]![1]!), [{ id: 'd2' }, { id: 'd1' }]);
  assert.deepEqual(page.notices, [{ kind: 'book-gone', path: CH, file: 'Unsaved/book-tide-', name: 'Tide' }]);
  assert.deepEqual(page.unsent.list(), []);
});

test('a chapter made just as the last of its book is moved away does not stay where nobody would look', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = open(server);
  await page.neo.readBookMeta(BOOK);
  page.net.before((method, path) => method === 'PUT' && path.endsWith('/c3.html'), () => deleteBook(server));
  assert.equal(await page.neo.writeChapter(BOOK, 'c3', '<p>Only here.</p>'), true);
  assert.deepEqual(await under(server, `${BOOK}/`), {});
  assert.deepEqual(Object.values(await under(server, 'Unsaved/')), ['<p>Only here.</p>']);
});

test('waiting words say what became of their chapter, and only what is known of it', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  const page = open(server, { storage });
  await page.neo.readBookMeta(BOOK);
  await page.neo.readChapter(BOOK, 'c1');
  page.net.down();
  await assert.rejects(page.neo.writeChapter(BOOK, 'c1', '<p>One. a</p>', '<p>One.</p>') as Promise<unknown>);
  await assert.rejects(page.neo.writeChapter(BOOK, 'c9', '<p>In no list yet.</p>') as Promise<unknown>);
  await deleteChapter(server);
  const later = open(server, { storage, session: 'two' });
  await later.neo.readLibrary();
  const [gone, new9] = Object.keys(await under(server, 'Unsaved/'));
  assert.deepEqual(later.notices, [
    { kind: 'chapter-gone', path: CH, file: gone, name: 'Tide' },
    { kind: 'parked', path: `${BOOK}/chapters/c9.html`, file: new9 },
  ]);
  assert.deepEqual(later.unsent.list(), []);
});
