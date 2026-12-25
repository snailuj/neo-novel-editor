// Every place in app/ that asks for a chapter to be written, with its calls in its own order: the
// words end in the chapter's file, and the writer is told nothing.
import assert from 'node:assert/strict';
import test from 'node:test';
import { puttingBack, type AppHeld } from '../../../src/web/page.ts';
import { createWebStore } from '../../../src/web/store.ts';
import { load, memoryStorage, testServer, type TestServer } from './store-support.ts';

const BOOK = 'book-tide';
const file = (id: string, book = BOOK) => `${book}/chapters/${id}.html`;
const [ONE, TWO, THREE] = ['<p>One.</p>', '<p>Two.</p>', '<p>Three.</p>'];
const list = (chapterOrder: string[], removedChapters?: string[]) => JSON.stringify({ id: BOOK, title: 'Tide', author: 'A. Writer', chapterOrder, removedChapters });

type T = Parameters<typeof testServer>[0] & { mock: { method(o: object, m: string, f: () => void): unknown } };
async function shelf(t: T, order = ['c1', 'c2', 'c3'], removed?: string[]): Promise<TestServer> {
  for (const level of ['warn', 'error', 'debug'] as const) t.mock.method(console, level, () => {});
  const server = await testServer(t);
  for (const [id, words] of [['c1', ONE], ['c2', TWO], ['c3', THREE]] as const) if (order.includes(id)) await server.put(file(id), words);
  await server.put(`${BOOK}/book.json`, list(order, removed));
  return server;
}

/** A page with the book open, and what app/saving.js holds of it. */
async function open(server: TestServer, options: Parameters<typeof load>[1] = {}) {
  const app = { book: null } as { book: any };
  const page = load(server, { putBack: puttingBack(() => app as unknown as AppHeld), ...options });
  const neo = createWebStore({ files: page.files, writes: page.writes, t: (text) => text, freshFor: 0, notify: (n) => page.notices.push(n) });
  await neo.readLibrary();
  app.book = await neo.readBookMeta(BOOK);
  const disk: Record<string, string | undefined> = {};
  for (const id of app.book.chapterOrder) disk[id] = await neo.readChapter(BOOK, id);
  /** As persistChapter: the disk is told what the page last knew of the file. */
  const persist = async (id: string, words: string) => {
    assert.equal(await neo.writeChapter(BOOK, id, words, disk[id]), true);
    disk[id] = words;
  };
  /** As saveMeta, with noteRemovedChapters. */
  let saved: string[] = [...app.book.chapterOrder];
  const saveMeta = async () => {
    const here = app.book.chapterOrder as string[];
    app.book.removedChapters = [...new Set([...(app.book.removedChapters ?? []), ...saved])].filter((id) => !here.includes(id));
    saved = [...here];
    assert.equal(typeof await neo.writeBookMeta(BOOK, app.book, ['c1', 'c2', 'c3', 'late', ...here]), 'string');
  };
  /** As deleteChapterQuiet. */
  const remove = async (id: string) => {
    app.book.chapterOrder = app.book.chapterOrder.filter((other: string) => other !== id);
    await saveMeta();
    await neo.deleteChapter(BOOK, id, [disk[id]]);
    disk[id] = '';
  };
  /** As refreshFromDisk with nothing unsaved here: the other device's list is taken whole. */
  const refresh = async () => {
    await neo.refreshBook!();
    app.book = await neo.readBookMeta(BOOK);
    saved = [...app.book.chapterOrder];
  };
  const quiet = async (words: Record<string, string>, order: string[]) => {
    for (const [id, text] of Object.entries(words)) assert.equal(await server.text(file(id)), text, id);
    assert.deepEqual((await server.json(`${BOOK}/book.json`)).chapterOrder, order);
    assert.deepEqual([page.notices, (await server.paths()).filter((p) => p.startsWith('Unsaved/')), page.unsent.list()], [[], [], []]);
  };
  return { ...page, neo, app, disk, persist, saveMeta, remove, refresh, quiet };
}

test('a chapter typed in and saved again and again is in its file (saving.js persistChapter)', async (t) => {
  const page = await open(await shelf(t));
  await page.persist('c1', '<p>One. a</p>');
  await page.persist('c1', '<p>One. a b</p>');
  await page.quiet({ c1: '<p>One. a b</p>' }, ['c1', 'c2', 'c3']);
});

