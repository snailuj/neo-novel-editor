import assert from 'node:assert/strict';
import test from 'node:test';
import { load, memoryStorage, testServer, type TestServer } from './store-support.ts';

const BOOK = 'book-tide';
const NOTES = `${BOOK}/notes.html`;
const STICKIES = `${BOOK}/stickies.json`;
const LIST = `${BOOK}/book.json`;
async function shelf(t: Parameters<typeof testServer>[0]): Promise<TestServer> {
  const server = await testServer(t);
  await server.put(LIST, JSON.stringify({ id: BOOK, title: 'Tide', chapterOrder: ['ch-a'] }));
  await server.put(`${BOOK}/chapters/ch-a.html`, '<p>One.</p>');
  return server;
}
const quiet = (t: { mock: { method(o: object, m: string, f: () => void): unknown } }) => {
  for (const level of ['warn', 'error', 'debug'] as const) t.mock.method(console, level, () => {});
};
const unsaved = async (server: TestServer) => {
  const names = (await server.paths()).filter((p) => p.startsWith('Unsaved/'));
  return Promise.all(names.map(async (name) => ({ name, words: (await server.text(name))! })));
};
const notes = (...ids: string[]) => ids.map((id) => ({ id, text: `about ${id}` }));
const compact = (value: unknown) => JSON.stringify(value);

test('a page of notes written over words it has not seen keeps them beside it, each different one once', async (t) => {
  const server = await shelf(t);
  await server.put(NOTES, 'first notes');
  const page = load(server);
  page.writes.saw(NOTES, 'first notes');
  await server.put(NOTES, 'desk notes');
  assert.deepEqual(await page.writes.aux(BOOK, 'notes', 'phone notes', 'first notes'), { kept: 'notes.html.bak' });
  await server.put(NOTES, 'desk notes again');
  assert.deepEqual(await page.writes.aux(BOOK, 'notes', 'phone notes 2', 'phone notes'), { kept: 'notes.html.bak2' });
  await server.put(NOTES, 'desk notes');
  assert.deepEqual(await page.writes.aux(BOOK, 'notes', 'phone notes 3', 'phone notes 2'), { kept: 'notes.html.bak' });
  assert.equal(await server.text(NOTES), 'phone notes 3');
  assert.equal(await server.text(`${NOTES}.bak`), 'desk notes');
  assert.equal(await server.text(`${NOTES}.bak2`), 'desk notes again');
  assert.equal(await server.text(`${NOTES}.bak3`), null);
  assert.equal(await page.writes.aux(BOOK, 'notes', 'phone notes 4', 'phone notes 3'), true);
});

test('a page of notes waiting while another device wrote it goes to Unsaved, and theirs stays', async (t) => {
  quiet(t);
  const server = await shelf(t);
  await server.put(NOTES, 'first notes');
  const page = load(server);
  page.writes.saw(NOTES, 'first notes');
  page.net.down();
  await assert.rejects(page.writes.aux(BOOK, 'notes', 'phone notes', 'first notes'));
  await server.put(NOTES, 'desk notes');
  page.net.up();
  await page.writes.resend();
  assert.equal(await server.text(NOTES), 'desk notes');
  assert.deepEqual((await unsaved(server)).map((f) => f.words), ['phone notes']);
  assert.deepEqual(page.unsent.list(), []);
});

test('two devices\' additions to one list both stay, and no copy is made', async (t) => {
  const server = await shelf(t);
  await server.put(STICKIES, compact(notes('a')));
  const page = load(server);
  await server.put(STICKIES, compact(notes('a', 'desk')));
  assert.deepEqual(await page.writes.json(STICKIES, compact(notes('a', 'phone')), compact(notes('a'))), { done: 'saved' });
  assert.deepEqual((await server.json(STICKIES)).map((n: { id: string }) => n.id), ['a', 'phone', 'desk']);
  assert.equal(await server.text(STICKIES), JSON.stringify(await server.json(STICKIES), null, 2));
  assert.deepEqual(await unsaved(server), []);
});

test('where both changed one value the page\'s stands, and the server\'s whole copy is kept before it goes', async (t) => {
  const server = await shelf(t);
  const was = compact(notes('a'));
  const theirs = compact([{ id: 'a', text: 'from the desk' }]);
  await server.put(STICKIES, theirs);
  const page = load(server);
  let keptFirst: string[] = [];
  page.net.before((method, path) => method === 'PUT' && path.endsWith('stickies.json'), async () => { keptFirst = (await unsaved(server)).map((f) => f.words); });
  await page.writes.json(STICKIES, compact([{ id: 'a', text: 'from the phone' }]), was);
  assert.deepEqual(keptFirst, [theirs]);
  assert.equal((await server.json(STICKIES))[0].text, 'from the phone');
  const [kept] = await unsaved(server);
  assert.match(kept.name, /^Unsaved\/book-tide-stickies-[-0-9TZ]+\.json$/);
  assert.deepEqual(page.notices, [{ kind: 'kept', path: STICKIES, file: kept.name }]);
});

test('a list that nothing is known to come from is merged with the server\'s, never written over it', async (t) => {
  const server = await shelf(t);
  await server.put(STICKIES, compact(notes('desk')));
  const page = load(server);
  await page.writes.json(STICKIES, compact(notes('phone')), null);
  assert.deepEqual((await server.json(STICKIES)).map((n: { id: string }) => n.id).sort(), ['desk', 'phone']);
});

