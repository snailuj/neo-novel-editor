import assert from 'node:assert/strict';
import test from 'node:test';
import { load, memoryStorage, testServer, type TestServer } from './store-support.ts';

const BOOK = 'book-tide';
const CH = `${BOOK}/chapters/ch-a.html`;
const listing = (...chapterOrder: string[]) => JSON.stringify({ id: BOOK, title: 'Tide', chapterOrder });
/** A server holding one book of one chapter. */
async function shelf(t: Parameters<typeof testServer>[0], words = '<p>The tide went out.</p>'): Promise<TestServer> {
  const server = await testServer(t);
  await server.put(`${BOOK}/book.json`, listing('ch-a'));
  await server.put(CH, words);
  return server;
}
const unsaved = async (server: TestServer) => {
  const names = (await server.paths()).filter((p) => p.startsWith('Unsaved/'));
  return Promise.all(names.map(async (name) => ({ name, words: (await server.text(name))! })));
};
const quiet = (t: { mock: { method(o: object, m: string, f: () => void): unknown } }) => {
  for (const level of ['warn', 'error', 'debug'] as const) t.mock.method(console, level, () => {});
};
const read = async (page: ReturnType<typeof load>, path = CH) => {
  const got = await page.files.read(path);
  return got && new TextDecoder().decode(got.bytes);
};

test('a chapter save lands, a new chapter is made, and nothing is left waiting', async (t) => {
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  assert.equal(await page.writes.chapter(BOOK, 'ch-a', '<p>The tide came in.</p>', was), true);
  assert.equal(await page.writes.chapter(BOOK, 'ch-new', '<p>Fresh.</p>', ''), true);
  assert.equal(await server.text(CH), '<p>The tide came in.</p>');
  assert.equal(await server.text(`${BOOK}/chapters/ch-new.html`), '<p>Fresh.</p>');
  assert.deepEqual(page.unsent.list(), []);
});

test('a save over words the page has not seen is handed back, writes nothing, and goes in once they are seen', async (t) => {
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  await server.put(CH, '<p>Written on the desk.</p>');
  assert.deepEqual(await page.writes.chapter(BOOK, 'ch-a', '<p>Written on the phone.</p>', was), { conflict: '<p>Written on the desk.</p>' });
  assert.equal(await server.text(CH), '<p>Written on the desk.</p>');
  assert.equal(await page.writes.chapter(BOOK, 'ch-a', '<p>Written on the phone.</p>', '<p>Written on the desk.</p>'), true);
  assert.equal(await server.text(CH), '<p>Written on the phone.</p>');
  assert.deepEqual(page.unsent.list(), []);
});

test('a chapter with no words on the server is written over without a conflict', async (t) => {
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  await server.put(CH, '<p><br></p>&nbsp;');
  assert.equal(await page.writes.chapter(BOOK, 'ch-a', '<p>Words.</p>', was), true);
  assert.equal(await server.text(CH), '<p>Words.</p>');
});

test('a page save that names nothing it saw keeps the server\'s words aside before going over them', async (t) => {
  const server = await shelf(t, '<p>For my mother.</p>');
  const page = load(server);
  assert.equal(await page.writes.chapter(BOOK, 'ch-a', '<p>For my father.</p>'), true);
  assert.equal(await server.text(CH), '<p>For my father.</p>');
  assert.deepEqual((await unsaved(server)).map((f) => f.words), ['<p>For my mother.</p>']);
  assert.equal(page.notices.length, 1);
});

test('a save whose answer is lost is one save: no conflict, no copy, and the next one goes in', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  page.net.loseAnswer((method) => method === 'PUT');
  await assert.rejects(page.writes.chapter(BOOK, 'ch-a', '<p>One.</p>', was), { name: 'SyncOffline' });
  assert.equal(await server.text(CH), '<p>One.</p>', 'the server had acted');
  // the page was told the save failed, so it still names the old words
  assert.equal(await page.writes.chapter(BOOK, 'ch-a', '<p>One. Two.</p>', was), true);
  assert.equal(await server.text(CH), '<p>One. Two.</p>');
  assert.deepEqual(await unsaved(server), []);
  assert.deepEqual(page.unsent.list(), []);
});

