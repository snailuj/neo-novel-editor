import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createRemote, type Remote } from '../../../src/store/sync/remote.ts';
import { startServer, tempHoard } from '../server/support.ts';
import { device, type Device } from './sync-support.ts';

// book.json and library.json are the only places that name a book's chapters and the library's
// books: a file no list names is gone as far as the writer can see. So what each list names must
// come through a clash. These hold with and without a server that merges.

interface Cleanup { after(fn: () => void | Promise<void>): void }
const BOOK = 'book-a/book.json';
const LIB = 'library.json';
const json = (v: unknown) => JSON.stringify(v, null, 2);
const book = (chapterOrder: string[], more: object = {}) => json({ id: 'book-a', title: 'A', modified: `2026-12-22T00:00:0${chapterOrder.length}.000Z`, chapterOrder, ...more });
const chapter = (id: string) => `book-a/chapters/${id}.html`;
const order = (d: Device): string[] => JSON.parse(d.read(BOOK)!).chapterOrder;
const shelves = (d: Device): Record<string, string[]> => Object.fromEntries(JSON.parse(d.read(LIB)!).shelves.map((s: { id: string; bookIds: string[] }) => [s.id, [...s.bookIds].sort()]));
const settle = async (...ds: Device[]) => { for (let i = 0; i < 3; i += 1) for (const d of ds) await d.sync.tick(); };

/** A server that refuses every stale save, as one that merges does for all but the simple ones. */
function refusing(url: string): Remote {
  const real = createRemote({ url, device: 'd' });
  return { ...real, put: async (p, bytes, base) => {
    const now = await real.get(p);
    return now && now.version !== base ? { ok: false, status: 412, code: 'stale', version: now.version } : real.put(p, bytes, base);
  } };
}

async function two(t: Cleanup, files: Record<string, string>, remote: (url: string) => Remote | undefined = () => undefined) {
  const { client } = await startServer(t, tempHoard(t));
  const [a, b] = [device(t, client.url, { remote: remote(client.url) }), device(t, client.url, { remote: remote(client.url) })];
  for (const [p, text] of Object.entries(files)) await a.write(p, text);
  await settle(a, b);
  assert.deepEqual(b.files(), files, 'both start the same');
  return { a, b, client };
}
/** Both copies and the server agree, nothing waits, and every chapter file is in the list and every listed one is there. */
function agreed(a: Device, b: Device) {
  assert.deepEqual(a.files(), b.files());
  assert.deepEqual([a.sync.pending(), b.sync.pending()], [[], []]);
  const there = Object.keys(a.files()).filter((p) => p.startsWith('book-a/chapters/')).map((p) => path.basename(p, '.html'));
  assert.deepEqual([...order(a)].sort(), there.sort(), 'the list names the chapters that are there');
}

test('chapters added on two devices are both in the book', async (t) => {
  const { a, b } = await two(t, { [BOOK]: book(['c1']), [chapter('c1')]: '<p>1</p>' });
  await a.write(chapter('c2'), '<p>2</p>'); await a.write(BOOK, book(['c1', 'c2']));
  await b.write(chapter('c9'), '<p>9</p>'); await b.write(BOOK, book(['c1', 'c9'], { lastPosition: { chapterId: 'c9' } }));
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual([...order(a)].sort(), ['c1', 'c2', 'c9']);
  assert.deepEqual([...a.sync.clashes(), ...b.sync.clashes()], [], 'nothing to tell the writer');
});

test('chapters added on two devices are both in the book when both also moved the others, and when the base was lost', async (t) => {
  const { a, b } = await two(t, { [BOOK]: book(['c1', 'c2', 'c3']), [chapter('c1')]: '<p>1</p>', [chapter('c2')]: '<p>2</p>', [chapter('c3')]: '<p>3</p>' });
  await a.write(chapter('c4'), '<p>4</p>'); await a.write(BOOK, book(['c3', 'c1', 'c2', 'c4']));
  await b.write(chapter('c9'), '<p>9</p>'); await b.write(BOOK, book(['c9', 'c2', 'c1', 'c3']));
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual([...order(a)].sort(), ['c1', 'c2', 'c3', 'c4', 'c9']);
  await a.write(chapter('c5'), '<p>5</p>'); await a.write(BOOK, book([...order(a), 'c5']));
  await b.write(chapter('c8'), '<p>8</p>'); await b.write(BOOK, book([...order(b), 'c8']));
  for (const d of [a, b]) fs.rmSync(path.join(d.root, '.neo-sync', 'bases'), { recursive: true, force: true });
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual([...order(a)].sort(), ['c1', 'c2', 'c3', 'c4', 'c5', 'c8', 'c9']);
});

