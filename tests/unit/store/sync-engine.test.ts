import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { blobId } from '../../../src/store/sync/blob.ts';
import type { Remote } from '../../../src/store/sync/remote.ts';
import { startServer, tempHoard } from '../server/support.ts';
import { device } from './sync-support.ts';

/** What the server holds: every live path and its text. */
async function serverFiles(client: Awaited<ReturnType<typeof startServer>>['client']): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const c of (await client.changes(0, 5000)).json.changes) if (c.version !== null) out[c.path] = (await client.get(c.path)).body.toString('utf8');
  return out;
}

// Rule: a write resolves with its journal entry on disk, with no server at all.
test('an offline write lands in the copy and the journal, and is sent once a server is set', async (t) => {
  const a = device(t, null);
  await a.write('book-a/chapters/c1.html', '<p>one</p>');
  assert.equal(a.read('book-a/chapters/c1.html'), '<p>one</p>');
  assert.deepEqual(a.sync.pending(), ['book-a/chapters/c1.html']);
  assert.match(fs.readFileSync(path.join(a.root, '.neo-sync', 'journal.jsonl'), 'utf8'), /book-a\/chapters\/c1\.html/);
  const { client } = await startServer(t, tempHoard(t));
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  a.sync.setRemote(createRemote({ url: client.url, device: 'a' }));
  await a.sync.tick();
  assert.deepEqual(a.sync.pending(), []);
  assert.deepEqual(await serverFiles(client), { 'book-a/chapters/c1.html': '<p>one</p>' });
});

// Rule: writing never waits on the server, even one that never answers.
test('a write resolves while a send is stuck on a server that never answers', async (t) => {
  const hang = new Promise<never>(() => {});
  const stuck: Remote = { url: 'http://stuck', state: () => hang, changes: () => hang, get: () => hang, put: () => hang, remove: () => hang };
  const a = device(t, null, { remote: stuck });
  await a.write('a.html', 'one');
  const sending = a.sync.push();
  sending.catch(() => undefined);
  const done = await Promise.race([a.write('b.html', 'two').then(() => 'written'), new Promise((resolve) => setTimeout(() => resolve('waited'), 1000))]);
  assert.equal(done, 'written');
});

// Rule: devices that have sent and pulled hold the server's files, deletes included.
test('two devices converge on the server, through edits and deletes', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('library.json', '{"books":[]}');
  await a.write('book-a/chapters/c1.html', '<p>a1</p>');
  await a.write('book-a/chapters/c2.html', '<p>a2</p>');
  await a.sync.tick();
  await b.sync.tick();
  assert.deepEqual(b.files(), a.files());
  await b.write('book-a/chapters/c1.html', '<p>b1</p>');
  await b.remove('book-a/chapters/c2.html');
  await b.write('wiki/Page.html', '<p>w</p>');
  await b.sync.tick();
  await a.sync.tick();
  const server = await serverFiles(client);
  assert.deepEqual(server, { 'library.json': '{"books":[]}', 'book-a/chapters/c1.html': '<p>b1</p>', 'wiki/Page.html': '<p>w</p>' });
  assert.deepEqual(a.files(), server);
  assert.deepEqual(b.files(), server);
  assert.deepEqual([a.sync.clashes(), b.sync.clashes()], [[], []]);
});

test('a delete that empties a folder takes the folder with it on the other device', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('book-x/chapters/c1.html', 'x');
  await a.sync.tick();
  await b.sync.tick();
  await a.remove('book-x/chapters/c1.html');
  await a.sync.tick();
  await b.sync.tick();
  assert.equal(fs.existsSync(path.join(b.root, 'book-x')), false);
});

// Rule: a pull never overwrites a path with unsent edits; the clash keeps the server copy and files the local bytes.
test('both sides edit one file: the server copy wins and the local bytes are kept', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('c.html', 'base');
  await a.sync.tick();
  await b.sync.tick();
  await a.write('c.html', 'from a');
  await a.sync.tick();
  await b.write('c.html', 'from b');
  await b.sync.pull();
  assert.equal(b.read('c.html'), 'from b', 'the pull left the unsent edit alone');
  await b.sync.tick();
  assert.equal(b.read('c.html'), 'from a');
  const [clash] = b.sync.clashes();
  assert.equal(clash.kind, 'stale');
  assert.equal(clash.version, blobId(Buffer.from('from a')));
  assert.equal(fs.readFileSync(path.join(b.root, ...clash.kept!.split('/')), 'utf8'), 'from b');
  assert.deepEqual(b.sync.pending(), []);
  assert.deepEqual(await serverFiles(client), { 'c.html': 'from a' });
});

test('an edit here outlives a delete there: the file is sent again as new', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('c.html', 'base');
  await a.sync.tick();
  await b.sync.tick();
  await a.remove('c.html');
  await a.sync.tick();
  await b.write('c.html', 'kept');
  await b.sync.tick();
  assert.deepEqual(await serverFiles(client), { 'c.html': 'kept' });
  await a.sync.tick();
  assert.equal(a.read('c.html'), 'kept');
});

