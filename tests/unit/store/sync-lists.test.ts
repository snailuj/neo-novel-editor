import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createSyncedStore } from '../../../src/store/synced-store.ts';
import { storeErrorCode } from '../../../src/store/types.ts';
import { createRemote, SyncOffline, type Remote } from '../../../src/store/sync/remote.ts';
import { startServer, tempHoard } from '../server/support.ts';
import { harness } from './support.ts';
import { device, faulty, type Device, type Faulty } from './sync-support.ts';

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

// Rule: once nothing waits, a book's list names exactly the chapter files there are, whatever
// answers were lost and wherever a device stopped on the way.
async function pair(t: Cleanup, chapters: string[]) {
  const { client } = await startServer(t, tempHoard(t));
  const clock = { at: Date.now() };
  const [a, b] = [faulty(t, client.url, { now: () => clock.at }), faulty(t, client.url, { now: () => clock.at })];
  await a.write(BOOK, book(chapters));
  for (const c of chapters) await a.write(chapter(c), `<p>${c}</p>`);
  await settle(a, b);
  for (const d of [a, b]) d.sync.saveIndex();
  return { a, b, clock, client };
}
const drop = (d: Faulty, order: string[], gone: string) => d.write(BOOK, book(order, { removedChapters: [gone] })).then(() => d.remove(chapter(gone)));

test('a chapter deleted here after a save with no answer, and written in there, is in the list again', async (t) => {
  for (const kind of ['lost', 'drop'] as const) {
    const { a, b } = await pair(t, ['c1', 'c2']);
    a.faults.push({ kind, call: 'put', path: chapter('c2') });
    await a.write(chapter('c2'), '<p>c2 more</p>'); await a.sync.tick();
    await b.sync.tick();
    await b.write(chapter('c2'), `${b.read(chapter('c2'))}<p>of b</p>`); await b.sync.tick();
    await drop(a, ['c1'], 'c2');
    await settle(a, b);
    agreed(a, b);
    assert.deepEqual(order(a), ['c1', 'c2'], kind);
    assert.match(a.read(chapter('c2'))!, /of b/);
  }
});

test('a chapter put back in the list stays there when the deleting device sends its list again', async (t) => {
  const { a, b } = await pair(t, ['c1', 'c2']);
  await b.write(chapter('c2'), '<p>c2 of b</p>');
  await a.write(chapter('c3'), '<p>c3</p>'); await a.remove(chapter('c2')); await a.write(BOOK, book(['c1', 'c3'], { removedChapters: ['c2'] }));
  a.faults.push({ kind: 'lost', call: 'put', path: BOOK });
  await a.sync.tick(); await b.sync.tick(); await b.sync.tick();
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual([...order(a)].sort(), ['c1', 'c2', 'c3']);
  assert.equal(a.read(chapter('c2')), '<p>c2 of b</p>');
});

test('a chapter restored after its removal went out unanswered is listed, and one added then deleted is not', async (t) => {
  const { a, b } = await pair(t, ['c1', 'c2']);
  a.faults.push({ kind: 'lost', call: 'put', path: BOOK });
  await drop(a, ['c1'], 'c2'); await a.sync.push();
  await a.write(chapter('c2'), '<p>c2 again</p>'); await a.write(BOOK, book(['c1', 'c2']));
  await b.sync.tick(); await b.write(chapter('c3'), '<p>c3</p>'); await b.write(BOOK, book(['c1', 'c3'], { removedChapters: ['c2'] })); await b.sync.tick();
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual([...order(a)].sort(), ['c1', 'c2', 'c3']);

  a.faults.push({ kind: 'lost', call: 'put', path: BOOK });
  await a.write(chapter('c4'), '<p>c4</p>'); await a.write(BOOK, book([...order(a), 'c4'])); await a.sync.push();
  await drop(a, order(a).filter((c) => c !== 'c4'), 'c4');
  await b.sync.tick(); await b.write(chapter('c5'), '<p>c5</p>'); await b.write(BOOK, book([...order(b), 'c5'])); await b.sync.tick();
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual([...order(a)].sort(), ['c1', 'c2', 'c3', 'c5'], 'the deleted one stays deleted');
});

test('a chapter restored here while its delete is on the way keeps its words', async (t) => {
  const { a, b } = await pair(t, ['c1', 'c2']);
  b.faults.push({ kind: 'drop', call: 'remove', path: chapter('c2') });
  await drop(b, ['c1'], 'c2'); await b.sync.push();
  await a.sync.tick();
  assert.deepEqual(order(a), ['c1'], 'the list is here before the delete');
  await a.write(chapter('c2'), a.read(chapter('c2'))!); await a.write(BOOK, book(['c1', 'c2'])); await a.sync.tick();
  await settle(b, a);
  agreed(a, b);
  assert.deepEqual(order(b), ['c1', 'c2']);
  assert.equal(b.read(chapter('c2')), '<p>c2</p>');
});

for (const late of [false, true]) {
  test(`a chapter kept over its delete is listed again when the device stopped before saving its index${late ? ', and had only just sent the chapter' : ''}`, async (t) => {
    const { a, b } = await pair(t, ['c1', 'c2']);
    await b.write(chapter('c2'), '<p>c2 of b</p>'); await b.write(chapter('c1'), '<p>c1 b</p>');
    await drop(a, ['c1'], 'c2'); await a.sync.tick();
    b.sync.saveIndex();
    if (late) b.faults.push({ kind: 'drop', call: 'put', path: chapter('c1') });
    await b.sync.push(); b.crash();
    await settle(b, a);
    agreed(a, b);
    assert.deepEqual(order(a), ['c1', 'c2']);
  });
}

