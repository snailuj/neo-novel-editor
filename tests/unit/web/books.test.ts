// Making, copying and deleting a whole book on a line that loses answers, with other devices at work.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebStore } from '../../../src/web/store.ts';
import { badDrafts } from '../../support/bad-drafts.ts';
import { load, testServer, type TestServer } from './store-support.ts';

const BOOK = 'book-tide';
const BIN = `Deleted Books/${BOOK}/`;
const list = (...chapterOrder: string[]) => JSON.stringify({ id: BOOK, title: 'Tide', author: 'A. Writer', chapterOrder });

async function open(t: Parameters<typeof testServer>[0], { empty = false, folders = undefined as string[] | undefined } = {}) {
  for (const level of ['warn', 'error', 'debug'] as const) (t as unknown as { mock: { method(o: object, m: string, f: () => void): void } }).mock.method(console, level, () => {});
  const server: TestServer = await testServer(t, { folders });
  if (!empty) {
    for (const ch of ['c1', 'c2']) await server.put(`${BOOK}/chapters/${ch}.html`, `<p>${ch}</p>`);
    await server.put(`${BOOK}/book.json`, list('c1', 'c2'));
  }
  const page = load(server);
  const neo = createWebStore({ files: page.files, writes: page.writes, t: (text) => text, freshFor: 0, notify: (n) => page.notices.push(n) });
  await neo.readLibrary();
  return { ...page, neo, server };
}
const isList = (method: string, path: string) => method === 'PUT' && path.endsWith('/book.json');
const isMove = (_: string, path: string) => path === '/v1/moves';

test('a new book or a copy whose last answer is lost is made once and said to be made', async (t) => {
  const { neo, net, server } = await open(t);
  net.loseAnswer(isList);
  const made = await neo.createBook({ title: 'New' });
  net.loseAnswer(isList);
  const copy = await neo.duplicateBook(BOOK, 'Tide again');
  assert.deepEqual((await neo.listBooks()).map((b) => b.title).sort(), ['New', 'Tide', 'Tide again']);
  assert.deepEqual((await server.json(`${made.id}/book.json`)).title, 'New');
  assert.equal(await neo.readChapter(copy.id as string, 'c1'), '<p>c1</p>');
});

test('a new book asked for again after every answer was lost is the same book', async (t) => {
  const { neo, net } = await open(t, { empty: true });
  net.loseAnswer(isList);
  net.loseAnswer(isList);
  await assert.rejects(neo.createBook({ title: 'New' }), { name: 'SyncOffline' });
  const made = await neo.createBook({ title: 'New' });
  assert.deepEqual((await neo.listBooks()).map((b) => b.id), [made.id]);
  assert.notEqual((await neo.createBook({ title: 'New' })).id, made.id, 'one that was made is not made over');
  assert.equal((await neo.listBooks()).length, 2);
});

test('a copy that failed is off the shelf before any of its chapters go, and is whole while it is still on it', async (t) => {
  const { neo, net, server } = await open(t);
  const before = await server.paths();
  net.loseAnswer(isList);
  net.loseAnswer(isList);
  await assert.rejects(neo.duplicateBook(BOOK, 'Copy'), { name: 'SyncOffline' });
  assert.deepEqual(await server.paths(), before);
  assert.match(net.seen.find((line) => line.startsWith('DELETE'))!, /\/book\.json$/);
  // and when the server is gone before the clearing up
  net.loseAnswer(isList);
  net.before((method, path) => isList(method, path), async () => { net.before(isList, async () => { net.down(); throw new TypeError('gone'); }); });
  await assert.rejects(neo.duplicateBook(BOOK, 'Copy'), { name: 'SyncOffline' });
  net.up();
  const copy = (await neo.listBooks()).find((b) => b.title === 'Copy')!;
  assert.equal(await neo.readChapter(copy.id, 'c2'), '<p>c2</p>');
});

const draft = () => ({
  meta: { title: 'The Salt Ledger', wordGoal: 90000, chapterOrder: ['ch-b', 'ch-a'], chapterTitles: { 'ch-a': 'Low Water' }, chapterKinds: { 'ch-b': 'part' }, wordCount: 4, madeFrom: 'writing/salt.html', hub: 'projects/salt.html' },
  chapters: { 'ch-a': '<p>Nobody came at all.</p>', 'ch-b': '<p>Act the First</p>' },
  stickies: [{ id: 's-1', chapterId: 'ch-a', text: 'the loft', resolved: false }],
});

