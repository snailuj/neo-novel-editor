// What becomes of words typed into a chapter or a book that another device has deleted: the place is
// never made again, and what only this page held is in Unsaved/ with a notice that says so.
import assert from 'node:assert/strict';
import test from 'node:test';
import { blobId } from '../../../src/store/sync/blob.ts';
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

test('words that do not go on from a copy kept of a deleted chapter get a file of their own', async (t) => {
  const server = await shelf(t);
  const page = open(server);
  await page.neo.readBookMeta(BOOK);
  await page.neo.readChapter(BOOK, 'c1');
  await deleteBook(server);
  await page.neo.writeChapter(BOOK, 'c1', '<p>One. a</p>', '<p>One.</p>');
  await page.neo.writeChapter(BOOK, 'c1', '<p>One. a b</p>', '<p>One. a</p>');
  assert.deepEqual(Object.values(await under(server, 'Unsaved/')), ['<p>One. a b</p>']);
  await page.neo.writeChapter(BOOK, 'c1', '<p>An old snapshot.</p>', '<p>One.</p>');
  assert.deepEqual(Object.values(await under(server, 'Unsaved/')).sort(), ['<p>An old snapshot.</p>', '<p>One. a b</p>']);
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

test('words saved into a chapter whose list has let go of it, its file still there, are put where they can be seen', async (t) => {
  const server = await shelf(t);
  const page = open(server);
  await page.neo.readBookMeta(BOOK);
  await page.neo.readChapter(BOOK, 'c1');
  assert.equal(await page.neo.writeChapter(BOOK, 'c1', '<p>One. a</p>', '<p>One.</p>'), true);
  const looks = () => page.net.seen.filter((line) => line === 'GET /v1/changes').length;
  const before = looks();
  assert.equal(await page.neo.writeChapter(BOOK, 'c1', '<p>One. a b</p>', '<p>One. a</p>'), true);
  assert.equal(looks(), before, 'with nobody else at work a save asks nothing more');
  await server.put(`${BOOK}/book.json`, list(['c2'], { removedChapters: ['c1'] }));
  assert.equal(await page.neo.writeChapter(BOOK, 'c1', '<p>One. a b c</p>', '<p>One. a b</p>'), true);
  assert.deepEqual(Object.values(await under(server, 'Unsaved/')), ['<p>One. a b c</p>']);
  assert.equal(await server.text(CH), null);
  assert.deepEqual(page.notices.map((n) => n.kind), ['chapter-gone']);
});

test('words saved into a chapter the page has seen leave the list, its file left by a delete cut short, are put where they can be seen', async (t) => {
  const server = await shelf(t);
  const page = open(server);
  await page.neo.readChapter(BOOK, 'c1');
  await server.put(`${BOOK}/book.json`, list(['c2'], { removedChapters: ['c1'] }));
  await page.neo.readBookMeta(BOOK);
  assert.equal(await page.neo.writeChapter(BOOK, 'c1', '<p>One. a</p>', '<p>One.</p>'), true);
  assert.deepEqual(Object.values(await under(server, 'Unsaved/')), ['<p>One. a</p>']);
  assert.equal(await server.text(CH), '<p>One.</p>', 'the words were never put where nobody looks');
});

test('an undo that puts back a chapter this page deleted writes its file before the list names it', async (t) => {
  for (const cutShort of [false, true]) {
    const server = await shelf(t);
    const page = open(server);
    await page.neo.readChapter(BOOK, 'c1');
    const meta = (await page.neo.readBookMeta(BOOK))!;
    await page.neo.writeBookMeta(BOOK, { ...meta, chapterOrder: ['c2'], removedChapters: ['c1'] }, ['c1', 'c2']);
    if (!cutShort) await page.neo.deleteChapter(BOOK, 'c1', ['<p>One.</p>']);
    assert.equal(await page.neo.writeChapter(BOOK, 'c1', '<p>One. a</p>', cutShort ? '<p>One.</p>' : ''), true);
    assert.equal(await server.text(CH), '<p>One. a</p>', `cut short: ${cutShort}`);
    assert.equal(page.notices.length, 0);
    // once it is back, another device's delete of it counts again
    await page.neo.writeBookMeta(BOOK, { ...meta, chapterOrder: ['c1', 'c2'] }, ['c2']);
    await server.put(`${BOOK}/book.json`, list(['c2'], { removedChapters: ['c1'] }));
    await page.neo.readBookMeta(BOOK);
    await page.neo.writeChapter(BOOK, 'c1', '<p>One. a b</p>', '<p>One. a</p>');
    assert.deepEqual(page.notices.map((n) => n.kind), ['chapter-gone']);
  }
});

test('a chapter deleted out of reach of the server goes when it is back, and words another device put in it since are kept', async (t) => {
  quiet(t);
  for (const { theirs, kept } of [{ theirs: '<p>One. Theirs.</p>', kept: ['<p>One. Theirs.</p>'] }, { theirs: null, kept: [] }]) {
    const server = await shelf(t);
    const storage = memoryStorage();
    const page = open(server, { storage, session: 'one' });
    await page.neo.readChapter(BOOK, 'c1');
    const meta = (await page.neo.readBookMeta(BOOK))!;
    page.net.down();
    await page.neo.writeBookMeta(BOOK, { ...meta, chapterOrder: ['c2'], removedChapters: ['c1'] }, ['c1', 'c2']);
    await assert.rejects(page.neo.deleteChapter(BOOK, 'c1', ['<p>One.</p>']), { name: 'SyncOffline' });
    await page.writes.resend();
    assert.equal(page.unsent.list().some((entry) => entry.kind === 'gone'), true, 'the delete is not forgotten');
    if (theirs) await server.put(CH, theirs);
    // the page is closed, and another load finishes it
    const next = open(server, { storage, session: 'two' });
    await next.writes.resend();
    assert.equal(await server.text(CH), null);
    assert.deepEqual(Object.values(await under(server, 'Unsaved/')), kept);
    assert.deepEqual(next.notices.map((n) => n.kind), kept.map(() => 'kept'));
    assert.deepEqual(next.unsent.list(), []);
  }
});

test('a chapter deleted before the server has its list goes again with the list, if another device has written in it', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = open(server);
  await page.neo.readChapter(BOOK, 'c1');
  const meta = (await page.neo.readBookMeta(BOOK))!;
  // the list does not get through, and the delete does
  page.net.before((method, path) => method === 'PUT' && path.endsWith('book.json'), async () => { throw new TypeError('fetch failed'); });
  await page.neo.writeBookMeta(BOOK, { ...meta, chapterOrder: ['c2'], removedChapters: ['c1'] }, ['c1', 'c2']);
  assert.equal(await page.neo.deleteChapter(BOOK, 'c1', ['<p>One.</p>']), true);
  await server.put(CH, '<p>Theirs.</p>');
  await page.writes.resend();
  assert.deepEqual((await server.json(`${BOOK}/book.json`)).chapterOrder, ['c2']);
  assert.equal(await server.text(CH), null);
  assert.deepEqual(Object.values(await under(server, 'Unsaved/')), ['<p>Theirs.</p>']);
  assert.deepEqual(page.unsent.list(), []);
});

test('a chapter that a delete of its book missed is kept by the page that has it, though it holds nothing new', async (t) => {
  for (const missed of [true, false]) {
    const server = await shelf(t);
    const page = open(server);
    const text = await page.neo.readChapter(BOOK, 'c1');
    await server.put(`Deleted Books/${BOOK}/book.json`, list(['c2']));
    if (!missed) { await server.put(`Deleted Books/${CH}`, text); await server.remove(CH); }
    await server.remove(`${BOOK}/book.json`);
    await page.neo.readBookMeta(BOOK);
    await page.neo.writeChapter(BOOK, 'c1', text, text);
    assert.deepEqual(Object.values(await under(server, 'Unsaved/')), missed ? [text] : []);
    assert.deepEqual(page.notices.map((n) => n.kind), missed ? ['book-gone'] : []);
  }
});

const cutShort = { v: 1, kind: 'gone', path: `${CH}!gone`, words: JSON.stringify([blobId(new TextEncoder().encode('<p>One.</p>'))]), base: null, at: 1, by: 'gone', n: 1, sent: [] };

test('a delete finished later gives back a chapter that was put back in the same moment, and nothing else', async (t) => {
  quiet(t);
  for (const { back, offline } of [{ back: true, offline: false }, { back: true, offline: true }, { back: false, offline: true }]) {
    const server = await shelf(t);
    const storage = memoryStorage();
    storage.setItem(`neo-unsent:${CH}!gone#gone.1`, JSON.stringify(cutShort));
    await server.put(`${BOOK}/book.json`, list(['c2'], { removedChapters: ['c1'] }));
    const page = open(server, { storage });
    page.net.before((method) => method === 'DELETE', async () => {
      if (back) await server.put(`${BOOK}/book.json`, list(['c1', 'c2']));
      // the line drops between the delete and the look at the list
      if (offline) page.net.before((method, path) => method === 'GET' && path.endsWith('/book.json'), async () => { throw new TypeError('cut'); });
    });
    await page.writes.resend();
    if (offline) assert.equal(await server.text(CH), null);
    await open(server, { storage, session: 'two' }).writes.resend();
    assert.equal(await server.text(CH), back ? '<p>One.</p>' : null);
    assert.deepEqual([await under(server, 'Unsaved/'), page.notices, storage.length], [{}, [], 0]);
  }
});

test('a delete made here gives back a chapter another device put back in the same moment', async (t) => {
  const server = await shelf(t);
  const page = open(server);
  await page.neo.readChapter(BOOK, 'c1');
  const meta = (await page.neo.readBookMeta(BOOK))!;
  await page.neo.writeBookMeta(BOOK, { ...meta, chapterOrder: ['c2'], removedChapters: ['c1'] }, ['c1', 'c2']);
  page.net.before((method) => method === 'DELETE', () => server.put(`${BOOK}/book.json`, list(['c1', 'c2'])));
  await page.neo.deleteChapter(BOOK, 'c1', ['<p>One.</p>']);
  assert.equal(await server.text(CH), '<p>One.</p>');
  assert.deepEqual(page.unsent.list(), []);
});

test('a chapter put back here is not taken again by a delete that an earlier load left unfinished', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  await server.put(`${BOOK}/book.json`, list(['c2'], { removedChapters: ['c1'] }));
  const page = open(server, { storage });
  await page.neo.readBookMeta(BOOK);
  storage.setItem(`neo-unsent:${CH}!gone#gone.1`, JSON.stringify(cutShort));
  assert.equal(await page.neo.writeChapter(BOOK, 'c1', '<p>One.</p>'), true);
  await page.writes.resend(); // the timer's, before the list is saved
  assert.equal(await server.text(CH), '<p>One.</p>');
});