test('a book taken off by one device and changed by the other comes back whole', async (t) => {
  const { a, b } = await pair(t, ['c1', 'c2']);
  await b.write(BOOK, book(['c1', 'c2'], { title: 'Renamed' })); await b.sync.tick();
  await a.sync.write([''], () => fs.rmSync(path.join(a.root, 'book-a'), { recursive: true }));
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual(order(a), ['c1', 'c2']);
});

// Rule: a chapter file no list names, with nothing on its way that explains it, is listed. Until
// the wait is over it may be one whose list, or whose delete, is still coming.
test('a chapter file in no list is put in it by either device after a wait, and by both at once to the same end', async (t) => {
  const { a, b, clock } = await pair(t, ['c1']);
  await a.write(chapter('c9'), '<p>c9</p>'); await a.write(chapter('c8'), '<p>c8</p>');
  await settle(a, b);
  assert.deepEqual(order(b), ['c1'], 'not yet: its list may be on the way');
  clock.at += 11 * 60_000;
  await Promise.all([a.sync.tick(), b.sync.tick()]);
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual(order(a), ['c1', 'c8', 'c9']);
  assert.deepEqual([a.clashes(), b.clashes()], [[], []]);
});

test('a chapter whose list has gone and whose delete is still coming is not put back meanwhile', async (t) => {
  const { a, b, clock } = await pair(t, ['c1', 'c2']);
  a.faults.push({ kind: 'drop', call: 'remove', path: chapter('c2') });
  await drop(a, ['c1'], 'c2'); await a.sync.push();
  await b.sync.tick(); clock.at += 60_000; await b.sync.tick();
  await settle(a, b); clock.at += 60 * 60_000; await settle(a, b);
  agreed(a, b);
  assert.deepEqual(order(b), ['c1']);
});

test('a chapter\'s delete never reaches the server before the list that lets it go', async (t) => {
  const { a, b } = await pair(t, ['c1', 'c2']);
  await drop(a, ['c1'], 'c2'); await a.write(BOOK, book(['c1'], { removedChapters: ['c2'], title: 'Later' }));
  a.faults.push({ kind: 'drop', call: 'put', path: BOOK });
  await a.sync.push(); await b.sync.tick();
  assert.equal(b.read(chapter('c2')), '<p>c2</p>');
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual(order(b), ['c1']);
});

test('a chapter\'s delete that waits for its list here is not forgotten when the connection goes', async (t) => {
  const { a, b } = await pair(t, ['c1', 'c2']);
  await drop(a, ['c1'], 'c2'); await a.sync.tick();
  b.faults.push({ kind: 'drop', call: 'get', path: BOOK }); await b.sync.pull();
  assert.equal(b.read(chapter('c2')), '<p>c2</p>', 'waits for the list');
  b.faults.push({ kind: 'drop', call: 'changes' }); await b.sync.pull();
  b.sync.saveIndex(); b.crash();
  await settle(b, a);
  agreed(a, b);
  assert.deepEqual(order(b), ['c1']);
});

test('a file made and deleted here before it was sent is taken in when another device has made it too', async (t) => {
  const { a, b } = await pair(t, ['c1']);
  await a.write(chapter('c2'), '<p>theirs</p>'); await a.write(BOOK, book(['c1', 'c2'])); await a.sync.tick();
  await b.write(chapter('c2'), '<p>mine</p>');
  await b.sync.pull();
  await b.remove(chapter('c2'));
  b.sync.saveIndex(); await b.sync.push(); b.crash();
  await settle(b, a);
  agreed(a, b);
  assert.equal(b.read(chapter('c2')), '<p>theirs</p>');
});

test('a fetch that fails once is not logged as a problem; one that keeps failing is, once', async (t) => {
  const { a, b } = await pair(t, ['c1']);
  await a.write(chapter('c1'), '<p>new</p>'); await a.sync.tick();
  b.faults.push({ kind: 'drop', call: 'get', path: chapter('c1'), times: 4 });
  const problems = () => b.logs.filter((l) => l.includes(chapter('c1')));
  for (let i = 0; i < 2; i += 1) await b.sync.pull();
  assert.equal(b.faults[0].times, 2, 'both pulls asked for it');
  assert.deepEqual(problems(), []);
  for (let i = 0; i < 2; i += 1) await b.sync.pull();
  assert.equal(problems().length, 1);
  await b.sync.pull();
  assert.equal(b.read(chapter('c1')), '<p>new</p>');
});

// Rule: a chapter its list names as taken out stays out, file or no file, unless someone wrote in it since.
test('a chapter taken off the list whose file is left behind stays off', async (t) => {
  const { a, b, clock } = await pair(t, ['c1', 'c2']);
  await a.write(chapter('new'), '<p>split off</p>'); await a.write(BOOK, book(['c1', 'new', 'c2']));
  await settle(a, b);
  await a.write(BOOK, book(['c1', 'c2'], { removedChapters: ['new'] })); // an undone split leaves the file
  await settle(a, b);
  for (let i = 0; i < 2; i += 1) { clock.at += 11 * 60_000; await settle(a, b); }
  for (const d of [a, b]) {
    assert.deepEqual(order(d), ['c1', 'c2']);
    assert.equal(d.read(chapter('new')), '<p>split off</p>', 'its file is not touched');
  }
});

test('words written in a chapter while another device took it off the list bring it back', async (t) => {
  const { a, b } = await pair(t, ['c1', 'c2']);
  await b.write(chapter('c2'), '<p>c2 and more of b</p>');
  await a.write(BOOK, book(['c1'], { removedChapters: ['c2'] })); // the file is left
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual(order(b), ['c1', 'c2']);
  assert.match(a.read(chapter('c2'))!, /more of b/);
});