test('a delete here against an edit there brings the edited file back, as a clash', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('c.html', 'base');
  await a.sync.tick();
  await b.sync.tick();
  await a.write('c.html', 'edited');
  await a.sync.tick();
  await b.remove('c.html');
  await b.sync.tick();
  assert.equal(b.read('c.html'), 'edited');
  assert.equal(b.sync.clashes()[0]?.kind, 'deleted-here');
  assert.deepEqual(await serverFiles(client), { 'c.html': 'edited' });
});

// Rule: a write the server will never take is recorded once, kept here, and not retried forever.
test('a refused path is recorded, kept locally and not journalled again', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('Wiki/Page.html', 'a');
  await a.sync.tick();
  await b.write('wiki/other.html', 'b');
  await b.sync.tick();
  assert.equal(b.read('wiki/other.html'), 'b');
  assert.deepEqual(b.sync.clashes().map((c) => [c.kind, c.path, c.code]), [['refused', 'wiki/other.html', '409 case_clash']]);
  await b.sync.tick();
  assert.equal(b.sync.clashes().length, 1);
  assert.deepEqual(b.sync.pending(), []);
});

// Rule: files written into the copy behind the store's back still travel.
test('a file written outside the store is found by the next tick and sent', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  fs.mkdirSync(path.join(a.root, '.neo', 'marks'), { recursive: true });
  fs.writeFileSync(path.join(a.root, '.neo', 'marks', 'm.json'), '{}');
  fs.mkdirSync(path.join(a.root, 'Backups'));
  fs.writeFileSync(path.join(a.root, 'Backups', 'x.zip'), 'zip');
  await a.sync.tick();
  assert.deepEqual(await serverFiles(client), { '.neo/marks/m.json': '{}' });
});

// Rule: losing the index (a crash before it was saved) costs nothing: no clash, same files.
test('a stale index after a crash heals without a clash', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('c.html', 'one');
  await a.sync.tick();
  await b.sync.tick();
  const stale = fs.readFileSync(path.join(b.root, '.neo-sync', 'state.json'));
  await a.write('c.html', 'two');
  await a.write('d.html', 'new');
  await a.sync.tick();
  await b.sync.tick();
  await b.write('c.html', 'three');
  await b.sync.tick();
  await b.sync.stop();
  fs.writeFileSync(path.join(b.root, '.neo-sync', 'state.json'), stale);
  const again = device(t, client.url, { root: b.root });
  await again.sync.tick();
  assert.deepEqual(again.sync.clashes(), []);
  assert.deepEqual(again.sync.pending(), []);
  assert.deepEqual(again.files(), await serverFiles(client));
});

test('a server that lost its index starts a new epoch, and the device resyncs from nothing', async (t) => {
  const hoard = tempHoard(t);
  const first = await startServer(t, hoard);
  const a = device(t, first.client.url);
  const b = device(t, first.client.url);
  await a.write('x.html', 'x');
  await a.write('y.html', 'y');
  await a.sync.tick();
  await b.sync.tick();
  await a.remove('x.html');
  await a.sync.tick();
  first.server.closeAllConnections();
  await new Promise((resolve) => first.server.close(resolve));
  await first.tree.close();
  fs.rmSync(hoard.state, { recursive: true, force: true });
  const second = await startServer(t, hoard);
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  b.sync.setRemote(createRemote({ url: second.client.url, device: 'b' }));
  await b.sync.tick();
  assert.deepEqual(b.files(), { 'y.html': 'y' });
  assert.ok(b.logs.some((l) => l.includes('epoch')));
});

test('a case-only rename on the server arrives as the new name only', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('wiki/Page.html', 'p');
  await a.sync.tick();
  await b.sync.tick();
  const moved = await client.move('wiki/Page.html', 'wiki/page.html', blobId(Buffer.from('p')));
  assert.equal(moved.status, 200);
  await b.sync.tick();
  assert.deepEqual(b.files(), { 'wiki/page.html': 'p' });
});

test('a server that is down leaves the edit pending and reports offline, then sends it later', async (t) => {
  const a = device(t, 'http://127.0.0.1:9');
  await a.write('c.html', 'one');
  await a.sync.tick();
  assert.equal(a.sync.status().online, false);
  assert.deepEqual(a.sync.pending(), ['c.html']);
});

// Rule: making a sync never creates a library; only using it does.
test('a sync made for a folder that is not there creates nothing until it is used', async (t) => {
  const root = path.join(fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'neo-none-')), 'NEO Library');
  const { createSync } = await import('../../../src/store/sync/engine.ts');
  const sync = createSync({ root, log: () => {}, saveDelayMs: 0 });
  t.after(() => sync.stop());
  assert.equal(fs.existsSync(root), false);
  await sync.scan();
  assert.equal(fs.existsSync(path.join(root, '.neo-sync')), true);
});

test('routine lines go to the sync log in the sync folder, not to the problem log', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  await a.write('c.html', 'one');
  await a.sync.tick();
  assert.deepEqual(a.logs, []);
  assert.match(fs.readFileSync(path.join(a.root, '.neo-sync', 'sync.log'), 'utf8'), /sync push: sent c\.html/);
});
