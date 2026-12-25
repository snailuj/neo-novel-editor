// How words wait in the browser and go: one that cannot be sent holds up no other, one the server
// refuses is not sent again as it is, and those of a page that is still open are left to it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { load, memoryStorage, net, testServer, type TestServer } from './store-support.ts';

const BOOK = 'book-tide';
const at = (n: number) => `${BOOK}/chapters/c${n}.html`;
const quiet = (t: { mock: { method(o: object, m: string, f: () => void): unknown } }) => {
  for (const level of ['warn', 'debug'] as const) t.mock.method(console, level, () => {});
  return t.mock.method(console, 'error', () => {}) as { mock: { callCount(): number } };
};
async function shelf(t: Parameters<typeof testServer>[0], options = {}): Promise<TestServer> {
  const server = await testServer(t, options);
  for (const n of [1, 2, 3]) await server.put(at(n), `<p>${n}</p>`);
  await server.put(`${BOOK}/book.json`, JSON.stringify({ id: BOOK, title: 'Tide', chapterOrder: ['c1', 'c2', 'c3'] }));
  return server;
}
/** A page with new words waiting for each of three chapters. */
async function threeWaiting(server: TestServer, options: Parameters<typeof load>[1] = {}) {
  const page = load(server, options);
  await page.files.refresh();
  for (const n of [1, 2, 3]) page.unsent.add({ kind: 'chapter', path: at(n), words: `<p>${n} new</p>`, base: `<p>${n}</p>` });
  return page;
}
const held = (server: TestServer) => Promise.all([1, 2, 3].map((n) => server.text(at(n))));

test('one chapter that cannot be read or sent holds up no other, and is logged once', async (t) => {
  const errors = quiet(t);
  const server = await shelf(t);
  const network = net();
  const page = await threeWaiting(server, { network: { ...network, fetch: async (input, init) => {
    if (String(input).endsWith('/c1.html')) return new Response('by hand', { headers: { etag: `"${'f'.repeat(40)}"` } });
    if (String(input).endsWith('/c2.html') && init?.method === 'PUT') throw new DOMException('too slow', 'TimeoutError');
    return network.fetch(input, init);
  } } });
  for (let round = 0; round < 3; round++) await page.writes.resend();
  assert.deepEqual(await held(server), ['<p>1</p>', '<p>2</p>', '<p>3 new</p>']);
  assert.deepEqual(page.unsent.list().map((e) => e.path), [at(1), at(2)]);
  assert.equal(errors.mock.callCount(), 2);
  assert.equal(page.files.online, true);
});

test('a server that does not answer is asked for one waiting file, not for each', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = await threeWaiting(server);
  page.net.down();
  page.net.seen.length = 0;
  await page.writes.resend();
  assert.deepEqual(page.net.seen, [`GET /v1/files/${at(1)}`, 'GET /v1/state']);
  assert.equal(page.files.online, false);
  assert.equal(page.unsent.list().length, 3);
});

test('words the server refuses are sent again when they change or the page is opened again, and not before', async (t) => {
  quiet(t);
  const server = await shelf(t, { bodyLimit: 2000 });
  const storage = memoryStorage();
  const page = load(server, { storage });
  await page.files.refresh();
  page.writes.titled(BOOK, 'Tide');
  const long = `<p>${'x'.repeat(3000)}</p>`;
  const save = (words: string) => page.writes.chapter(BOOK, 'c1', words, '<p>1</p>');
  const puts = () => page.net.seen.filter((line) => line.startsWith('PUT')).length;
  await assert.rejects(save(long), { name: 'Refusal', status: 413 });
  assert.deepEqual(page.writes.waits().refused, [{ kind: 'chapter', path: at(1), name: 'Tide', status: 413, code: 'too_large', stored: true }]);
  assert.equal(page.writes.waits().since, null, 'nothing is about to be sent');
  for (let round = 0; round < 3; round++) await page.writes.resend();
  await assert.rejects(save(long), { name: 'Refusal' });
  assert.equal(puts(), 1);
  const later = load(server, { storage, session: 'two' });
  await later.writes.resend();
  assert.equal(later.net.seen.filter((line) => line.startsWith('PUT')).length, 1);
  assert.equal(later.writes.waits().refused.length, 1);
  assert.equal(await save('<p>1 cut down</p>'), true);
  assert.equal(await server.text(at(1)), '<p>1 cut down</p>');
  assert.deepEqual(page.writes.waits().refused, []);
});