test('words written in a chapter whose delete was just pulled bring it back', async (t) => {
  const { a, b } = await pair(t, ['c1', 'c2']);
  await drop(a, ['c1'], 'c2'); await settle(a, b);
  assert.equal(b.read(chapter('c2')), null);
  await b.write(chapter('c2'), '<p>typed on a page still open</p>');
  await settle(b, a);
  agreed(a, b);
  assert.deepEqual(order(a), ['c1', 'c2']);
});

/** `a` makes c3 in a new book. Its save reaches the server, and the line goes before the answer. `b` has the book, and takes c3 out of it. */
async function takenOutUnheard(t: Cleanup, wrap?: (r: Remote) => Remote) {
  const { client } = await startServer(t, tempHoard(t));
  const clock = { at: Date.now() };
  const own = { now: () => clock.at };
  const a = faulty(t, client.url, { ...own, ...(wrap ? { remote: wrap(createRemote({ url: client.url, device: 'a' })) } : {}) });
  const b = faulty(t, client.url, own);
  await settle(a);
  await a.write(BOOK, book(['c1', 'c3']));
  await a.write(chapter('c1'), '<p>c1</p>'); await a.write(chapter('c3'), '<p>c3</p>');
  a.faults.push({ kind: 'lost', call: 'put', path: chapter('c3') }, { kind: 'drop', call: 'changes' });
  await a.sync.tick();
  await settle(b);
  assert.deepEqual([order(b), b.read(chapter('c3')), a.sync.pending()], [['c1', 'c3'], '<p>c3</p>', [chapter('c3')]], 'there, and only a has not heard');
  await drop(b, ['c1'], 'c3'); await settle(b);
  assert.deepEqual(Object.keys(b.files()).sort(), [BOOK, chapter('c1')]);
  return { a, b, clock };
}
for (const typed of ['before the save goes again', 'after it went again', 'not at all'] as const) {
  // With nothing typed since, the other device saw every word it took out, and the server knows the save
  // sent again for the one it had, so the delete stands.
  test(`a new chapter whose answer was lost, taken out on another device, is ${typed === 'not at all' ? 'still out' : 'in the book again'}: words typed ${typed}`, async (t) => {
    const { a, b, clock } = await takenOutUnheard(t);
    const more = '<p>c3 and more of a</p>';
    if (typed === 'before the save goes again') await a.write(chapter('c3'), more);
    if (typed === 'after it went again') a.faults.push({ kind: 'during', call: 'put', path: chapter('c3'), run: () => a.write(chapter('c3'), more) });
    await settle(a, b); clock.at += 11 * 60_000; await settle(a, b);
    agreed(a, b);
    assert.deepEqual([order(b), b.read(chapter('c3'))], typed === 'not at all' ? [['c1'], null] : [['c1', 'c3'], more]);
  });
}

test('the same when the device stops right after the save went again, or the server\'s index was built anew meanwhile', async (t) => {
  for (const how of ['stops', 'index'] as const) {
    const index = { anew: false };
    const { a, b } = await takenOutUnheard(t, (r) => {
      const anew = async <T extends object>(answer: Promise<T>) => (index.anew ? { ...await answer, epoch: 'anew' } : answer);
      return { ...r, state: () => anew(r.state()), changes: (since, limit) => anew(r.changes(since, limit)) };
    });
    await a.write(chapter('c3'), '<p>c3 and more of a</p>');
    if (how === 'index') index.anew = true;
    else { a.faults.push({ kind: 'lost', call: 'put', path: chapter('c3') }, { kind: 'drop', call: 'changes', times: 1 }); await a.sync.push(); a.crash(); }
    await settle(a, b);
    agreed(a, b);
    assert.deepEqual([order(b), b.read(chapter('c3'))], [['c1', 'c3'], '<p>c3 and more of a</p>'], how);
  }
});

test('a new chapter whose save goes again stays out when it is taken out here', async (t) => {
  const { a, b, clock } = await takenOutUnheard(t);
  await drop(a, ['c1'], 'c3');
  await settle(a, b); clock.at += 11 * 60_000; await settle(a, b);
  agreed(a, b);
  assert.deepEqual(order(b), ['c1']);
});

test('a chapter put back, then taken off again before the next pull, stays off', async (t) => {
  const { a, b, clock } = await pair(t, ['c1', 'c2']);
  await drop(a, ['c1'], 'c2'); await settle(a, b);
  await a.write(chapter('c2'), '<p>c2</p>'); await a.write(BOOK, book(['c1', 'c2'])); // undo
  await a.write(BOOK, book(['c1'], { removedChapters: ['c2'] })); // redo
  await settle(a, b); clock.at += 11 * 60_000; await settle(a, b);
  assert.deepEqual([order(a), order(b)], [['c1'], ['c1']]);
});

test('words sent over a delete elsewhere bring the chapter back, though this list is written again before it hears of the delete', async (t) => {
  const { a, b } = await pair(t, ['c1', 'c2']);
  await drop(b, ['c1'], 'c2'); await b.sync.tick();
  await a.write(chapter('c2'), '<p>c2 and more of a</p>');
  a.faults.push({ kind: 'drop', call: 'changes' });
  await a.sync.tick(); // the words go up as a new file; the pull is cut off
  await a.write(BOOK, book(['c1', 'c2'], { lastPosition: { chapterId: 'c2' } })); // the window's place, saved as always
  await settle(a, b);
  agreed(a, b);
  assert.deepEqual(order(b), ['c1', 'c2']);
});

test('a chapter taken out while its own save is on the way is in the list again if the other device had written in it', async (t) => {
  for (const by of ['the app', 'another program'] as const) {
    const { a, b } = await pair(t, ['c1', 'c2']);
    await b.write(chapter('c2'), '<p>c2 and more of b</p>'); await b.sync.tick();
    await a.write(chapter('c2'), '<p>c2 and more of a</p>');
    a.faults.push({ kind: 'during', call: 'put', path: chapter('c2'), run: async () => {
      if (by === 'the app') { await drop(a, ['c1'], 'c2'); return; }
      fs.writeFileSync(path.join(a.root, BOOK), book(['c1'], { removedChapters: ['c2'] }));
      fs.rmSync(path.join(a.root, chapter('c2')));
    } });
    await settle(a, b);
    agreed(a, b);
    assert.deepEqual(order(a), ['c1', 'c2'], by);
    assert.match(b.read(chapter('c2'))!, /more of b/);
  }
});

