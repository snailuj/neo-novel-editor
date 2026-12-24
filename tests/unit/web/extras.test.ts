import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { extraCalls } from '../../../src/web/extras.ts';
import { testServer } from './store-support.ts';

const JSZip = createRequire(import.meta.url)('jszip');
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

function page(url = 'http://127.0.0.1:9') {
  const said: string[] = [];
  const saved: { name: string; blob: Blob }[] = [];
  const posts: { url: string; body: string }[] = [];
  const calls = extraCalls({
    t: (text) => text,
    say: (message) => said.push(message),
    save: (name, blob) => saved.push({ name, blob }),
    zip: () => new JSZip(),
    post: async (path, init) => { posts.push({ url: path, body: String(init.body) }); return fetch(url + path, init); },
  });
  return { calls, said, saved, posts };
}

test('a text export is downloaded under the book\'s name with the format as its ending', async () => {
  const { calls, saved } = page();
  assert.equal(await calls.exportSave({ format: 'md', defaultName: 'Tide', content: '# Tide — é' }), 'Tide.md');
  assert.equal(await calls.exportSave({ format: 'jpg', defaultName: 'Tide-cover', content: Buffer.from([255, 216, 7, 0, 9]).toString('base64'), base64: true }), 'Tide-cover.jpg');
  assert.deepEqual(saved.map((f) => f.name), ['Tide.md', 'Tide-cover.jpg']);
  assert.equal(await saved[0].blob.text(), '# Tide — é');
  assert.deepEqual([...new Uint8Array(await saved[1].blob.arrayBuffer())], [255, 216, 7, 0, 9]);
});

test('an export of many files is downloaded as one zip holding each of them', async () => {
  const { calls, saved } = page();
  const zipEntries = [{ path: 'mimetype', content: 'application/epub+zip', store: true }, { path: 'OEBPS/one.xhtml', content: '<p>one</p>' }, { path: 'OEBPS/pic.png', content: Buffer.from([1, 2, 3, 250]).toString('base64'), base64: true }];
  assert.equal(await calls.exportSave({ format: 'epub', defaultName: 'Tide', zipEntries }), 'Tide.epub');
  const zip = await JSZip.loadAsync(await saved[0].blob.arrayBuffer());
  assert.equal(await zip.file('OEBPS/one.xhtml').async('string'), '<p>one</p>');
  assert.deepEqual([...await zip.file('OEBPS/pic.png').async('uint8array')], [1, 2, 3, 250]);
  assert.equal(saved[0].blob.type, 'application/epub+zip');
});

test('what only the desktop makes is said to be there, after anything the app says, and nothing is saved', async () => {
  const { calls, said, saved } = page();
  assert.equal(await calls.exportSave({ format: 'pdf', defaultName: 'Tide', content: '<html>' }), null);
  assert.equal(await calls.printManuscript(), null);
  assert.equal(await calls.printPaperback(), null);
  assert.deepEqual(await calls.emailDraft(), { ok: false });
  assert.deepEqual(said, [], 'not before the app has spoken');
  await tick();
  assert.equal(said.length, 4);
  assert.match(said.join('|'), /PDFs are made on the desktop.*Email is on the desktop. Nothing was sent/);
  assert.deepEqual(saved, []);
  assert.equal(await calls.appVersion(), 'Neohoard in a browser');
});

test('an error the page reports reaches the server\'s log, cut to what it takes, and reporting never throws', async (t) => {
  const printed = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  const server = await testServer(t);
  const { calls, posts } = page(server.url);
  await calls.logError(`"é\n`.repeat(9000));
  assert.equal(posts[0].url, '/v1/log');
  assert.ok(Buffer.byteLength(posts[0].body) <= 8192);
  assert.ok(JSON.parse(posts[0].body).message.startsWith('"é\n"é'));
  const answer = await fetch(server.url + '/v1/log', { method: 'POST', body: posts[0].body, headers: { 'Content-Type': 'application/json' } });
  assert.equal(answer.status, 200);
  assert.ok(printed.mock.callCount() > 0);
  await page().calls.logError(new Error('no server there'));
});