test('a lost answer resent finds the words there and leaves nothing waiting', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  page.net.loseAnswer((method) => method === 'PUT');
  await assert.rejects(page.writes.chapter(BOOK, 'ch-a', '<p>One.</p>', was));
  await page.writes.resend();
  assert.deepEqual(page.unsent.list(), []);
  assert.deepEqual(await unsaved(server), []);
  assert.equal(page.net.seen.filter((line) => line.startsWith('PUT')).length, 1);
});

test('words saved while the server cannot be reached stay in the browser and go in from the next load', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  const first = load(server, { storage });
  const was = (await read(first))!;
  first.net.down();
  await assert.rejects(first.writes.chapter(BOOK, 'ch-a', '<p>Out on the train.</p>', was), { name: 'SyncOffline' });
  await first.writes.resend();
  assert.equal(first.unsent.list().length, 1, 'a resend that reaches nothing loses nothing');
  const second = load(server, { storage, session: 'two' });
  await second.writes.resend();
  assert.equal(await server.text(CH), '<p>Out on the train.</p>');
  assert.deepEqual(second.unsent.list(), []);
  assert.deepEqual(second.notices, []);
});

test('a resend that finds other words keeps both and says where ours went', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  page.net.down();
  await assert.rejects(page.writes.chapter(BOOK, 'ch-a', '<p>Phone words.</p>', was));
  await server.put(CH, '<p>Desk words.</p>');
  page.net.up();
  await page.writes.resend();
  assert.equal(await server.text(CH), '<p>Desk words.</p>');
  const [kept, ...rest] = await unsaved(server);
  assert.deepEqual(rest, []);
  assert.match(kept.name, /^Unsaved\/book-tide-ch-a-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.html$/);
  assert.equal(kept.words, '<p>Phone words.</p>');
  assert.deepEqual(page.notices, [{ kind: 'parked', path: CH, file: kept.name }]);
  assert.deepEqual(page.unsent.list(), []);
});

test('a second tab sending what the first is still holding changes nothing more', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  const first = load(server, { storage });
  const was = (await read(first))!;
  first.net.down();
  await assert.rejects(first.writes.chapter(BOOK, 'ch-a', '<p>Typed in tab one.</p>', was));
  first.net.up();
  const second = load(server, { storage, session: 'two' });
  await Promise.all([second.writes.resend(), first.writes.resend()]);
  await first.writes.resend();
  assert.equal(await server.text(CH), '<p>Typed in tab one.</p>');
  assert.deepEqual(await unsaved(server), []);
  assert.deepEqual(first.unsent.list(), []);
});

test('words built on words not yet sent are judged against what the server last confirmed', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  page.net.down();
  await assert.rejects(page.writes.chapter(BOOK, 'ch-a', '<p>Half.</p>', was));
  await assert.rejects(page.writes.chapter(BOOK, 'ch-a', '<p>Half a line.</p>', '<p>Half.</p>'));
  page.net.up();
  assert.equal(await page.writes.chapter(BOOK, 'ch-a', '<p>Half a line, then all of it.</p>', '<p>Half a line.</p>'), true);
  assert.equal(await server.text(CH), '<p>Half a line, then all of it.</p>');
  assert.deepEqual(await unsaved(server), []);
});

test('leaving says saved only when the server holds these very words and nothing older waits', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  const page = load(server, { storage });
  const was = (await read(page))!;
  page.writes.saw(CH, was);
  assert.deepEqual(page.writes.keep(BOOK, 'ch-a', was), { saved: true });
  assert.deepEqual(page.writes.keep(BOOK, 'ch-a', '<p>Not sent yet.</p>'), { file: 'this browser' });
  assert.deepEqual(page.unsent.list().map((e) => e.words), ['<p>Not sent yet.</p>']);
  storage.full = true;
  assert.deepEqual(page.writes.keep(BOOK, 'ch-a', '<p>No room for this.</p>'), { lost: true });
});