test('a chapter deleted here before its file has arrived is in the book again once it has, and one that had arrived stays out', async (t) => {
  for (const arrived of [false, true]) {
    const { a, b, clock } = await pair(t, ['c1']);
    const store = createSyncedStore(harness({ dir: b.root }).store, b.sync);
    await a.write(chapter('c2'), '<p>the second half</p>'); await a.write(BOOK, book(['c1', 'c2'])); await a.sync.tick();
    if (!arrived) b.faults.push({ kind: 'drop', call: 'get', path: chapter('c2'), times: 3 });
    await b.sync.tick();
    assert.equal(b.read(chapter('c2')) !== null, arrived);
    const meta = (await store.readBookMeta('book-a'))!;
    assert.deepEqual(meta.chapterOrder, ['c1', 'c2']);
    const without = { ...meta, chapterOrder: ['c1'], removedChapters: ['c2'] };
    await store.writeBookMeta('book-a', without, ['c1', 'c2']);
    await store.deleteChapter('book-a', 'c2', []);
    await settle(b, a);
    await store.writeBookMeta('book-a', { ...without, title: 'B' }, ['c1', 'c2']); // the window still names it
    for (let i = 0; i < 2; i += 1) { await settle(b, a); clock.at += 11 * 60_000; }
    await settle(b, a);
    assert.deepEqual([order(b), b.read(chapter('c2'))], [order(a), a.read(chapter('c2'))]);
    assert.deepEqual(order(a), arrived ? ['c1'] : ['c1', 'c2']);
    assert.equal(a.read(chapter('c2')), arrived ? null : '<p>the second half</p>');
  }
});

// Rule: a chapter is blank only when nobody has words for it. One whose file is still to come from the
// other device says so, however it is asked for, so nobody writes in it as if it were new.
const reads = (d: Faulty) => {
  const store = createSyncedStore(harness({ dir: d.root }).store, d.sync);
  return (id: string) => store.readChapter('book-a', id).catch((err) => storeErrorCode(err));
};

test('a chapter whose list came before its file reads as not here, offline and after a restart too, until the file is in', async (t) => {
  const { a, b, clock } = await pair(t, ['c1']);
  await a.write(chapter('c2'), '<p>the second half</p>'); await a.write(BOOK, book(['c1', 'c2'])); await a.sync.tick();
  b.faults.push({ kind: 'drop', call: 'get', path: chapter('c2'), times: 100 });
  await b.sync.tick();
  assert.deepEqual([order(b), b.read(chapter('c2'))], [['c1', 'c2'], null], 'the list is here and the file is not');
  assert.equal(await reads(b)('c2'), 'not_here');
  await b.write(BOOK, book(['c1', 'c2'], { lastPosition: { chapterId: 'c1' } })); // the window's own saves of the list
  await b.sync.tick();
  for (let i = 0; i < 3; i += 1) { clock.at += 11 * 60_000; await b.sync.tick(); }
  assert.equal(await reads(b)('c2'), 'not_here', 'the server has it, so however long it takes it is on its way');
  b.crash();
  assert.equal(await reads(b)('c2'), 'not_here');
  b.sync.setRemote(null);
  assert.equal(await reads(b)('c2'), 'not_found', 'with no server there is nothing to wait for');
  b.crash(); b.faults.length = 0;
  await b.sync.tick();
  assert.equal(await reads(b)('c2'), '<p>the second half</p>');
});

test('a chapter put in the list here with no file is blank here at once, and there once ten minutes of pulls found none', async (t) => {
  const { a, b, clock } = await pair(t, ['c1']);
  await a.write(BOOK, book(['c1', 'c2']));
  assert.equal(await reads(a)('c2'), 'not_found', 'before it is sent');
  await settle(a, b);
  a.sync.saveIndex(); a.crash();
  assert.equal(await reads(a)('c2'), 'not_found', 'and after, and after a restart');
  assert.equal(await reads(b)('c2'), 'not_here');
  b.faults.push({ kind: 'drop', call: 'changes', times: 1 });
  clock.at += 11 * 60_000;
  await b.sync.tick();
  assert.equal(await reads(b)('c2'), 'not_here', 'time offline does not count');
  await b.sync.tick();
  assert.equal(await reads(b)('c2'), 'not_found');
  await a.write(chapter('c2'), '<p>at last</p>');
  await settle(a, b);
  assert.equal(await reads(b)('c2'), '<p>at last</p>');
});

// Rule: a list does not name a chapter on the server before its file is there, unless the file has failed to
// go three times: another device would wait for a chapter that may be long in coming.
const listThere = async ({ client }: Awaited<ReturnType<typeof pair>>) => (JSON.parse((await client.get(BOOK)).body.toString('utf8')) as { chapterOrder: string[] }).chapterOrder;
const newChapter = async (d: Faulty) => { await d.write(BOOK, book(['c1', 'c2'])); await d.write(chapter('c2'), '<p>the second half</p>'); };

test('the list of a book waits for its new chapter, and nothing else does', async (t) => {
  const both = await pair(t, ['c1']);
  const { a, b } = both;
  await newChapter(a);
  await a.write(chapter('c1'), '<p>the first half</p>');
  a.faults.push({ kind: 'drop', call: 'put', path: chapter('c2'), times: 2 });
  await a.sync.tick(); // a tick pushes twice
  await b.sync.tick();
  assert.deepEqual([a.faults, await listThere(both), order(b), b.read(chapter('c1'))], [[], ['c1'], ['c1'], '<p>the first half</p>']);
  await a.sync.tick(); await b.sync.tick();
  assert.deepEqual([order(b), b.read(chapter('c2')), a.sync.pending()], [['c1', 'c2'], '<p>the second half</p>', []]);
});