test('a book made whole is sent chapters first and its list last, and has the files of a new one', async (t) => {
  const { neo, net, server } = await open(t, { empty: true });
  const made = await neo.makeBook(draft());
  assert.match(made.id, /^book-the-salt-ledger-/);
  const puts = net.seen.filter((line) => line.startsWith('PUT')).map((line) => line.split(`${made.id}/`)[1]);
  assert.deepEqual(puts, ['chapters/ch-b.html', 'chapters/ch-a.html', 'notes.html', 'outline.html', 'darlings.json', 'stickies.json', 'book.json']);
  assert.equal(await server.text(`${made.id}/chapters/ch-a.html`), '<p>Nobody came at all.</p>');
  assert.deepEqual(await server.json(`${made.id}/stickies.json`), draft().stickies);
  assert.deepEqual(await server.json(`${made.id}/darlings.json`), []);
  const { created, modified, ...meta } = await server.json(`${made.id}/book.json`);
  assert.ok(Date.parse(created) && created === modified);
  assert.deepEqual(meta, { id: made.id, subtitle: '', series: '', author: 'Anonymous', tabNames: { notes: 'Notes', outline: 'Outline' }, ...draft().meta });
  assert.deepEqual((await neo.listBooks()).map((b) => b.id), [made.id]);
});

test('a book whose making fails at any file is on no shelf and leaves nothing behind', async (t) => {
  const { neo, net, server } = await open(t);
  const before = await server.paths();
  for (let failing = 1; failing <= 7; failing++) {
    let puts = 0;
    // nor does it go when it is asked for once more
    net.before((method) => method === 'PUT' && ++puts === failing, async () => { throw new TypeError('gone'); });
    net.before((method) => method === 'PUT' && puts === failing, async () => { throw new TypeError('gone'); });
    await assert.rejects(neo.makeBook(draft()), { name: 'SyncOffline' }, `file ${failing}`);
    assert.equal(puts, failing);
    assert.deepEqual(await server.paths(), before, `file ${failing}`);
  }
});

test('a draft that is not a whole book is refused, and nothing is sent', async (t) => {
  const { neo, net } = await open(t, { empty: true });
  for (const [name, bad] of badDrafts(draft())) await assert.rejects(neo.makeBook(bad as ReturnType<typeof draft>), { code: 'unreadable' }, name);
  assert.deepEqual(net.seen.filter((line) => line.startsWith('PUT')), []);
});

test('a delete whose last answer is lost is a delete, and no notice says otherwise', async (t) => {
  const { neo, net, notices, server } = await open(t);
  let moves = 0;
  net.loseAnswer((method, path) => isMove(method, path) && ++moves === 3);
  assert.equal(await neo.deleteBook(BOOK, 'Tide'), true);
  assert.deepEqual(notices, []);
  assert.deepEqual(await server.paths(), ['book.json', 'chapters/c1.html', 'chapters/c2.html'].map((p) => BIN + p));
});

test('a delete cut short says that part of the book may have moved, and deleting again finishes it', async (t) => {
  const { neo, net, notices, server } = await open(t);
  net.before(isMove, async () => { net.down(); throw new TypeError('cut'); });
  assert.equal(await neo.deleteBook(BOOK, 'Tide'), false);
  net.up();
  let moves = 0;
  net.before((method, path) => isMove(method, path) && ++moves === 2, async () => { net.down(); throw new TypeError('cut'); });
  assert.equal(await neo.deleteBook(BOOK, 'Tide'), false);
  assert.deepEqual(notices, [{ kind: 'half-deleted', path: BOOK, file: 'Tide' }, { kind: 'half-deleted', path: BOOK, file: 'Tide' }]);
  net.up();
  assert.ok((await server.paths()).includes(`${BOOK}/book.json`));
  assert.equal(await neo.deleteBook(BOOK, 'Tide'), true);
  assert.deepEqual((await server.paths()).filter((p) => p.startsWith(`${BOOK}/`)), []);
});

