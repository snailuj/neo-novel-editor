// The chapter order two devices move about: the fixture, the move, and the judge of what a
// merge made of the two, which reads the server's plain files only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { needsMerges } from './lib/asks.ts';
import { chaptered, droppedOrder, judgeOrders, placesOf, refusedOrder, swapped } from './lib/order.ts';
import { clean, fails } from './lib/play.ts';
import { change, fileOf, newRun, readText } from './lib/run.ts';
import { stepDisk } from './lib/steps-disk.ts';
import { stepReorder } from './lib/steps-move.ts';

const BOOK = 'book-a';
const server = (order: string[], offline: string[] | null, path = 'book-a/book.json', key = 'chapterOrder') => new Map([
  ['book-a/book.json', Buffer.from(JSON.stringify({ title: 't', chapterOrder: order }))],
  ...(offline ? [['.neo/sync-report.json', Buffer.from(JSON.stringify({ version: 1, entries: [{ path, kept: [{ kind: 'value', key: [key], server: order, offline }] }] }))] as const] : []),
]);

test('two neighbours change places', () => {
  assert.deepEqual(swapped(['a', 'b', 'c', 'd'], 1), ['a', 'c', 'b', 'd']);
});

test('two moves keep every chapter of a list of any length, and are two, with a chapter between them where they are apart', () => {
  for (let n = 5; n <= 9; n += 1) {
    const ids = Array.from({ length: n }, (_, i) => `c${i}`);
    for (const meet of ['apart', 'same'] as const) {
      const at = placesOf(n, meet);
      const made = at.map((one) => swapped(ids, one));
      for (const order of made) assert.deepEqual([...order].sort(), ids, `${n} chapters, ${meet}: ${order.join()}`);
      assert.equal(new Set([ids, ...made].map((order) => order.join())).size, 3, `${n} chapters, ${meet}`);
      assert.equal(at[1] - at[0] > 2, meet === 'apart', `${n} chapters, ${meet}`);
    }
  }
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

test('a book whose chapters were nearly all taken out is given enough for two moves', async () => {
  for (const [removed, order] of [[['o1', 'o2'], ['o3', 'o4', 'o5', 'o6', 'o7']], [['o1', 'o2', 'o3', 'o4', 'o5', 'o7'], ['o6', 'o8', 'o9', 'o10', 'o11']]]) {
    await clean(async (run) => {
      const { A } = run.world.devices;
      const list = `${BOOK}/book.json`;
      await A.sync.write([''], () => {
        change(run, fileOf(A, list), list, 'A', () => ({ name: 'remove chapters', after: `${JSON.stringify({ removedChapters: removed })}\n` }));
      });
      assert.deepEqual(await chaptered(run, A, BOOK), order);
      await stepDisk(run, { action: 'merge', overlap: 'order', path: list, fault: { mode: 'fail', after: 99, code: 'ENOSPC', times: 1 } });
      assert.equal(run.events.diskSteps, 1);
      await stepReorder(run, { book: BOOK, meet: 'apart' });
    }, null);
  }
});

test('on a server that refuses every clash the first order stands, and the other has to be in its device\'s clashes', () => {
  const orders = { first: ['a', 'c', 'b'], second: ['b', 'a', 'c'], merged: null };
  const clashes = (order: string[], path = 'book-a/book.json') => new Map([[`2026-01-01/${path}`, Buffer.from(JSON.stringify({ chapterOrder: order }))]]);
  const [stands, none] = [server(orders.first, null), new Map<string, Buffer>()];
  assert.deepEqual(refusedOrder(stands, clashes(orders.second), BOOK, orders), []);
  for (const lacking of [none, clashes(orders.first), clashes(orders.second, 'book-b/book.json')]) {
    assert.match(refusedOrder(stands, lacking, BOOK, orders).join(), /^book-a's refused order b,a,c is in no clash/);
  }
  assert.match(refusedOrder(server(orders.second, null), clashes(orders.second), BOOK, orders).join(), /chapters are b,a,c and not a,c,b/);
});

const NO_IDS = { saveIds: false };
test('two devices\' moves end clean on a server that merges and on one that hears no ids, and so merges nothing', async () => {
  for (const options of [undefined, NO_IDS]) {
    for (const meet of ['apart', 'same'] as const) {
      await clean(async (run) => {
        const refused = run.world.tally.stale;
        await stepReorder(run, { book: BOOK, meet });
        if (options) assert.ok(run.world.tally.stale > refused, 'the second order was refused');
      }, null, options);
    }
  }
});

test('an order in the clashes counts only where the server merges nothing', needsMerges, async () => {
  const lost = (options?: typeof NO_IDS) => fails(['Dropped-Order'], async (run) => {
    await stepReorder(run, { book: BOOK, meet: 'same' });
    const { chapterOrder } = JSON.parse(readText(fileOf(run.world.devices.A, `${BOOK}/book.json`))!) as { chapterOrder: string[] };
    // an order nobody sent, so neither the report nor a clash has it
    await judgeOrders(run, run.world.devices.A, BOOK, { first: chapterOrder, second: [...chapterOrder].reverse(), merged: null });
  }, null, options);
  await lost();
  await lost(NO_IDS);
  await fails(['Dropped-Order'], async (run) => {
    run.world.hearIds(false);
    await stepReorder(run, { book: BOOK, meet: 'same' });
    const { A, B } = run.world.devices;
    const loser = [A, B].find((d) => d.sync.clashes().some((c) => c.path === `${BOOK}/book.json`))!;
    const clash = loser.sync.clashes().find((c) => c.path === `${BOOK}/book.json`)!;
    const second = (JSON.parse(readText(fileOf(loser, clash.kept!))!) as { chapterOrder: string[] }).chapterOrder;
    const { chapterOrder: first } = JSON.parse(readText(fileOf(A, `${BOOK}/book.json`))!) as { chapterOrder: string[] };
    await judgeOrders(run, loser, BOOK, { first, second, merged: null });
    assert.deepEqual(run.found.violations, [], 'in the clashes, and the server merges nothing');
    run.world.hearIds(true);
    await judgeOrders(run, loser, BOOK, { first, second, merged: null });
  }, null);
});