for (const why of ['refused', 'locked here'] as const) {
  test(`the list of a book goes without its new chapter once that has failed three times: ${why}`, async (t) => {
    const both = await pair(t, ['c1']);
    const { a, b } = both;
    await newChapter(a);
    const read = fs.readFileSync;
    if (why === 'refused') a.faults.push({ kind: 'drop', call: 'put', path: chapter('c2'), times: 100 });
    else {
      t.mock.method(fs, 'readFileSync', ((file: never, ...rest: [never]) => {
        if (String(file) === path.join(a.root, chapter('c2'))) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        return read(file, ...rest);
      }) as typeof fs.readFileSync);
    }
    await a.sync.tick(); // a tick pushes twice
    assert.deepEqual(await listThere(both), ['c1']);
    await a.sync.tick();
    assert.deepEqual([await listThere(both), a.sync.pending()], [['c1', 'c2'], [chapter('c2')]]);
    a.faults.length = 0; t.mock.restoreAll();
    await settle(a, b);
    assert.deepEqual([order(b), b.read(chapter('c2'))], [['c1', 'c2'], '<p>the second half</p>']);
  });
}

test('a chapter taken out again before it was sent holds its list back no longer', async (t) => {
  const { a, b } = await pair(t, ['c1']);
  await newChapter(a);
  a.faults.push({ kind: 'drop', call: 'put', path: chapter('c2'), times: 1 });
  await a.sync.tick();
  await a.write(BOOK, book(['c1'], { title: 'A', removedChapters: ['c2'] }));
  await a.remove(chapter('c2'));
  await settle(a, b);
  assert.deepEqual([order(b), b.read(chapter('c2')), a.sync.pending()], [['c1'], null, []]);
});

// Rule: a book's title, author and order are those its writer gave it. A device that has its chapters and no book.json
// rebuilds one from the files (fs-store.ts rebuildBookMeta), and that one gives way when the real one comes.
const NOVEL = book(['c3', 'c1', 'c2'], { title: 'The Long Night', author: 'Ada Author' });
/** A new book as the window makes it, and what the other device's shelf then reads of it. */
async function newBook(t: Cleanup) {
  const { client } = await startServer(t, tempHoard(t));
  const real = createRemote({ url: client.url, device: 'a' });
  /** How many more saves `a` can send before its line is cut. */
  const line = { left: Infinity };
  const cut: Remote = { ...real, put: async (...x) => { if (line.left <= 0) throw new SyncOffline('the line is cut', { whole: true }); line.left -= 1; return real.put(...x); } };
  const [a, b] = [faulty(t, client.url, { remote: cut }), faulty(t, client.url)];
  const shelf = (...bookIds: string[]) => json({ shelves: [{ id: 's1', name: 'S', bookIds }] });
  await a.write(LIB, shelf());
  await settle(a, b);
  const make = async () => {
    await a.write(BOOK, NOVEL);
    await a.write(LIB, shelf('book-a'));
    for (const c of ['c3', 'c1', 'c2']) await a.write(chapter(c), `<p>${c}</p>`);
  };
  const store = createSyncedStore(harness({ dir: b.root }).store, b.sync);
  const drawShelf = async () => { for (const id of shelves(b).s1) await store.readBookMeta(id); };
  const whole = async () => {
    await settle(b, a); // what b rebuilt would go first
    for (const text of [a.read(BOOK), b.read(BOOK), (await client.get(BOOK)).body.toString('utf8')]) {
      const { title, author, chapterOrder } = JSON.parse(text!);
      assert.deepEqual({ title, author, chapterOrder }, { title: 'The Long Night', author: 'Ada Author', chapterOrder: ['c3', 'c1', 'c2'] });
    }
  };
  return { a, b, line, make, drawShelf, whole };
}

test('a new book whose chapter will not go keeps its title and order on both devices', async (t) => {
  const { a, b, make, drawShelf, whole } = await newBook(t);
  await make();
  a.faults.push({ kind: 'drop', call: 'put', path: chapter('c1'), times: 2 });
  await a.sync.tick();
  await b.sync.tick();
  assert.deepEqual([a.faults, b.read(chapter('c1')), b.read(chapter('c2'))], [[], null, '<p>c2</p>'], 'one chapter failed, another is there');
  await drawShelf();
  await whole();
});

for (const last of ['the shelf', 'the book\'s own file'] as const) {
  for (let sent = 0; sent <= 5; sent += 1) {
    test(`a new book sent with the line cut after ${sent} saves keeps its title and order (${last} saved last)`, async (t) => {
      const { a, b, line, make, drawShelf, whole } = await newBook(t);
      await make();
      if (last === 'the book\'s own file') await a.write(BOOK, `${NOVEL}\n`); // what is saved last goes last
      line.left = sent;
      await a.sync.tick();
      line.left = 0;
      await b.sync.tick();
      assert.equal(a.sync.pending().length, 5 - sent, 'that many had gone');
      await drawShelf();
      line.left = Infinity;
      await whole();
    });
  }
}