test('a chapter deleted on one device stays deleted when the other added one', async (t) => {
  const { a, b } = await two(t, { [BOOK]: book(['c1', 'c2']), [chapter('c1')]: '<p>1</p>', [chapter('c2')]: '<p>2</p>' });
  await a.remove(chapter('c2')); await a.write(BOOK, book(['c1']));
  await b.write(chapter('c9'), '<p>9</p>'); await b.write(BOOK, book(['c1', 'c2', 'c9']));
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual(order(a), ['c1', 'c9']);
});

for (const first of ['delete', 'edit']) {
  test(`a chapter deleted on one device and edited on the other stays in the book (the ${first} is sent first)`, async (t) => {
    const { a, b } = await two(t, { [BOOK]: book(['c1', 'c2']), [chapter('c1')]: '<p>1</p>', [chapter('c2')]: '<p>2</p>' });
    await a.remove(chapter('c2')); await a.write(BOOK, book(['c1'], { removedChapters: ['c2'] }));
    await b.write(chapter('c2'), '<p>2 edited</p>');
    await settle(...(first === 'delete' ? [a, b] : [b, a]) as [Device, Device]);
    await settle(a, b);
    agreed(a, b);
    assert.deepEqual(order(a), ['c1', 'c2']);
    assert.equal(a.read(chapter('c2')), '<p>2 edited</p>');
    assert.equal(JSON.parse(a.read(BOOK)!).removedChapters, undefined, 'and is no longer marked as removed');
  });
}

test('two titles for one book: one stands, the other is kept aside, and both new chapters are in', async (t) => {
  const { a, b } = await two(t, { [BOOK]: book(['c1']), [chapter('c1')]: '<p>1</p>' }, refusing);
  await a.write(chapter('c2'), '<p>2</p>'); await a.write(BOOK, book(['c1', 'c2'], { title: 'Title of a' }));
  await b.write(chapter('c9'), '<p>9</p>'); await b.write(BOOK, book(['c1', 'c9'], { title: 'Title of b' }));
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual([...order(a)].sort(), ['c1', 'c2', 'c9']);
  const kept = b.sync.clashes().map((c) => fs.readFileSync(path.join(b.root, ...c.kept!.split('/')), 'utf8'));
  assert.ok([a.read(BOOK)!, ...kept].some((x) => x.includes('Title of a')) && [a.read(BOOK)!, ...kept].some((x) => x.includes('Title of b')));
});

test('books added to the library on two devices are both on their shelves, and a book taken off stays off', async (t) => {
  const lib = (s: Record<string, string[]>) => json({ authorName: '', shelves: Object.entries(s).map(([id, bookIds]) => ({ id, name: id, bookIds })) });
  const { a, b } = await two(t, { [LIB]: lib({ s1: ['book-a', 'book-b'] }) }, refusing);
  await a.write(LIB, lib({ s1: ['book-a', 'book-c'] }));
  await b.write(LIB, lib({ s1: ['book-a', 'book-b', 'book-d'], s2: ['book-e'] }));
  await settle(a, b);
  assert.deepEqual(shelves(a), { s1: ['book-a', 'book-c', 'book-d'], s2: ['book-e'] });
  assert.equal(a.read(LIB), b.read(LIB));
  assert.deepEqual([a.sync.pending(), b.sync.pending()], [[], []]);
});

test('two libraries that each had books before they met keep all of them on the shelf', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const lib = (bookIds: string[], authorName: string) => json({ authorName, shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds }] });
  const [a, b] = [device(t, client.url), device(t, client.url)];
  await a.write(LIB, lib(['book-a'], 'One'));
  await b.write(LIB, lib(['book-b'], 'Two'));
  await settle(a, b);
  assert.deepEqual(shelves(a), { 'shelf-1': ['book-a', 'book-b'] });
  assert.equal(a.read(LIB), b.read(LIB));
});