test('a page still open is left to send its own new chapter, and one that is gone has it sent for it', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  const [one, two] = [load(server, { storage, session: 'A' }), load(server, { storage, session: 'B' })];
  one.unsent.beat();
  await two.files.refresh();
  // the other page's round comes while the save is on its way, before any list names the chapter
  one.net.before((method, path) => method === 'PUT' && path.endsWith('/c9.html'), () => two.writes.resend());
  assert.equal(await one.writes.chapter(BOOK, 'c9', '<p>A new chapter.</p>'), true);
  assert.deepEqual([two.notices, (await server.paths()).filter((p) => p.startsWith('Unsaved/'))], [[], []]);
  one.net.down();
  await assert.rejects(one.writes.chapter(BOOK, 'c1', '<p>1 new</p>', '<p>1</p>'));
  await two.writes.resend();
  assert.equal((await held(server))[0], '<p>1</p>');
  for (let looks = 0; looks < 5; looks++) two.unsent.look(); // the first page was killed, and says nothing any more
  await two.writes.resend();
  assert.equal((await held(server))[0], '<p>1 new</p>');
});

test('sending another page\'s words leaves this page\'s own waiting for the same chapter', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  const gone = load(server, { storage, session: 'gone' });
  for (const words of ['a', 'b', 'c']) gone.unsent.add({ kind: 'chapter', path: at(1), words: `<p>1 ${words}</p>`, base: '<p>1</p>' });
  let busy = true;
  const page = load(server, { storage, page: (entry) => (entry.by === 'one' ? { busy } : null) });
  page.unsent.add({ kind: 'chapter', path: at(1), words: '<p>1 mine</p>', base: '<p>1</p>' });
  await page.writes.resend();
  assert.equal((await held(server))[0], '<p>1 c</p>');
  assert.deepEqual(page.unsent.list().map((e) => e.words), ['<p>1 mine</p>']);
  busy = false;
  await page.writes.resend();
  const kept = (await server.paths()).filter((p) => p.startsWith('Unsaved/'));
  assert.deepEqual(await Promise.all(kept.map((p) => server.text(p))), ['<p>1 mine</p>']);
});

test('what is kept while the writer types is sent by the next load, and goes when a save lands or the typing is undone', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  const page = load(server, { storage });
  await page.files.refresh();
  page.writes.saw(at(1), '<p>1</p>');
  const typed = (words: string) => page.writes.snapshot(BOOK, 'c1', words);
  const waiting = () => page.unsent.list().map((e) => e.words);
  page.net.seen.length = 0;
  typed('<p>1 a</p>');
  typed('<p>1 a b</p>');
  typed('<p>1 a b</p>');
  assert.deepEqual(waiting(), ['<p>1 a b</p>']);
  assert.deepEqual(page.net.seen, []);
  page.writes.unsnap(BOOK, 'c1', '<p>1</p>');
  assert.deepEqual(waiting(), []);
  typed('<p>1 c</p>');
  assert.equal(await page.writes.chapter(BOOK, 'c1', '<p>1 c d</p>', '<p>1</p>'), true);
  assert.deepEqual(waiting(), []);
  typed('<p>1 c d e</p>');
  assert.equal(await server.text(at(1)), '<p>1 c d</p>');
  await load(server, { storage, session: 'two' }).writes.resend();
  assert.equal(await server.text(at(1)), '<p>1 c d e</p>');
});

test('typing undone after a save whose answer was lost still puts the server right', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const shown = '<p>1</p>';
  const page = load(server, { page: () => ({ busy: false, words: shown }) });
  await page.files.refresh();
  page.writes.saw(at(1), shown);
  page.net.loseAnswer((method) => method === 'PUT');
  await assert.rejects(page.writes.chapter(BOOK, 'c1', '<p>1 oops</p>', '<p>1</p>'));
  page.writes.unsnap(BOOK, 'c1', shown);
  await page.writes.resend();
  assert.equal(await server.text(at(1)), '<p>1</p>');
  assert.deepEqual(page.unsent.list(), []);
});

test('words from a build that kept them in another shape are put where they can be seen', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  storage.setItem(`neo-unsent:${at(1)}`, JSON.stringify({ bookId: BOOK, chId: 'c1', html: '<p>1 from before</p>', expected: '<p>1</p>', at: 2 }));
  storage.setItem(`neo-unsent:${at(2)}`, JSON.stringify({ bookId: BOOK, chId: 'c2', html: '<p>2</p>', at: 3 }));
  const page = load(server, { storage });
  await page.writes.resend();
  const [kept, ...rest] = (await server.paths()).filter((p) => p.startsWith('Unsaved/'));
  assert.deepEqual([await server.text(kept!), rest, page.notices.length, storage.length], ['<p>1 from before</p>', [], 1, 0]);
  assert.deepEqual(await held(server), ['<p>1</p>', '<p>2</p>', '<p>3</p>']);
});

test('words from before the clock was put back are the ones that have waited longest', async (t) => {
  const server = await shelf(t);
  let now = 10_000_000;
  const page = load(server, { clock: () => now });
  const add = (n: number) => page.unsent.add({ kind: 'chapter', path: at(n), words: `<p>${n} new</p>`, base: null }).entry;
  add(1);
  now += 1000;
  add(2);
  assert.equal(page.writes.waits().since, 10_000_000);
  now -= 3_600_000;
  add(3);
  assert.equal(page.writes.waits().since, 10_000_000);
});