for (const first of ['the rebuilt one', 'the real one'] as const) {
  test(`a new book whose own file is slow to go is on the other shelf meanwhile, and what is changed there stays: ${first} reaches the server first`, async (t) => {
    const { a, b, make, drawShelf } = await newBook(t);
    await make();
    a.faults.push({ kind: 'drop', call: 'put', path: BOOK, times: 100 });
    for (let i = 0; i < 2; i += 1) await a.sync.tick();
    await b.sync.pull();
    await drawShelf();
    assert.deepEqual([shelves(b).s1, JSON.parse(b.read(BOOK)!).title, a.sync.pending()], [['book-a'], 'Untitled', [BOOK]], 'nothing else waits for it');
    if (first === 'the rebuilt one') await b.sync.tick();
    await b.write(chapter('c4'), '<p>c4</p>');
    await b.write(BOOK, json({ ...JSON.parse(b.read(BOOK)!), blurb: 'of b', chapterOrder: ['c1', 'c2', 'c3', 'c4'] }));
    a.faults.length = 0;
    if (first === 'the rebuilt one') await settle(b, a); else await settle(a, b);
    for (const d of [a, b]) {
      const { title, author, blurb, chapterOrder, rebuilt } = JSON.parse(d.read(BOOK)!);
      assert.deepEqual({ title, author, blurb, rebuilt }, { title: 'The Long Night', author: 'Ada Author', blurb: 'of b', rebuilt: undefined });
      assert.deepEqual([[...chapterOrder].sort(), chapterOrder.filter((c: string) => c !== 'c4')], [['c1', 'c2', 'c3', 'c4'], ['c3', 'c1', 'c2']]);
    }
    assert.deepEqual([a.sync.pending(), b.sync.pending(), a.clashes(), b.clashes()], [[], [], [], []]);
  });
}

test('a new device that connects while one book\'s own file will not go changes no name on the shelves', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const [a, b] = [faulty(t, client.url), faulty(t, client.url)];
  const lib = json({ authorName: 'Ada Author', pageTheme: 'day', shelves: [{ id: 's1', name: 'My Novels', bookIds: ['book-a'] }] });
  await a.write(LIB, lib); await a.write(BOOK, NOVEL);
  for (const c of ['c3', 'c1', 'c2']) await a.write(chapter(c), `<p>${c}</p>`);
  a.faults.push({ kind: 'drop', call: 'put', path: BOOK, times: 100 });
  await a.sync.tick();
  await b.sync.tick();
  const store = createSyncedStore(harness({ dir: b.root }).store, b.sync);
  await store.readLibrary(); // makes one where there is none
  await store.readBookMeta('book-a');
  a.faults.length = 0;
  await settle(b, a);
  for (const d of [a, b]) {
    const { authorName, pageTheme, shelves: [{ name }] } = JSON.parse(d.read(LIB)!);
    assert.deepEqual([authorName, pageTheme, name, JSON.parse(d.read(BOOK)!).title], ['Ada Author', 'day', 'My Novels', 'The Long Night']);
  }
});

test('a chapter that is not in the list, or whose file went from here, is not waited for', async (t) => {
  const { a } = await pair(t, ['c1', 'c2']);
  assert.equal(await reads(a)('c9'), 'not_found');
  fs.rmSync(path.join(a.root, chapter('c2')));
  assert.equal(await reads(a)('c2'), 'not_found');
});

// Rule: Darlings are entries, not one text. What either device added while they were apart is in the
// list on both, what either took out is gone unless the other changed it, and nothing needs keeping aside.
const DARLINGS = 'book-a/darlings.json';
const darling = (id: string, text = `words of ${id}`) => ({ id, text, html: `<p>${text}</p>`, chapterId: null });
const dar = (...entries: (string | object)[]) => json(entries.map((e) => (typeof e === 'string' ? darling(e) : e)));
const darlingsOf = (d: Device): string[] => JSON.parse(d.read(DARLINGS)!).map((e: { id: string }) => e.id);
const together = (a: Device, b: Device) => { assert.equal(a.read(DARLINGS), b.read(DARLINGS)); assert.deepEqual([a.sync.pending(), b.sync.pending()], [[], []]); };

for (const [server, remote] of [['a server that merges', undefined], ['a server that refuses every stale save', refusing]] as const) {
  test(`Darlings added and taken out on two devices while apart come to one list (${server})`, async (t) => {
    const { a, b } = await two(t, { [DARLINGS]: dar('d1', 'd2', 'd3') }, remote);
    await a.write(DARLINGS, dar('a1', 'd1', 'd3'));
    await b.write(DARLINGS, dar('b1', 'b0', 'd1', 'd2'));
    await settle(a, b);
    together(a, b);
    assert.deepEqual([...darlingsOf(a)].sort(), ['a1', 'b0', 'b1', 'd1']);
    assert.equal(darlingsOf(a).at(-1), 'd1', 'the new ones are above the old, as when they are set aside');
    assert.deepEqual([...a.sync.clashes(), ...b.sync.clashes()], [], 'nothing to tell the writer');
    // and again, from the merged list
    await a.write(DARLINGS, dar('a2', ...JSON.parse(a.read(DARLINGS)!)));
    await b.write(DARLINGS, json(JSON.parse(b.read(DARLINGS)!).filter((e: { id: string }) => e.id !== 'a1')));
    await settle(a, b);
    together(a, b);
    assert.deepEqual([...darlingsOf(a)].sort(), ['a2', 'b0', 'b1', 'd1']);
    assert.deepEqual([...a.sync.clashes(), ...b.sync.clashes()], []);
  });
}

test('the first Darlings of a book, set aside on two devices at once, are all in the list', async (t) => {
  const { a, b } = await two(t, { [BOOK]: book([]) });
  await a.write(DARLINGS, dar('a1'));
  await b.write(DARLINGS, dar('b1'));
  await settle(a, b);
  together(a, b);
  assert.deepEqual([...darlingsOf(a)].sort(), ['a1', 'b1']);
});