test('on a server whose list leaves out Deleted Books, a delete cut at any point leaves each file in one place, and deleting again finishes it', async (t) => {
  const files = ['book.json', 'chapters/c1.html', 'chapters/c2.html'];
  for (const cut of [1, 2, 3]) {
    const { neo, net, server } = await open(t, { folders: ['lore'] });
    let moves = 0;
    net.before((method, path) => isMove(method, path) && ++moves === cut, async () => { net.down(); throw new TypeError('cut'); });
    assert.equal(await neo.deleteBook(BOOK, 'Tide'), false, `cut at move ${cut}`);
    net.up();
    const held = await server.paths();
    for (const file of files) assert.equal(held.filter((p) => p === `${BOOK}/${file}` || p === BIN + file).length, 1, `${file}, cut at move ${cut}`);
    assert.ok(held.includes(`${BOOK}/book.json`), 'the book is still on the shelf');
    assert.equal(await neo.deleteBook(BOOK, 'Tide'), true);
    assert.deepEqual(await server.paths(), files.map((p) => BIN + p));
    assert.equal(await server.text(`${BIN}chapters/c2.html`), '<p>c2</p>');
  }
});

test('a delete that never got as far as a move says the book is as it was', async (t) => {
  const { neo, net, notices } = await open(t);
  net.down();
  assert.equal(await neo.deleteBook(BOOK, 'Tide'), false);
  assert.deepEqual(notices, [{ kind: 'undeleted', path: BOOK, file: 'Tide' }]);
});

for (const [when, move] of [['before', 3], ['after', 4]] as const) {
  test(`a chapter another device adds just ${when} the book list moves goes with the book`, async (t) => {
    const { neo, net, server } = await open(t);
    const add = async () => {
      await server.put(`${BOOK}/chapters/c3.html`, '<p>From the desk.</p>');
      if (when === 'before') await server.put(`${BOOK}/book.json`, list('c1', 'c2', 'c3'));
    };
    let moves = 0;
    if (when === 'before') net.before((method, path) => isMove(method, path) && ++moves === move, add);
    else net.before((method, path) => { if (isMove(method, path)) moves += 1; return moves === 3 && path === '/v1/changes'; }, add);
    assert.equal(await neo.deleteBook(BOOK), true);
    assert.deepEqual((await server.paths()).filter((p) => p.startsWith(`${BOOK}/`)), []);
    assert.equal(await server.text(`${BIN}chapters/c3.html`), '<p>From the desk.</p>');
    assert.deepEqual((await server.json(`${BIN}book.json`)).chapterOrder, when === 'before' ? ['c1', 'c2', 'c3'] : ['c1', 'c2']);
  });
}

test('a delete that another device keeps adding to is given up on, with the book on the shelf', async (t) => {
  const { neo, net, notices, server } = await open(t);
  let n = 0;
  const again = () => net.before((method, path) => isMove(method, path), async () => { n += 1; await server.put(`${BOOK}/book.json`, list('c1', 'c2', `x${n}`)); again(); });
  again();
  assert.equal(await neo.deleteBook(BOOK, 'Tide'), false);
  assert.ok(n < 20, `${n} moves`);
  assert.equal(notices[0]!.kind, 'half-deleted');
  assert.ok((await server.paths()).includes(`${BOOK}/book.json`));
});

test('a chapter that arrived as its book left the shelf is moved after it by a later load, when the line dropped in between', async (t) => {
  for (const restored of [false, true]) {
    const { neo, net, server, storage } = await open(t);
    const late = `${BOOK}/chapters/late.html`;
    net.before((method, path) => isMove(method, path) && net.seen.filter((line) => line === 'POST /v1/moves').length === 3, async () => {
      await server.put(late, '<p>Late.</p>');
      net.before((method, path) => method === 'GET' && path === '/v1/changes', async () => { net.down(); throw new TypeError('gone'); });
    });
    assert.equal(await neo.deleteBook(BOOK), true);
    assert.equal(await server.text(`${BOOK}/book.json`), null);
    assert.equal(await server.text(late), '<p>Late.</p>', 'it was cut short');
    if (restored) await server.put(`${BOOK}/book.json`, list('late'));
    const next = load(server, { storage, session: 'two' });
    const again = createWebStore({ files: next.files, writes: next.writes, t: (text) => text, freshFor: 0, notify: (n) => next.notices.push(n) });
    await again.readLibrary();
    assert.equal(await server.text(late), restored ? '<p>Late.</p>' : null);
    assert.equal(await server.text(`${BIN}chapters/late.html`), restored ? null : '<p>Late.</p>');
    assert.deepEqual(next.unsent.list(), []);
  }
});