test('a delete taken back out of reach of the server, by a page that then dies, leaves no file where nobody looks', async (t) => {
  quiet(t);
  for (const theirs of ['<p>One.</p>', '<p>One. Theirs.</p>']) {
    const server = await shelf(t);
    const storage = memoryStorage();
    const page = open(server, { storage, session: 'one' });
    await page.neo.readChapter(BOOK, 'c1');
    const meta = (await page.neo.readBookMeta(BOOK))!;
    page.net.down();
    await page.neo.writeBookMeta(BOOK, { ...meta, chapterOrder: ['c2'], removedChapters: ['c1'] }, ['c1', 'c2']);
    await assert.rejects(page.neo.deleteChapter(BOOK, 'c1', ['<p>One.</p>']), { name: 'SyncOffline' });
    await assert.rejects(page.neo.writeChapter(BOOK, 'c1', '<p>One.</p>', '') as Promise<unknown>, { name: 'SyncOffline' });
    // dead before its list could name the chapter again
    if (theirs !== '<p>One.</p>') await server.put(CH, theirs);
    await open(server, { storage, session: 'two' }).writes.resend();
    assert.deepEqual((await server.json(`${BOOK}/book.json`)).chapterOrder, ['c2']);
    assert.equal(await server.text(CH), null);
    assert.deepEqual([...new Set(Object.values(await under(server, 'Unsaved/')))].sort(), [...new Set(['<p>One.</p>', theirs])].sort());
  }
});