test('a Darling taken out on one device and changed on the other stays, and one changed on both keeps the other words aside', async (t) => {
  const { a, b } = await two(t, { [DARLINGS]: dar('d1', 'd2') });
  await a.write(DARLINGS, dar(darling('d1', 'as a has it')));
  await b.write(DARLINGS, dar(darling('d1', 'as b has it'), darling('d2', 'more here')));
  await settle(a, b);
  together(a, b);
  assert.deepEqual(darlingsOf(a), ['d1', 'd2']);
  const kept = [a, b].flatMap((d) => d.sync.clashes().map((c) => fs.readFileSync(path.join(d.root, ...c.kept!.split('/')), 'utf8')));
  const all = [a.read(DARLINGS)!, ...kept].join(' ');
  for (const words of ['as a has it', 'as b has it', 'more here']) assert.match(all, new RegExp(words));
});

test('Darlings that do not read as a list of entries give way whole, with the copy here kept aside', async (t) => {
  for (const odd of ['not json', '{"d1": 1}']) {
    const { a, b } = await two(t, { [DARLINGS]: dar('d1') });
    await a.write(DARLINGS, dar('a1', 'd1'));
    await b.write(DARLINGS, odd);
    await settle(a, b);
    together(a, b);
    assert.deepEqual(darlingsOf(a), ['a1', 'd1']);
    assert.deepEqual(b.sync.clashes().map((c) => fs.readFileSync(path.join(b.root, ...c.kept!.split('/')), 'utf8')), [odd]);
  }
});

test('Darlings with one id twice, or none, merge like the others', async (t) => {
  const bare = { text: 'no id', html: '<p>no id</p>' };
  const { a, b } = await two(t, { [DARLINGS]: dar('d1', bare) });
  await a.write(DARLINGS, dar('a1', 'd1', bare, { text: 'nor here' }));
  await b.write(DARLINGS, dar(darling('b1'), darling('b1', 'twice'), 'd1'));
  await settle(a, b);
  together(a, b);
  assert.deepEqual(JSON.parse(a.read(DARLINGS)!).map((e: { text: string }) => e.text).sort(), ['nor here', 'twice', 'words of a1', 'words of b1', 'words of d1']);
  assert.deepEqual([...a.sync.clashes(), ...b.sync.clashes()], []);
});

// Rule: a save with no answer changes nothing about that, whether it landed or not.
for (const kind of ['lost', 'drop'] as const) {
  test(`Darlings saved with ${kind === 'lost' ? 'the answer lost' : 'the save lost'}, then changed on both devices: each change counts once`, async (t) => {
    const { client } = await startServer(t, tempHoard(t));
    const [a, b] = [faulty(t, client.url), faulty(t, client.url)];
    await a.write(DARLINGS, dar('d1', 'd2'));
    await settle(a, b);
    await a.write(DARLINGS, dar('a1', 'd1')); // a1 in, d2 out
    a.faults.push({ kind, call: 'put', path: DARLINGS });
    await a.sync.tick();
    await b.sync.tick();
    await b.write(DARLINGS, dar('b1', ...JSON.parse(b.read(DARLINGS)!)));
    await b.sync.tick();
    await a.write(DARLINGS, dar('a2', 'd1', 'd2')); // a1 out again, d2 put back
    await settle(a, b);
    together(a, b);
    assert.deepEqual([...darlingsOf(a)].sort(), ['a2', 'b1', 'd1', 'd2']);
    assert.deepEqual([...a.sync.clashes(), ...b.sync.clashes()].map((c) => c.kind), []);
  });
}

// Rule: comments are entries too. What either device wrote while they were apart is on both, what either
// closed is gone unless the other changed it, and a comment's place and its words are changed apart.
const COMMENTS = 'book-a/stickies.json';
const comment = (id: string, text = `words of ${id}`, chapterId = 'c1') => ({ id, chapterId, text, resolved: false });
const com = (...entries: (string | object)[]) => json(entries.map((e) => (typeof e === 'string' ? comment(e) : e)));
const commentsOf = (d: Device): ReturnType<typeof comment>[] => JSON.parse(d.read(COMMENTS)!);
const agree = (a: Device, b: Device) => { assert.equal(a.read(COMMENTS), b.read(COMMENTS)); assert.deepEqual([a.sync.pending(), b.sync.pending()], [[], []]); };
const clashed = (...ds: Device[]) => ds.flatMap((d) => d.sync.clashes().map((c) => fs.readFileSync(path.join(d.root, ...c.kept!.split('/')), 'utf8')));

for (const [server, remote] of [['a server that merges', undefined], ['a server that refuses every stale save', refusing]] as const) {
  test(`comments added and closed on two devices while apart come to one list (${server})`, async (t) => {
    const { a, b } = await two(t, { [COMMENTS]: com('s1', 's2', 's3') }, remote);
    await a.write(COMMENTS, com('s1', 's3', 'a1'));
    await b.write(COMMENTS, com('s1', 's2', 'b1', 'b2'));
    await settle(a, b);
    agree(a, b);
    assert.deepEqual(commentsOf(a).map((c) => c.id).sort(), ['a1', 'b1', 'b2', 's1']);
    assert.equal(commentsOf(a)[0].id, 's1', 'the new ones are below the old, as when they are written');
    assert.deepEqual(clashed(a, b), [], 'nothing to tell the writer');
  });
}

test('the first comments of a book, written on two devices at once, are all in the list', async (t) => {
  const { a, b } = await two(t, { [BOOK]: book([]) });
  await a.write(COMMENTS, com('a1'));
  await b.write(COMMENTS, com('b1'));
  await settle(a, b);
  agree(a, b);
  assert.deepEqual(commentsOf(a).map((c) => c.id).sort(), ['a1', 'b1']);
});

test('a comment moved to another chapter on one device and rewritten on the other is both; one closed here and rewritten there stays', async (t) => {
  const { a, b } = await two(t, { [COMMENTS]: com('s1', 's2') });
  await a.write(COMMENTS, com(comment('s1', 'words of s1', 'c2')));
  await b.write(COMMENTS, com(comment('s1', 'new words'), comment('s2', 'more here')));
  await settle(a, b);
  agree(a, b);
  assert.deepEqual(commentsOf(a), [comment('s1', 'new words', 'c2'), comment('s2', 'more here')]);
});