test('leaving says saved while a send of these very words is to come from a window whose server answers, and never otherwise', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  // what the window has asked to save and not yet heard about
  let sending: string | undefined;
  const page = load(server, { storage, page: () => ({ busy: true, sending }) });
  const was = (await read(page))!;
  page.writes.saw(CH, was);
  const leave = (words: string) => page.writes.keep(BOOK, 'ch-a', words);
  sending = '<p>Typed just now.</p>';
  assert.deepEqual(leave('<p>Typed just now.</p>'), { saved: true });
  assert.deepEqual(page.unsent.list().map((e) => e.words), ['<p>Typed just now.</p>'], 'and the browser keeps them until the server has them');
  assert.deepEqual(leave('<p>Typed just now.</p>'), { saved: true }, 'asked again of the same words');
  assert.deepEqual(leave('<p>Typed since.</p>'), { file: 'this browser' }, 'the send to come holds older words');
  sending = undefined;
  assert.deepEqual(leave('<p>No send to come.</p>'), { file: 'this browser' });
  page.net.down();
  await assert.rejects(page.writes.chapter(BOOK, 'ch-a', '<p>Into the tunnel.</p>', was));
  sending = '<p>Into the tunnel.</p>';
  assert.deepEqual(leave('<p>Into the tunnel.</p>'), { file: 'this browser' }, 'the server did not answer');
  page.net.up();
  await page.files.refresh();
  assert.deepEqual(leave('<p>Into the tunnel.</p>'), { saved: true }, 'it answers again');
  storage.full = true;
  sending = '<p>No room for this.</p>';
  assert.deepEqual(leave('<p>No room for this.</p>'), { lost: true });
});

test('going back to the saved words is not undone by an older save still waiting', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  page.writes.saw(CH, was);
  page.net.down();
  await assert.rejects(page.writes.chapter(BOOK, 'ch-a', '<p>A change of mind.</p>', was));
  assert.deepEqual(page.writes.keep(BOOK, 'ch-a', was), { file: 'this browser' });
  page.net.up();
  await page.writes.resend();
  assert.equal(await server.text(CH), was);
  assert.deepEqual(page.unsent.list(), []);
});

test('words for a chapter the book no longer lists are put where they can be seen', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  page.net.down();
  await assert.rejects(page.writes.chapter(BOOK, 'ch-a', '<p>For a chapter now gone.</p>', was));
  await server.put(`${BOOK}/book.json`, listing('ch-b'));
  await server.remove(CH);
  page.net.up();
  await page.writes.resend();
  assert.equal(await server.text(CH), null);
  assert.deepEqual((await unsaved(server)).map((f) => f.words), ['<p>For a chapter now gone.</p>']);
});

test('a chapter the page shows with newer words sends those, and one it is saving is left alone', async (t) => {
  quiet(t);
  const server = await shelf(t);
  let shown = { busy: true, words: '<p>Shown.</p>' };
  const page = load(server, { page: () => shown });
  const was = (await read(page))!;
  page.net.down();
  await assert.rejects(page.writes.chapter(BOOK, 'ch-a', '<p>Older.</p>', was));
  page.net.up();
  await page.writes.resend();
  assert.equal(await server.text(CH), was, 'the page\'s own save is on its way');
  shown = { busy: false, words: '<p>Shown.</p>' };
  await page.writes.resend();
  assert.equal(await server.text(CH), '<p>Shown.</p>');
  assert.deepEqual(page.unsent.list(), []);
});

