// The chapter order two devices move about: the fixture, the move, and the judge of what a
// merge made of the two, which reads the server's plain files only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chaptered, droppedOrder, swapped } from './lib/order.ts';
import { change, fileOf, newRun, readText } from './lib/run.ts';

const BOOK = 'book-a';
const server = (order: string[], offline: string[] | null, path = 'book-a/book.json', key = 'chapterOrder') => new Map([
  ['book-a/book.json', Buffer.from(JSON.stringify({ title: 't', chapterOrder: order }))],
  ...(offline ? [['.neo/sync-report.json', Buffer.from(JSON.stringify({ version: 1, entries: [{ path, kept: [{ kind: 'value', key: [key], server: order, offline }] }] }))] as const] : []),
]);

test('two neighbours change places', () => {
  assert.deepEqual(swapped(['a', 'b', 'c', 'd'], 1), ['a', 'c', 'b', 'd']);
});

test('the order that was to stand stands, and one that was dropped is in the sync report', () => {
  const [stands, dropped] = [['a', 'c', 'b'], ['b', 'a', 'c']];
  assert.deepEqual(droppedOrder(server(stands, null), BOOK, stands, null), []);
  assert.deepEqual(droppedOrder(server(stands, dropped), BOOK, stands, dropped), []);
  assert.match(droppedOrder(server(['a', 'b', 'c'], null), BOOK, stands, null)[0], /book-a's chapters are a,b,c and not a,c,b/);
  assert.match(droppedOrder(server(stands, null), BOOK, stands, dropped)[0], /b,a,c is in no sync report/);
  assert.match(droppedOrder(server(stands, stands), BOOK, stands, dropped)[0], /is in no sync report/, 'another order');
  assert.match(droppedOrder(server(stands, dropped, 'book-b/book.json'), BOOK, stands, dropped)[0], /is in no sync report/, 'another book');
  assert.match(droppedOrder(new Map(), BOOK, stands, null)[0], /chapters are {2}and not/, 'no book.json');
  assert.match(droppedOrder(server(stands, dropped, 'book-a/book.json', 'removedChapters'), BOOK, stands, dropped)[0], /is in no sync report/, 'another key');
});

test('a book is given six chapters with a page each, on both devices', async () => {
  const run = await newRun(3);
  try {
    const { A, B } = run.world.devices;
    const order = await chaptered(run, A, BOOK);
    assert.equal(order.length, 6);
    assert.equal(new Set(order).size, 6);
    const files = await run.world.serverFiles();
    assert.deepEqual((JSON.parse(files.get('book-a/book.json')!.toString()) as { chapterOrder: string[] }).chapterOrder, order);
    for (const id of order) {
      assert.match(files.get(`book-a/chapters/${id}.html`)!.toString(), /^<p>wA\d+[a-z]<\/p>$/);
      assert.equal(readText(fileOf(B, `book-a/chapters/${id}.html`)), files.get(`book-a/chapters/${id}.html`)!.toString());
    }
    assert.deepEqual(await chaptered(run, B, BOOK), order, 'asked again, it adds none');
  } finally { await run.world.close(); }
});

test('a chapter the book has removed is not listed again', async () => {
  const run = await newRun(3);
  try {
    const { A } = run.world.devices;
    const list = `${BOOK}/book.json`;
    await A.sync.write([''], () => {
      change(run, fileOf(A, list), list, 'A', () => ({ name: 'remove a chapter', after: '{"removedChapters":["o2"]}\n' }));
    });
    assert.deepEqual(await chaptered(run, A, BOOK), ['o1', 'o3', 'o4', 'o5', 'o6']);
  } finally { await run.world.close(); }
});