test('a chapter put back and saved, by a page that dies before the list names it, is not deleted without a copy', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  const page = open(server, { storage, session: 'one' });
  await page.neo.readChapter(BOOK, 'c1');
  const meta = (await page.neo.readBookMeta(BOOK))!;
  await page.neo.writeBookMeta(BOOK, { ...meta, chapterOrder: ['c2'], removedChapters: ['c1'] }, ['c1', 'c2']);
  page.net.before((method) => method === 'DELETE', async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(page.neo.deleteChapter(BOOK, 'c1', ['<p>One.</p>']), { name: 'SyncOffline' });
  assert.equal(await page.neo.writeChapter(BOOK, 'c1', '<p>One.</p>', ''), true);
  assert.equal(await server.text(CH), '<p>One.</p>');
  await open(server, { storage, session: 'two' }).writes.resend();
  assert.equal(await server.text(CH), null);
  assert.deepEqual(Object.values(await under(server, 'Unsaved/')), ['<p>One.</p>']);
});

test('a tab that has not heard of a delete does not make another forget it', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  const [one, two] = ['one', 'two'].map((session) => open(server, { storage, session }));
  for (const page of [one, two]) { page.unsent.beat(); await page.neo.readBookMeta(BOOK); await page.neo.readChapter(BOOK, 'c1'); }
  one.net.down();
  await assert.rejects(one.neo.deleteChapter(BOOK, 'c1', ['<p>One.</p>']), { name: 'SyncOffline' });
  await two.neo.writeBookMeta(BOOK, JSON.parse(list(['c1', 'c2', 'c3'])), ['c1', 'c2']);
  await assert.doesNotReject(two.neo.writeChapter(BOOK, 'c1', '<p>One. a</p>', '<p>One.</p>'));
  assert.deepEqual(one.unsent.list().map((entry) => entry.kind), ['gone']);
});