test('a chapter another device changed goes again over its words, once they have a chapter of their own (saving.js persistChapter, keepOtherDeviceVersion)', async (t) => {
  for (const left of [false, true]) {
    const server = await shelf(t);
    const page = await open(server);
    await server.put(file('c1'), '<p>Theirs.</p>');
    assert.deepEqual(await page.neo.writeChapter(BOOK, 'c1', '<p>Mine.</p>', ONE), { conflict: '<p>Theirs.</p>' });
    const order = ['c1', 'twin', 'c2', 'c3'];
    // with the book closed since, the twin and the list go straight to the disk
    if (!left) page.app.book.chapterOrder = order;
    assert.equal(await page.neo.writeChapter(BOOK, 'twin', '<p>Theirs.</p>'), true);
    if (left) await page.neo.writeBookMeta(BOOK, { ...(await page.neo.readBookMeta(BOOK))!, chapterOrder: order });
    else await page.saveMeta();
    assert.equal(await page.neo.writeChapter(BOOK, 'c1', '<p>Mine.</p>', '<p>Theirs.</p>'), true);
    await page.quiet({ c1: '<p>Mine.</p>', twin: '<p>Theirs.</p>' }, order);
  }
});

test('a chapter split in two is two files, whichever of its saves and the list comes first (typing.js splitChapterAt, vim.js createChapterAt)', async (t) => {
  for (const listFirst of [false, true]) {
    const page = await open(await shelf(t));
    page.app.book.chapterOrder = ['c1', 'half', 'c2', 'c3'];
    if (listFirst) await page.saveMeta();
    await Promise.all([page.persist('c1', '<p>O</p>'), page.persist('half', '<p>ne.</p>'), ...(listFirst ? [] : [page.saveMeta()])]);
    await page.quiet({ c1: '<p>O</p>', half: '<p>ne.</p>' }, ['c1', 'half', 'c2', 'c3']);
  }
});

test('a deleted chapter put back by an undo is in its file, whoever deleted it (undo.js)', async (t) => {
  for (const by of ['this page', 'an earlier load', 'another device']) {
    const server = await shelf(t);
    const storage = memoryStorage();
    let page = await open(server, { storage, session: 'one' });
    if (by === 'another device') {
      await server.put(`${BOOK}/book.json`, list(['c2', 'c3'], ['c1']));
      await server.remove(file('c1'));
      await page.refresh();
    } else await page.remove('c1');
    if (by === 'an earlier load') page = await open(server, { storage, session: 'two' });
    page.app.book.chapterOrder = ['c1', 'c2', 'c3'];
    await page.persist('c1', ONE);
    await page.saveMeta();
    await page.quiet({ c1: ONE }, ['c1', 'c2', 'c3']);
    await page.persist('c1', '<p>One. And on.</p>');
    await page.quiet({ c1: '<p>One. And on.</p>' }, ['c1', 'c2', 'c3']);
  }
});

test('a deleted chapter restored from a snapshot is in its file, whoever deleted it (saving.js restoreSnapshot)', async (t) => {
  const cases = ['an earlier load', 'another device while the book is open here'].flatMap((by) => [ONE, '<p>One, as it was.</p>'].map((words) => ({ by, words })));
  for (const { by, words } of cases) {
    const server = by === 'an earlier load' ? await shelf(t, ['c2', 'c3'], ['c1']) : await shelf(t);
    const page = await open(server);
    if (by !== 'an earlier load') {
      await server.put(`${BOOK}/book.json`, list(['c2', 'c3'], ['c1']));
      await server.remove(file('c1'));
      await page.refresh();
    }
    page.app.book.chapterOrder.unshift('c1');
    await page.persist('c1', words);
    assert.equal(await server.text(file('c1')), words, `${by}: written before the list names it`);
    await page.saveMeta();
    await page.quiet({ c1: words }, ['c1', 'c2', 'c3']);
  }
});

test('a whole book restored from a snapshot has every chapter in its file, though the list is saved part way through (saving.js restoreSnapshot)', async (t) => {
  for (const listAfter of [1, 3]) {
    const server = await shelf(t);
    const page = await open(server);
    await server.put(`${BOOK}/book.json`, list(['c2', 'late'], ['c1', 'c3']));
    await server.put(file('late'), '<p>Late.</p>');
    for (const id of ['c1', 'c3']) await server.remove(file(id));
    await page.refresh();
    page.app.book.chapterOrder = ['c1', 'c2', 'c3'];
    let saves = 0;
    for (const [id, words] of [['c1', ONE], ['c2', TWO], ['c3', THREE]] as const) {
      await page.persist(id, words);
      saves += 1;
      if (saves === listAfter) await page.saveMeta(); // the timer's own save of the list may come between
    }
    await page.neo.deleteChapter(BOOK, 'late', ['<p>Late.</p>']);
    await page.quiet({ c1: ONE, c2: TWO, c3: THREE }, ['c1', 'c2', 'c3']);
  }
});

