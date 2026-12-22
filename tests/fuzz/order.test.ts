// The chapter order two devices move about: the fixture, the move, and the judge of what a
// merge made of the two, which reads the server's plain files only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chaptered, droppedOrder, swapped } from './lib/order.ts';
import { fileOf, newRun, readText } from './lib/run.ts';

const BOOK = 'book-a';
const server = (order: string[], offline: string[] | null, path = 'book-a/book.json') => new Map([
  ['book-a/book.json', Buffer.from(JSON.stringify({ title: 't', chapterOrder: order }))],
  ...(offline ? [['.neo/sync-report.json', Buffer.from(JSON.stringify({ version: 1, entries: [{ path, kept: [{ kind: 'value', key: ['chapterOrder'], server: order, offline }] }] }))] as const] : []),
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