test('a comment rewritten on both devices has one side in the list and the other kept aside', async (t) => {
  const { a, b } = await two(t, { [COMMENTS]: com('s1') });
  await a.write(COMMENTS, com(comment('s1', 'as a has it')));
  await b.write(COMMENTS, com(comment('s1', 'as b has it')));
  await settle(a, b);
  agree(a, b);
  const all = [a.read(COMMENTS)!, ...clashed(a, b)].join(' ');
  for (const words of ['as a has it', 'as b has it']) assert.match(all, new RegExp(words));
});

// app/footnotes.js reconcileMarks: a mark whose comment has not arrived gets an empty one
for (const first of ['the empty one', 'the words'] as const) {
  test(`an empty comment made for a mark whose comment had not arrived gives way to it, with ${first} on the server first`, async (t) => {
    const { a, b } = await two(t, { [COMMENTS]: com('s1') });
    await a.write(COMMENTS, com('s1', comment('n1', '', 'c2')));
    await b.write(COMMENTS, com('s1', comment('n1', 'what it says')));
    await settle(...(first === 'the empty one' ? [a, b] as const : [b, a] as const));
    agree(a, b);
    assert.deepEqual(commentsOf(a).map((c) => c.text), ['words of s1', 'what it says']);
    assert.deepEqual(clashed(a, b), []);
  });
}

for (const kind of ['lost', 'drop'] as const) {
  test(`comments saved with ${kind === 'lost' ? 'the answer lost' : 'the save lost'}, then changed on both devices: each change counts once`, async (t) => {
    const { client } = await startServer(t, tempHoard(t));
    const [a, b] = [faulty(t, client.url), faulty(t, client.url)];
    await a.write(COMMENTS, com('s1', 's2'));
    await settle(a, b);
    await a.write(COMMENTS, com('s1', 'a1')); // a1 in, s2 out
    a.faults.push({ kind, call: 'put', path: COMMENTS });
    await a.sync.tick();
    await b.sync.tick();
    await b.write(COMMENTS, com(...commentsOf(b), 'b1'));
    await b.sync.tick();
    await a.write(COMMENTS, com('s1', 's2', 'a2')); // a1 out again, s2 put back
    await settle(a, b);
    agree(a, b);
    assert.deepEqual(commentsOf(a).map((c) => c.id).sort(), ['a2', 'b1', 's1', 's2']);
    assert.deepEqual(clashed(a, b), []);
  });
}

// Rule: what is written after a save with no answer goes on top of that save, whether it landed or not
// and whether the device stopped in between: the save is never taken for the other device's change.
const REWRITES: { name: string; before: object[]; sent: object[]; after: object[]; there?: Partial<ReturnType<typeof comment>>; want: object[] }[] = [
  { name: 'words added to a new comment', before: [], sent: [comment('n1', 'the boat')], after: [comment('n1', 'the boat has two names')], want: [comment('n1', 'the boat has two names')] },
  { name: 'words added to an old comment', before: [comment('n1', 'boat')], sent: [comment('n1', 'the boat')], after: [comment('n1', 'the boat has two names')], want: [comment('n1', 'the boat has two names')] },
  { name: 'an old comment put back as it was', before: [comment('n1', 'boat')], sent: [comment('n1', 'the boat')], after: [comment('n1', 'boat')], want: [comment('n1', 'boat')] },
  { name: 'an old comment rewritten, then closed', before: [comment('n1', 'boat')], sent: [comment('n1', 'the boat')], after: [], want: [] },
  {
    name: 'words added to a comment the other device moved meanwhile', there: { chapterId: 'c2' },
    before: [comment('n1', 'boat')], sent: [comment('n1', 'the boat')], after: [comment('n1', 'the boat has two names')], want: [comment('n1', 'the boat has two names', 'c2')],
  },
];
const ENDINGS = [COMMENTS, DARLINGS].flatMap((file) => (['lost', 'drop'] as const).flatMap((kind) => [false, true].map((stopped) => ({ file, kind, stopped }))));
for (const { file, kind, stopped } of ENDINGS) {
  for (const { name, before, sent, after, there, want } of REWRITES) {
    test(`${path.basename(file)}, ${kind === 'lost' ? 'answer lost' : 'save lost'}${stopped ? ', then a restart' : ''}: ${name}`, async (t) => {
      const { client } = await startServer(t, tempHoard(t));
      const [a, b] = [faulty(t, client.url), faulty(t, client.url)];
      const old = comment('s1');
      await a.write(file, json([old, ...before]));
      await settle(a, b);
      await a.write(file, json([old, ...sent]));
      a.faults.push({ kind, call: 'put', path: file, times: 9 });
      await a.sync.tick();
      a.faults.length = 0;
      await b.sync.tick();
      const onB = JSON.parse(b.read(file)!) as { id: string }[];
      assert.equal(onB.length, 1 + (kind === 'lost' ? sent : before).length, 'the save landed, or did not, as meant');
      const from = comment('b1');
      await b.write(file, json([...onB.map((e) => (e.id === 'n1' ? { ...e, ...there } : e)), from]));
      await b.sync.tick();
      await a.write(file, json([old, ...after]));
      if (stopped) a.crash();
      await settle(a, b);
      assert.equal(a.read(file), b.read(file));
      const byId = (list: object[]) => [...list as { id: string }[]].sort((x, y) => (x.id < y.id ? -1 : 1));
      assert.deepEqual(byId(JSON.parse(a.read(file)!)), byId([old, from, ...want]));
      assert.deepEqual([...a.clashes(), ...b.clashes()], []);
    });
  }
}