test('an entry taken out after a lost answer stays out', async (t) => {
  quiet(t);
  const server = await shelf(t);
  await server.put(STICKIES, compact([]));
  const page = load(server);
  page.net.loseAnswer((method) => method === 'PUT');
  await assert.rejects(page.writes.json(STICKIES, compact(notes('a', 'b')), compact([])));
  await page.writes.json(STICKIES, compact(notes('a')), compact([]));
  assert.deepEqual((await server.json(STICKIES)).map((n: { id: string }) => n.id), ['a']);
});

test('a list the server holds but cannot be read is never written over', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  await server.put(STICKIES, '[{"id": "a",');
  const page = load(server, { storage });
  await assert.rejects(page.writes.json(STICKIES, compact(notes('phone')), null), /\[store:unreadable\]/);
  await load(server, { storage, session: 'two' }).writes.resend();
  assert.equal(await server.text(STICKIES), '[{"id": "a",');
  const [kept] = await unsaved(server);
  assert.deepEqual(JSON.parse(kept.words), notes('phone'));
});

test('a book list save names the chapters the page never heard of and writes nothing', async (t) => {
  const server = await shelf(t);
  const page = load(server);
  const was = (await server.text(LIST))!;
  await server.put(LIST, compact({ id: BOOK, title: 'Tide', chapterOrder: ['ch-a', 'ch-desk'] }));
  const mine = compact({ id: BOOK, title: 'Tide and Time', chapterOrder: ['ch-a'] });
  assert.deepEqual(await page.writes.json(LIST, mine, compact(JSON.parse(was)), ['ch-a']), { done: 'unseen', unseen: ['ch-desk'] });
  assert.equal((await server.json(LIST)).title, 'Tide');
  assert.deepEqual(await page.writes.json(LIST, mine, compact(JSON.parse(was)), ['ch-a', 'ch-desk']), { done: 'saved' });
  assert.deepEqual((await server.json(LIST)).chapterOrder, ['ch-a', 'ch-desk']);
  assert.equal((await server.json(LIST)).title, 'Tide and Time');
});

test('a waiting list for a book deleted elsewhere does not bring the book back', async (t) => {
  quiet(t);
  const server = await shelf(t);
  await server.put(STICKIES, compact(notes('a')));
  const page = load(server);
  page.net.down();
  await assert.rejects(page.writes.json(STICKIES, compact(notes('a', 'phone')), compact(notes('a'))));
  await assert.rejects(page.writes.json(LIST, compact({ id: BOOK, chapterOrder: ['ch-a'] }), compact({ id: BOOK, chapterOrder: [] })));
  await server.remove(STICKIES);
  await server.remove(LIST);
  page.net.up();
  await page.writes.resend();
  assert.equal(await server.text(LIST), null);
  assert.equal(await server.text(STICKIES), null);
  assert.equal((await unsaved(server)).length, 2);
  assert.deepEqual(page.unsent.list(), []);
});

test('two devices looking differently is no clash in the library list', async (t) => {
  const server = await shelf(t);
  const was = compact({ shelves: [], pageTheme: 'paper', author: 'A' });
  await server.put('library.json', compact({ shelves: [], pageTheme: 'night', author: 'A' }));
  const page = load(server);
  await page.writes.json('library.json', compact({ shelves: [], pageTheme: 'light', author: 'A' }), was);
  assert.equal((await server.json('library.json')).pageTheme, 'light');
  assert.deepEqual(await unsaved(server), []);
});

test('an unsent chapter is sent after the book list that names it', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = load(server);
  const was = (await server.text(LIST))!;
  page.net.down();
  await assert.rejects(page.writes.chapter(BOOK, 'ch-new', '<p>A new chapter.</p>', ''));
  await assert.rejects(page.writes.json(LIST, compact({ id: BOOK, title: 'Tide', chapterOrder: ['ch-a', 'ch-new'] }), compact(JSON.parse(was))));
  page.net.up();
  await page.writes.resend();
  assert.equal(await server.text(`${BOOK}/chapters/ch-new.html`), '<p>A new chapter.</p>');
  assert.deepEqual(await unsaved(server), []);
});

test('a second save waits for the first, and both changes arrive', async (t) => {
  const server = await shelf(t);
  await server.put(STICKIES, compact([]));
  const page = load(server);
  const first = page.writes.json(STICKIES, compact(notes('a')), compact([]));
  const second = page.writes.json(STICKIES, compact(notes('a', 'b')), compact([]));
  await Promise.all([first, second]);
  assert.deepEqual((await server.json(STICKIES)).map((n: { id: string }) => n.id), ['a', 'b']);
  assert.deepEqual(await unsaved(server), []);
});

test('a value changed twice before the first save lands is the page\'s own, with no copy and no notice', async (t) => {
  const server = await shelf(t);
  await server.put(STICKIES, compact([{ id: 'a', text: 'start' }]));
  const page = load(server);
  const was = compact([{ id: 'a', text: 'start' }]);
  const first = page.writes.json(STICKIES, compact([{ id: 'a', text: 'once' }]), was);
  const second = page.writes.json(STICKIES, compact([{ id: 'a', text: 'twice' }]), was);
  await Promise.all([first, second]);
  assert.deepEqual(await server.json(STICKIES), [{ id: 'a', text: 'twice' }]);
  assert.deepEqual(await unsaved(server), []);
  assert.deepEqual(page.notices, []);
});