test('a restored chapter whose file another device\'s delete then takes is written again once the list names it', async (t) => {
  for (const cut of [false, true]) {
    const server = await shelf(t, ['c1', 'c2', 'c3']);
    await server.put(`${BOOK}/book.json`, list(['c2', 'c3'], ['c1'])); // its file still to go
    const page = await open(server);
    page.app.book.chapterOrder = ['c1', 'c2', 'c3'];
    await page.persist('c1', ONE);
    await server.remove(file('c1'));
    if (cut) page.net.before((method, path) => method === 'PUT' && path.endsWith('/c1.html'), async () => { throw new TypeError('cut'); });
    await page.saveMeta();
    await page.writes.resend();
    await page.quiet({ c1: ONE }, ['c1', 'c2', 'c3']);
  }
});

test('a chapter restored with the server out of reach is in its file once it is back', async (t) => {
  const server = await shelf(t, ['c2', 'c3'], ['c1']);
  const page = await open(server);
  page.net.down();
  page.app.book.chapterOrder = ['c1', 'c2', 'c3'];
  await assert.rejects(page.neo.writeChapter(BOOK, 'c1', ONE) as Promise<unknown>, { name: 'SyncOffline' });
  page.net.up();
  await page.writes.resend();
  assert.equal(await server.text(file('c1')), ONE);
  await page.saveMeta();
  await page.quiet({ c1: ONE }, ['c1', 'c2', 'c3']);
});

test('a page still showing a chapter another device deleted does not put it back by saving it, words changed or not', async (t) => {
  for (const { words, looked } of [ONE, '<p>One. a</p>'].flatMap((text) => [false, true].map((yes) => ({ words: text, looked: yes })))) {
    const server = await shelf(t);
    const page = await open(server);
    await server.put(`${BOOK}/book.json`, list(['c2', 'c3'], ['c1']));
    await server.remove(file('c1'));
    if (looked) await page.neo.readBookMeta(BOOK); // seen by the store, and not taken in by the page
    assert.equal(await page.neo.writeChapter(BOOK, 'c1', words, ONE), true);
    assert.equal(await server.text(file('c1')), null);
    const kept = (await server.paths()).filter((p) => p.startsWith('Unsaved/'));
    assert.deepEqual(await Promise.all(kept.map((p) => server.text(p))), [words], 'words said to be saved are somewhere');
    assert.deepEqual(page.notices.map((n) => n.kind), ['chapter-gone']);
  }
});

for (const [what, first] of [['an imported manuscript (find.js addImportedBooks)', '<p>Imported.</p>'], ['an imported script (screenplay.js importScript)', '<p class="sp-heading">INT. HUT</p>'],
  ['a new script (screenplay.js createScriptOnShelf)', '<p><br></p>'], ['a new page of a bound book (shelf.js createPageBook)', '<p>For Wren.</p>']] as const) {
  test(`${what} has its chapters in their files, written before the list that names them`, async (t) => {
    const server = await shelf(t);
    const page = await open(server);
    const meta = await page.neo.createBook({ title: 'New' }) as { id: string; chapterOrder: string[] };
    for (const id of ['n1', 'n2']) {
      assert.equal(await page.neo.writeChapter(meta.id, id, first), true);
      meta.chapterOrder.push(id);
    }
    await page.neo.writeBookMeta(meta.id, meta as never);
    // and the sheet a page book opens in saves with no word of what it last saw (shelf.js openPageSheet)
    for (const words of ['<p>a</p>', '<p>a b</p>']) assert.equal(await page.neo.writeChapter(meta.id, 'n1', words), true);
    assert.deepEqual([await server.text(file('n1', meta.id)), await server.text(file('n2', meta.id))], ['<p>a b</p>', first]);
    assert.deepEqual((await server.json(`${meta.id}/book.json`)).chapterOrder, ['n1', 'n2']);
    await page.quiet({}, ['c1', 'c2', 'c3']);
  });
}