test('a delete keeps any words the window had not seen, from the server and from the browser', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  page.net.down();
  await assert.rejects(page.writes.chapter(BOOK, 'ch-a', '<p>Waiting words.</p>', was));
  await assert.rejects(page.writes.discardChapter(BOOK, 'ch-a', [was]), { name: 'SyncOffline' });
  assert.equal(page.unsent.list(CH).length, 1, 'nothing is dropped while the server cannot be asked');
  page.net.up();
  await server.put(CH, '<p>Added on the desk.</p>');
  await server.put(`${BOOK}/book.json`, listing()); // the app's list lets go of a chapter before its file goes
  assert.equal(await page.writes.discardChapter(BOOK, 'ch-a', [was]), true);
  assert.equal(await server.text(CH), null);
  assert.deepEqual((await unsaved(server)).map((f) => f.words).sort(), ['<p>Added on the desk.</p>', '<p>Waiting words.</p>']);
  assert.deepEqual(page.unsent.list(), []);
});

test('a delete of words the window saw leaves no copy, and a change arriving under it is still kept', async (t) => {
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  await server.put(`${BOOK}/book.json`, listing());
  page.net.before((method) => method === 'DELETE', () => server.put(CH, '<p>Just arrived.</p>'));
  await page.writes.discardChapter(BOOK, 'ch-a', [was]);
  assert.equal(await server.text(CH), null);
  assert.deepEqual((await unsaved(server)).map((f) => f.words), ['<p>Just arrived.</p>']);
});

test('a save that finds the file changed between the look and the write looks again', async (t) => {
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  page.net.before((method) => method === 'PUT', () => server.put(CH, '<p>Slipped in.</p>'));
  assert.deepEqual(await page.writes.chapter(BOOK, 'ch-a', '<p>Mine.</p>', was), { conflict: '<p>Slipped in.</p>' });
  assert.equal(await server.text(CH), '<p>Slipped in.</p>');
});

test('words a page is showing never take the place of what another page load is still waiting to send', async (t) => {
  quiet(t);
  const server = await shelf(t);
  const storage = memoryStorage();
  const other = load(server, { storage, session: 'other' });
  const was = (await read(other))!;
  other.net.down();
  await assert.rejects(other.writes.chapter(BOOK, 'ch-a', '<p>Typed in another tab.</p>', was));
  const page = load(server, { storage, page: () => ({ busy: false, words: was }) });
  await page.writes.resend();
  assert.equal(await server.text(CH), '<p>Typed in another tab.</p>');
  assert.deepEqual(page.unsent.list(), []);
});

test('a save is never reported saved on the strength of the copy this page holds', async (t) => {
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  await server.put(CH, '<p>Rewritten on the desk.</p>');
  // the very text the page was given, so its held copy says there is nothing to send
  assert.deepEqual(await page.writes.chapter(BOOK, 'ch-a', was, was), { conflict: '<p>Rewritten on the desk.</p>' });
  assert.equal(await server.text(CH), '<p>Rewritten on the desk.</p>');
});

test('a page save that names nothing it saw keeps no copy of words the page itself was given', async (t) => {
  const server = await shelf(t, '<p>For my mother.</p>');
  const page = load(server);
  page.writes.saw(CH, (await read(page))!);
  assert.equal(await page.writes.chapter(BOOK, 'ch-a', '<p>For my father.</p>'), true);
  assert.equal(await server.text(CH), '<p>For my father.</p>');
  assert.deepEqual(await unsaved(server), []);
});

test('two saves of a chapter arrive in the order they were asked for, the older never over the newer', async (t) => {
  const server = await shelf(t);
  const page = load(server);
  const was = (await read(page))!;
  // the first is slow on the way there
  page.net.before((method) => method === 'PUT', () => new Promise((resolve) => setTimeout(resolve, 200)));
  const first = page.writes.chapter(BOOK, 'ch-a', '<p>One.</p>', was);
  const second = page.writes.chapter(BOOK, 'ch-a', '<p>One.</p><p>Two.</p>', '<p>One.</p>');
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(await server.text(CH), '<p>One.</p><p>Two.</p>');
  assert.deepEqual(await unsaved(server), []);
});