test('a chapter still to be deleted is not said to be words that wait', async (t) => {
  quiet(t);
  const page = open(await shelf(t));
  await page.neo.readChapter(BOOK, 'c1');
  page.net.down();
  await assert.rejects(page.neo.deleteChapter(BOOK, 'c1', ['<p>One.</p>']), { name: 'SyncOffline' });
  assert.equal(page.unsent.list().length, 1);
  assert.deepEqual(page.writes.waits(), { since: null, unstored: false, refused: [] });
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

test('a deleted chapter put back from an old snapshot does not take the place of words that were waiting for it', async (t) => {
  quiet(t);
  const old = '<p>One.</p>';
  const waiting = `${old}<p>Typed as the book was closed.</p>`;
  for (const [listFirst, sentBefore] of [[false, false], [false, true], [true, false], [true, true]] as const) {
    const which = `list first: ${listFirst}, waiting words sent before: ${sentBefore}`;
    const server = await shelf(t);
    const page = open(server, { putBack: () => true });
    await page.neo.readChapter(BOOK, 'c1');
    await deleteChapter(server);
    const theirs = (await page.neo.readBookMeta(BOOK))!;
    page.net.down();
    page.neo.keepUnsaved!(BOOK, 'c1', waiting);
    if (sentBefore) {
      page.net.up();
      await page.writes.resend();
      page.net.down();
    }
    const relist = () => page.neo.writeBookMeta(BOOK, { ...theirs, chapterOrder: ['c1', 'c2'], removedChapters: [] }, ['c2']);
    if (listFirst) await relist();
    // saved twice before the line is back: only what waited before it was put back is not this chapter's own
    for (const [text, was] of [[old, ''], [`${old}<p>b</p>`, old]] as const) {
      await assert.rejects(page.neo.writeChapter(BOOK, 'c1', text, was) as Promise<unknown>, { name: 'SyncOffline' });
    }
    if (!listFirst) await relist();
    page.net.up();
    await page.writes.resend();
    await page.writes.resend();
    assert.equal(await server.text(CH), `${old}<p>b</p>`, which);
    assert.deepEqual(Object.values(await under(server, 'Unsaved/')), [waiting], which);
    assert.deepEqual(page.unsent.list(), [], which);
    assert.equal(page.notices.length, 1, which);
  }
});

test('a delete that another tab forgot, not knowing of the list that was to come, is finished once that list lands', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  const { setItem } = storage;
  // a browser too full for a list, with room for the few letters that say a delete is not finished
  storage.setItem = (key, value) => setItem.call(/book\.json#/.test(key) ? { ...storage, full: true } : storage, key, value);
  const [one, two] = ['one', 'two'].map((session) => open(server, { storage, session })) as [ReturnType<typeof open>, ReturnType<typeof open>];
  for (const page of [one, two]) { await page.neo.readBookMeta(BOOK); await page.neo.readChapter(BOOK, 'c1'); }
  one.net.down();
  await assert.rejects(one.neo.writeBookMeta(BOOK, JSON.parse(list(['c2'], { removedChapters: ['c1'] })), ['c1', 'c2']), { name: 'SyncOffline' });
  await assert.rejects(one.neo.deleteChapter(BOOK, 'c1', ['<p>One.</p>']), { name: 'SyncOffline' });
  assert.equal(await two.neo.writeChapter(BOOK, 'c1', '<p>One. Typed in the other tab.</p>', '<p>One.</p>'), true);
  await two.writes.resend();
  one.net.up();
  await one.writes.resend();
  await one.writes.resend();
  assert.deepEqual((await server.json(`${BOOK}/book.json`)).chapterOrder, ['c2']);
  assert.equal(await server.text(CH), null);
  assert.deepEqual(Object.values(await under(server, 'Unsaved/')), ['<p>One. Typed in the other tab.</p>']);
  assert.deepEqual(one.notices.map(({ kind, path }) => ({ kind, path })), [{ kind: 'kept', path: CH }]);
  assert.deepEqual(one.unsent.list(), []);
});
