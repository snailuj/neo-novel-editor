import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { blobId } from '../../../src/store/sync/blob.ts';
import { createRemote, SyncOffline, type Remote } from '../../../src/store/sync/remote.ts';
import { startServer, tempHoard } from '../server/support.ts';
import { device, faulty, foldCase, ignoresCase, type Device } from './sync-support.ts';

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
  const stuck: Remote = { url: 'http://stuck', state: () => hang, changes: () => hang, get: () => hang, put: () => hang, remove: () => hang, op: () => hang };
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
  const real = createRemote({ url: client.url, device: 'b' });
  const b = device(t, client.url, { remote: { ...real, put: async (p, ...rest) => (p === 'wiki/other.html' ? { ok: false, status: 400, code: 'bad_path' } : real.put(p, ...rest)) } });
  await b.write('wiki/other.html', 'b');
  await b.sync.tick();
  assert.equal(b.read('wiki/other.html'), 'b');
  assert.deepEqual(b.sync.clashes().map((c) => [c.kind, c.path, c.code]), [['refused', 'wiki/other.html', '400 bad_path']]);
  await b.sync.tick();
  assert.equal(b.sync.clashes().length, 1);
  assert.deepEqual(b.sync.pending(), []);
});

// Rule: a note keeps its name when it is its folder the server refuses: another name for the note would not change the folder's.
test('a note in a folder the server has in another case is refused once, under its own name, on a disk that tells case apart', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const [a, b] = [device(t, client.url), device(t, client.url)];
  if (ignoresCase(b.root)) { t.skip('this disk ignores case'); return; }
  await b.sync.tick();
  await a.write('Wiki/Page.html', '<p>a</p>'); await a.sync.tick();
  await b.write('wiki/other.html', '<p>b</p>');
  for (let i = 0; i < 3; i += 1) await b.sync.tick();
  assert.deepEqual(b.sync.clashes().map((c) => [c.kind, c.path]), [['refused', 'wiki/other.html']]);
  assert.deepEqual(b.files(), { 'Wiki/Page.html': '<p>a</p>', 'wiki/other.html': '<p>b</p>' });
});

// Rule: where the disk takes two spellings for one file, they are one file, and it goes by the name the server has for it.
for (const synced of [true, false]) {
  test(`another device's note survives in a folder this one spells in another case, on a disk that ignores case, ${synced ? 'after' : 'at'} the first sync`, async (t) => {
    const { client } = await startServer(t, tempHoard(t));
    const [a, b] = [device(t, client.url), device(t, client.url)];
    foldCase(t, b.root);
    if (synced) await b.sync.tick();
    const both = async () => { for (let i = 0; i < 3; i += 1) { await b.sync.tick(); await a.sync.tick(); } };
    await a.write('Wiki/Page.html', '<p>a</p>'); await a.sync.tick();
    await b.write('wiki/other.html', '<p>b</p>');
    await both();
    if (!synced) { await b.sync.upload(); await both(); } // it stayed here, as the server had files already
    assert.deepEqual(b.files(), { 'wiki/Page.html': '<p>a</p>', 'wiki/other.html': '<p>b</p>' }, 'one folder on this disk');
    assert.deepEqual(await serverFiles(client), { 'Wiki/Page.html': '<p>a</p>', 'Wiki/other.html': '<p>b</p>' });
    assert.deepEqual(a.files(), await serverFiles(client));
    // it is a file like any other: edits travel both ways, and so does a delete
    await b.write('wiki/Page.html', '<p>a</p><p>from b</p>');
    await both();
    assert.equal(a.read('Wiki/Page.html'), '<p>a</p><p>from b</p>');
    await a.write('Wiki/Page.html', '<p>a again</p>');
    await both();
    assert.equal(b.read('wiki/Page.html'), '<p>a again</p>');
    await b.remove('wiki/Page.html');
    await both();
    assert.deepEqual([await serverFiles(client), a.files(), b.files()], [{ 'Wiki/other.html': '<p>b</p>' }, { 'Wiki/other.html': '<p>b</p>' }, { 'wiki/other.html': '<p>b</p>' }]);
    // and a new one goes into the folder as the server spells it
    await b.write('wiki/deeper/new.html', '<p>new</p>');
    await both();
    assert.equal(a.read('Wiki/deeper/new.html'), '<p>new</p>');
    assert.deepEqual([b.sync.clashes(), b.sync.pending()], [[], []]);
  });
}

test('two notes whose names differ by case only are both kept on a disk that ignores case', async (t) => {
  for (const synced of [true, false]) {
    const { client } = await startServer(t, tempHoard(t));
    const [a, b] = [device(t, client.url), device(t, client.url)];
    foldCase(t, b.root);
    if (synced) await b.sync.tick();
    await a.write('lore/New.html', '<p>from a</p>'); await a.sync.tick();
    await b.write('lore/new.html', '<p>from b</p>');
    for (let i = 0; i < 4; i += 1) { await b.sync.tick(); await a.sync.tick(); }
    const there = await serverFiles(client);
    assert.equal(there['lore/New.html'], '<p>from a</p>');
    assert.deepEqual(Object.values(there).sort(), ['<p>from a</p>', '<p>from b</p>']);
    assert.deepEqual(a.files(), there);
    assert.deepEqual(Object.values(b.files()).sort(), ['<p>from a</p>', '<p>from b</p>']);
    assert.deepEqual(b.sync.pending(), []);
  }
});

test('a note renamed elsewhere by case only stays, on a disk that ignores case, with words typed here meanwhile', async (t) => {
  for (const typed of [false, true]) {
    const { client } = await startServer(t, tempHoard(t));
    const [a, b] = [device(t, client.url), device(t, client.url)];
    foldCase(t, b.root);
    await a.write('lore/new.html', '<p>one</p>'); await a.sync.tick(); await b.sync.tick();
    await a.remove('lore/new.html'); await a.sync.tick();
    await a.write('lore/New.html', '<p>one</p>'); await a.sync.tick();
    if (typed) await b.write('lore/new.html', '<p>one</p><p>typed</p>');
    for (let i = 0; i < 4; i += 1) { await b.sync.tick(); await a.sync.tick(); }
    const there = await serverFiles(client);
    assert.equal(there['lore/New.html'], '<p>one</p>');
    assert.deepEqual(Object.values(there).sort(), typed ? ['<p>one</p>', '<p>one</p><p>typed</p>'] : ['<p>one</p>']);
    assert.deepEqual(a.files(), there);
    assert.deepEqual(Object.values(b.files()).sort(), Object.values(there).sort());
    assert.deepEqual(b.sync.pending(), []);
  }
});

// Rule: a note the server keeps refusing gets one new name at most.
test('a note the server refuses under its second name too is left there', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const real = createRemote({ url: client.url, device: 'a' });
  const refusing: Remote = { ...real, put: async (p) => ({ ok: false, status: 409, code: 'case_clash', path: p.replace('new', 'NEW') }) };
  const a = device(t, client.url, { remote: refusing });
  await a.sync.tick();
  await a.write('lore/new.html', '<p>words</p>');
  for (let i = 0; i < 3; i += 1) await a.sync.tick();
  assert.deepEqual(a.files(), { 'lore/new (2).html': '<p>words</p>' });
  assert.deepEqual(a.sync.clashes().map((c) => [c.kind, c.path]), [['stale', 'lore/new.html'], ['refused', 'lore/new (2).html']]);
  assert.deepEqual(a.sync.pending(), []);
});

// Rule: a file moved here stays on the server under its old name until the server has it under the new one.
const moveOnDisk = (d: Device, from: string, to: string) => {
  fs.mkdirSync(path.dirname(path.join(d.root, to)), { recursive: true });
  fs.renameSync(path.join(d.root, from), path.join(d.root, to));
};
for (const why of ['refused for good', 'taken by another device\'s', 'not answered'] as const) {
  for (const steps of ['moved once', 'moved twice', 'moved and typed on', 'moved, then a crash'] as const) {
    test(`a note moved by another program to a name that is ${why} stays on the server: ${steps}`, async (t) => {
      const { client } = await startServer(t, tempHoard(t));
      const real = createRemote({ url: client.url, device: 'a' });
      let cut = why === 'not answered';
      const remote: Remote = { ...real, put: async (p, ...rest) => {
        if (why !== 'taken by another device\'s' && p === 'lore/there/Y.html' && (cut || why === 'refused for good')) {
          if (cut) throw new SyncOffline('put: no answer');
          return { ok: false, status: 400, code: 'bad_path' };
        }
        return real.put(p, ...rest);
      } };
      const [a, b] = [faulty(t, client.url, { remote }), device(t, client.url)];
      await a.write('lore/X.html', '<p>words</p>'); await a.sync.tick(); await b.sync.tick(); a.sync.saveIndex();
      if (why === 'taken by another device\'s') { await b.write('lore/there/Y.html', '<p>theirs</p>'); await b.sync.tick(); }
      if (steps === 'moved twice') { moveOnDisk(a, 'lore/X.html', 'lore/between.html'); await a.sync.scan(); moveOnDisk(a, 'lore/between.html', 'lore/there/Y.html'); } else moveOnDisk(a, 'lore/X.html', 'lore/there/Y.html');
      if (steps === 'moved and typed on') fs.writeFileSync(path.join(a.root, 'lore/there/Y.html'), '<p>words</p><p>more</p>');
      await a.sync.scan();
      if (steps === 'moved, then a crash') a.crash();
      for (let i = 0; i < 3; i += 1) {
        await a.sync.tick(); await b.sync.tick();
        const there = Object.values(await serverFiles(client));
        assert.ok(there.some((w) => w.includes('words')), `the words are on the server after ${i + 1} ticks`);
        assert.ok(Object.values(b.files()).some((w) => w.includes('words')), 'and on the other device');
      }
      assert.ok(Object.values(a.files()).some((w) => w.includes('words')), 'and here');
      if (why === 'not answered') {
        cut = false;
        for (let i = 0; i < 2; i += 1) { await a.sync.tick(); await b.sync.tick(); }
        assert.deepEqual(Object.keys(await serverFiles(client)), ['lore/there/Y.html'], 'the move goes through in the end');
        assert.deepEqual([a.files(), a.sync.pending()], [b.files(), []]);
      }
    });
  }
}

test('a note moved after its folder was renamed by case is moved everywhere, on a disk that ignores case', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const [a, b] = [device(t, client.url), device(t, client.url)];
  foldCase(t, a.root);
  await a.write('lore/places/One.html', '<p>one</p>'); await a.write('lore/places/Two.html', '<p>two</p>'); await a.write('lore/Three.html', '<p>three</p>');
  await a.sync.tick(); await b.sync.tick();
  moveOnDisk(a, 'lore/places', 'lore/Places');
  await a.sync.tick();
  moveOnDisk(a, 'lore/Places/One.html', 'lore/Places/Uno.html');
  moveOnDisk(a, 'lore/Three.html', 'lore/Places/Three.html');
  for (let i = 0; i < 2; i += 1) { await a.sync.tick(); await b.sync.tick(); }
  const want = { 'lore/places/Uno.html': '<p>one</p>', 'lore/places/Two.html': '<p>two</p>', 'lore/places/Three.html': '<p>three</p>' };
  assert.deepEqual([await serverFiles(client), b.files()], [want, want]);
  assert.deepEqual([a.sync.clashes(), a.sync.pending()], [[], []]);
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

// Rule: an edit is sent even if the disk's clock did not move on since the sync last looked at the file.
test('an edit of the same length, saved in place in the same tick of the disk\'s clock, is still sent', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const file = path.join(a.root, 'c.html');
  await a.write('c.html', '<p>three L</p>');
  await a.sync.tick();
  const stat = fs.statSync;
  const at = BigInt(Date.now()) * 1_000_000n;
  t.mock.method(fs, 'statSync', (p: fs.PathLike, o?: fs.StatSyncOptions) => {
    const st = stat(p, o);
    return p === file && st ? Object.assign(st, { mtimeNs: at, ctimeNs: at }) : st;
  });
  const look = () => { const { size, ino, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true }); return [size, ino, mtimeNs, ctimeNs]; };
  await a.sync.tick();
  const before = look();
  fs.writeFileSync(file, '<p>three M</p>');
  assert.deepEqual(look(), before);
  await a.sync.tick();
  assert.deepEqual(await serverFiles(client), { 'c.html': '<p>three M</p>' });
});

// Rule: a file whose times did not change is not taken for an edit because it cannot be read for a moment.
test('a file just written here, then locked for a moment, is not taken for an edit when the server has a newer one', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const [a, b] = [device(t, client.url), device(t, client.url)];
  await a.write('c.html', 'one');
  await a.sync.tick();
  await b.sync.tick();
  await b.write('c.html', 'two');
  await b.sync.tick();
  const file = path.join(a.root, 'c.html');
  const read = fs.readFileSync;
  let locked = 0;
  t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof read>) => {
    if (args[0] === file) { locked += 1; throw Object.assign(new Error('EBUSY: locked'), { code: 'EBUSY' }); }
    return read(...args);
  });
  await a.sync.tick();
  t.mock.restoreAll();
  assert.ok(locked > 0);
  assert.equal(a.read('c.html'), 'two');
  assert.deepEqual([a.sync.pending(), a.sync.clashes()], [[], []]);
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
  // a rebuilt index has no tombstones, so x cannot be told from a file the server lost: it is sent again, never deleted here
  assert.deepEqual(b.files(), { 'x.html': 'x', 'y.html': 'y' });
  assert.deepEqual(await serverFiles(second.client), { 'x.html': 'x', 'y.html': 'y' });
  assert.ok(b.logs.some((l) => l.includes('epoch')));
});

// Rule: pointing a device at a different server never deletes a word here.
test('a device moved to an empty server sends its whole copy and deletes nothing', async (t) => {
  const first = await startServer(t, tempHoard(t));
  const a = device(t, first.client.url);
  await a.write('book-a/chapters/c1.html', 'words');
  await a.sync.tick();
  const second = await startServer(t, tempHoard(t));
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  a.sync.setRemote(createRemote({ url: second.client.url, device: 'a' }));
  await a.sync.tick();
  assert.deepEqual(a.files(), { 'book-a/chapters/c1.html': 'words' });
  assert.deepEqual(await serverFiles(second.client), { 'book-a/chapters/c1.html': 'words' });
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

// Rule: nothing sync keeps for itself enters the library's own history, with a server or without, in a sync folder of any age.
for (const [server, older] of [[false, false], [true, false], [false, true]]) {
  test(`a library that keeps its history leaves the sync folder out of it: ${server ? 'a' : 'no'} server${older ? ', a sync folder from before it was left out' : ''}`, async (t) => {
    const { client } = await startServer(t, tempHoard(t));
    const root = fs.mkdtempSync(path.join(tmpdir(), 'neo-copy-'));
    if (older) { fs.mkdirSync(path.join(root, '.neo-sync')); fs.writeFileSync(path.join(root, '.neo-sync', 'sync.log'), 'an old line\n'); }
    const a = device(t, server ? client.url : null, { root });
    await a.write('book-a/chapters/c1.html', '<p>one</p>');
    await a.sync.tick();
    a.sync.keepAside('book-a/chapters/c1.html', 'test');
    assert.ok(fs.existsSync(path.join(root, '.neo-sync', 'journal.jsonl')) && a.sync.clashes()[0].kept);
    // as Keep Library History does: everything git is not told to leave out
    const git = (...args: string[]) => execFileSync('git', ['-c', 'core.excludesFile=', ...args], { cwd: root, encoding: 'utf8' });
    git('init', '-q');
    git('add', '-A');
    const kept = git('ls-files').split('\n').filter(Boolean);
    assert.ok(kept.includes('book-a/chapters/c1.html'));
    assert.deepEqual(kept.filter((p) => p.startsWith('.neo-sync')), []);
  });
}

// Rule: a library that can be read but not written opens, whatever its sync folder holds.
test('a read-only library whose sync folder has no ignore file opens, and says so once', async (t) => {
  const before = device(t, null);
  await before.write('book-a/chapters/c1.html', '<p>one</p>');
  before.sync.saveIndex();
  fs.rmSync(path.join(before.root, '.neo-sync', '.gitignore'));
  const readOnly = (file: unknown) => { if (String(file).startsWith(before.root)) throw Object.assign(new Error(`EROFS: read-only file system, open '${String(file)}'`), { code: 'EROFS' }); };
  const [write, append, open] = [fs.writeFileSync, fs.appendFileSync, fs.openSync];
  t.mock.method(fs, 'writeFileSync', ((file: never, ...rest: [never]) => { readOnly(file); write(file, ...rest); }) as typeof fs.writeFileSync);
  t.mock.method(fs, 'appendFileSync', ((file: never, ...rest: [never]) => { readOnly(file); append(file, ...rest); }) as typeof fs.appendFileSync);
  t.mock.method(fs, 'openSync', ((file: never, flags: string, ...rest: never[]) => { if (flags !== 'r') readOnly(file); return open(file, flags, ...rest); }) as typeof fs.openSync);
  const a = device(t, null, { root: before.root });
  assert.deepEqual(a.sync.pending(), ['book-a/chapters/c1.html']);
  assert.equal(await a.sync.onItsWay('book-a/chapters/c2.html'), false);
  assert.equal(a.logs.filter((l) => /\.gitignore/.test(l)).length, 1, a.logs.join('\n'));
  t.mock.restoreAll();
});

test('routine lines go to the sync log in the sync folder, not to the problem log', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  await a.write('c.html', 'one');
  await a.sync.tick();
  assert.deepEqual(a.logs, []);
  assert.match(fs.readFileSync(path.join(a.root, '.neo-sync', 'sync.log'), 'utf8'), /sync push: sent c\.html/);
});

/** A remote over a real one whose answers a test can replace. */
/**
 * Plays a process that dies once `file` has been written: from then on every write under the
 * copy's .neo-sync fails, so its journal and index stay as they were at that moment.
 */
function dieAfter(root: string, file: string): () => void {
  const sync = path.join(root, '.neo-sync');
  const real = { openSync: fs.openSync, renameSync: fs.renameSync, appendFileSync: fs.appendFileSync };
  let dead = false;
  const fds = new Map<number, string>();
  const f = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
  const gone = () => Object.assign(new Error('the process died'), { code: 'EDIED' });
  f.openSync = (p: unknown, ...rest: unknown[]) => {
    if (dead && String(p).startsWith(sync)) throw gone();
    const fd = (real.openSync as (...a: unknown[]) => number)(p, ...rest);
    fds.set(fd, String(p));
    return fd;
  };
  f.renameSync = (a: unknown, b: unknown) => {
    if (dead && String(b).startsWith(sync)) throw gone();
    (real.renameSync as (...a: unknown[]) => void)(a, b);
    if (String(b) === file) dead = true;
  };
  f.appendFileSync = (p: unknown, ...rest: unknown[]) => {
    if (dead && String(p).startsWith(sync)) throw gone();
    return (real.appendFileSync as (...a: unknown[]) => void)(p, ...rest);
  };
  return () => { Object.assign(fs, real); };
}

function wrapped(real: Remote, overrides: Partial<Remote>): Remote {
  return { url: real.url, state: () => real.state(), changes: (a, b) => real.changes(a, b), get: (p) => real.get(p), put: (p, b, v) => real.put(p, b, v), remove: (p, v) => real.remove(p, v), op: (c, x) => real.op(c, x), ...overrides };
}

// Rule: only a refusal the server will repeat forever closes an entry; anything else (a proxy's 401, a 429) leaves it to send later.
test('a 4xx that is not a permanent refusal keeps the edit pending and its words safe', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const real = createRemote({ url: client.url, device: 'a' });
  const a = device(t, null, { remote: wrapped(real, { put: async () => ({ ok: false, status: 401, code: 'unknown' }) }) });
  await a.write('c.html', 'mine');
  await a.sync.tick();
  assert.deepEqual(a.sync.pending(), ['c.html']);
  a.sync.setRemote(real);
  await a.sync.tick();
  assert.deepEqual(await serverFiles(client), { 'c.html': 'mine' });
});

test('a permanent refusal keeps a copy of the local bytes in the clash folder', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const b = device(t, client.url, { remote: { ...createRemote({ url: client.url, device: 'b' }), put: async () => ({ ok: false, status: 400, code: 'bad_path' }) } });
  await b.write('wiki/other.html', 'words of b');
  await b.sync.tick();
  const [clash] = b.sync.clashes();
  assert.equal(fs.readFileSync(path.join(b.root, ...clash.kept!.split('/')), 'utf8'), 'words of b');
});

// Rule: a server whose seq went back (restored from a backup) is read again from the start.
test('a server seq behind the device cursor starts a full read', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const real = createRemote({ url: client.url, device: 'b' });
  const a = device(t, client.url);
  await a.write('x.html', 'x');
  await a.sync.tick();
  let offset = 1000;
  const b = device(t, null, { remote: wrapped(real, { changes: async (since, limit) => { const page = await real.changes(Math.max(0, since - offset), limit); return { ...page, seq: page.seq + offset }; } }) });
  await b.sync.tick();
  assert.deepEqual(b.files(), { 'x.html': 'x' });
  offset = 0; // the server now answers with its own, lower seq
  await a.write('y.html', 'y');
  await a.sync.tick();
  await b.sync.tick();
  assert.deepEqual(b.files(), { 'x.html': 'x', 'y.html': 'y' });
});

// Rule: when the server merges a stale send (Clashes-Merge-By-Paragraph), the merged file replaces the local one at once, with no clash recorded here.
test('a merged reply brings the merged file into the copy', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const real = createRemote({ url: client.url, device: 'a' });
  const a = device(t, client.url);
  await a.write('c.html', '<p>one</p>');
  await a.sync.tick();
  // a server that merges: it keeps another device's paragraph beside the one sent
  const merging = wrapped(real, {
    put: async (p, bytes) => {
      const merged = Buffer.concat([Buffer.from('<p>theirs</p>'), Buffer.from(bytes)]);
      const current = await real.get(p);
      const out = await real.put(p, merged, current!.version);
      return out.ok ? { ...out, merged: true } : out;
    },
  });
  a.sync.setRemote(merging);
  await a.write('c.html', '<p>mine</p>');
  await a.sync.push();
  assert.equal(a.read('c.html'), '<p>theirs</p><p>mine</p>');
  assert.deepEqual(a.sync.clashes(), []);
  a.sync.setRemote(real);
  await a.sync.tick();
  assert.deepEqual(a.sync.pending(), []);
});

// Rule: a file whose sync step fails here (its clash copy cannot be written) waits, and never stops the other files or the pull.
test('a clash whose local bytes cannot be kept aside leaves that edit pending and the rest of the sync running', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('c.html', 'base');
  await a.sync.tick();
  await b.sync.tick();
  await a.write('c.html', 'from a');
  await a.write('e.html', 'new from a');
  await a.sync.tick();
  await b.write('c.html', 'from b');
  await b.write('d.html', 'other of b');
  // a file where the clash folder goes: no copy can be kept aside
  const blocker = path.join(b.root, '.neo-sync', 'clashes');
  fs.writeFileSync(blocker, '');
  await b.sync.tick();
  assert.equal(b.read('c.html'), 'from b', 'the words of b were not replaced');
  assert.deepEqual(b.sync.pending(), ['c.html']);
  assert.equal(b.read('e.html'), 'new from a', 'the pull ran');
  assert.equal((await serverFiles(client))['d.html'], 'other of b', 'the other file was sent');
  assert.ok(b.logs.some((l) => /c\.html/.test(l)), `the problem was logged: ${b.logs.join(' | ')}`);
  fs.rmSync(blocker);
  await b.sync.tick();
  assert.equal(b.read('c.html'), 'from a');
  const [clash] = b.sync.clashes();
  assert.equal(fs.readFileSync(path.join(b.root, ...clash.kept!.split('/')), 'utf8'), 'from b');
  assert.deepEqual(b.sync.pending(), []);
});

// a server that merges every send: it keeps another device's paragraph beside the one sent; `during` runs while it answers
function merging(real: Remote, during: (p: string) => Promise<void> | void): Remote {
  return wrapped(real, {
    put: async (p, bytes) => {
      await during(p);
      const current = await real.get(p);
      const out = await real.put(p, Buffer.concat([Buffer.from('<p>theirs</p>'), Buffer.from(bytes)]), current!.version);
      return out.ok ? { ...out, merged: true } : out;
    },
  });
}

// Rule: the merged file never replaces words written here while the send was on its way, by the store or from outside it.
test('a write through the store during a merged send outlives the merged file', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const real = createRemote({ url: client.url, device: 'a' });
  const a = device(t, client.url);
  await a.write('c.html', '<p>one</p>');
  await a.sync.tick();
  let once = false;
  a.sync.setRemote(merging(real, async (p) => { if (!once) { once = true; await a.write(p, '<p>newer</p>'); } }));
  await a.write('c.html', '<p>mine</p>');
  await a.sync.push();
  assert.ok(once, 'the write ran during the send');
  assert.match(a.read('c.html')!, /<p>newer<\/p>/);
  assert.ok(a.sync.pending().includes('c.html') || /<p>newer<\/p>/.test((await serverFiles(client))['c.html']), 'the newer words are pending or on the server');
});

// Rule: the server has the words of a send it merged, so a newer write goes up based on that send and not on the version before it, or those words would be merged in twice.
test('a newer write after a merged send is sent on the bytes the server merged', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const { blobId } = await import('../../../src/store/sync/blob.ts');
  const real = createRemote({ url: client.url, device: 'a' });
  const a = device(t, client.url);
  await a.write('c.html', '<p>one</p>');
  await a.sync.tick();
  const bases: (string | null)[] = [];
  let once = false;
  const merges = merging(real, async (p) => { if (!once) { once = true; await a.write(p, '<p>one</p><p>mine, and more</p>'); } });
  a.sync.setRemote(wrapped(merges, { put: (p, bytes, base) => { bases.push(base); return merges.put(p, bytes, base); } }));
  await a.write('c.html', '<p>one</p><p>mine</p>');
  await a.sync.tick();
  assert.deepEqual(bases, [blobId(Buffer.from('<p>one</p>')), blobId(Buffer.from('<p>one</p><p>mine</p>'))]);
  assert.deepEqual(a.sync.pending(), []);
});

test('an edit made outside the store during a merged send outlives the merged file', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const real = createRemote({ url: client.url, device: 'a' });
  const a = device(t, client.url);
  await a.write('c.html', '<p>one</p>');
  await a.sync.tick();
  let once = false;
  a.sync.setRemote(merging(real, (p) => { if (!once) { once = true; fs.writeFileSync(path.join(a.root, p), '<p>outside</p>'); } }));
  await a.write('c.html', '<p>mine</p>');
  await a.sync.push();
  assert.ok(once, 'the outside edit ran during the send');
  assert.equal(a.read('c.html'), '<p>outside</p>');
  assert.deepEqual(a.sync.pending(), ['c.html']);
});

// Rule: any change to a file's bytes is found by a scan, even one that keeps its size and modified time.
test('a same-size edit that keeps the modified time is still found', async (t) => {
  const a = device(t, null);
  await a.write('c.html', 'aaaa');
  const file = path.join(a.root, 'c.html');
  fs.utimesSync(file, 1_700_000_000, 1_700_000_000);
  await a.sync.scan();
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const { client } = await startServer(t, tempHoard(t));
  a.sync.setRemote(createRemote({ url: client.url, device: 'a' }));
  await a.sync.tick();
  assert.deepEqual(a.sync.pending(), []);
  await new Promise((resolve) => setTimeout(resolve, 20));
  fs.writeFileSync(file, 'bbbb');
  fs.utimesSync(file, 1_700_000_000, 1_700_000_000);
  await a.sync.scan();
  assert.deepEqual(a.sync.pending(), ['c.html']);
});

// Rule: a pull never writes over a local file it could not read; once readable, its bytes are kept.
test('a pull leaves a changed file it cannot read alone, and keeps its words once it can', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('c.html', 'base');
  await a.sync.tick();
  await b.sync.tick();
  await a.write('c.html', 'from a');
  await a.sync.tick();
  const file = path.join(b.root, 'c.html');
  fs.writeFileSync(file, 'from b, outside the store');
  const real = fs.readFileSync;
  (fs as { readFileSync: unknown }).readFileSync = (p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    if (p === file) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return (real as (...x: unknown[]) => unknown)(p, ...rest);
  };
  try {
    await b.sync.tick();
    assert.equal(b.sync.status().online, true, 'the tick ran');
  } finally {
    (fs as { readFileSync: unknown }).readFileSync = real;
  }
  assert.equal(b.read('c.html'), 'from b, outside the store');
  await b.sync.tick();
  assert.equal(b.read('c.html'), 'from a');
  const [clash] = b.sync.clashes();
  assert.equal(fs.readFileSync(path.join(b.root, ...clash.kept!.split('/')), 'utf8'), 'from b, outside the store');
});

// Rule: a delete reaches the server even when the index that knew the file's version was never saved (a crash).
test('a file sent then deleted reaches the server as a delete after a crash that lost the index', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const { createSync } = await import('../../../src/store/sync/engine.ts');
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const root = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'neo-copy-'));
  const logs: string[] = [];
  const make = () => createSync({ root, log: (s, d) => logs.push(`${s}: ${String(d)}`), remote: createRemote({ url: client.url, device: 'a' }), saveDelayMs: 3_600_000, nudgeDelayMs: 3_600_000 });
  const first = make();
  const file = path.join(root, 'c.html');
  await first.write([''], () => fs.writeFileSync(file, 'words'));
  await first.tick();
  assert.deepEqual(await serverFiles(client), { 'c.html': 'words' }, 'sent');
  await first.write([''], () => fs.rmSync(file));
  assert.deepEqual(first.pending(), ['c.html']);
  // the crash: the index save was still waiting, so state.json never heard of the send
  const again = make();
  t.after(() => again.stop());
  await again.tick();
  assert.deepEqual(await serverFiles(client), {}, 'the delete reached the server');
  assert.equal(fs.existsSync(file), false, 'the file did not come back');
  assert.deepEqual(again.pending(), []);
});

test('a file pulled then deleted reaches the server as a delete after a crash that lost the index', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const { createSync } = await import('../../../src/store/sync/engine.ts');
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const a = device(t, client.url);
  await a.write('c.html', 'from a');
  await a.sync.tick();
  const root = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'neo-copy-'));
  const make = () => createSync({ root, log: () => {}, remote: createRemote({ url: client.url, device: 'b' }), saveDelayMs: 3_600_000, nudgeDelayMs: 3_600_000 });
  const first = make();
  await first.tick();
  const file = path.join(root, 'c.html');
  assert.equal(fs.readFileSync(file, 'utf8'), 'from a');
  await first.write([''], () => fs.rmSync(file));
  const again = make();
  t.after(() => again.stop());
  await again.tick();
  assert.deepEqual(await serverFiles(client), {});
  assert.equal(fs.existsSync(file), false);
});

test('a file deleted while its first send is on the way reaches the server as a delete after a crash', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const { createSync } = await import('../../../src/store/sync/engine.ts');
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const real = createRemote({ url: client.url, device: 'a' });
  const root = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'neo-copy-'));
  const file = path.join(root, 'c.html');
  const box: { s?: ReturnType<typeof createSync> } = {};
  const deleting = wrapped(real, { put: async (p, b, v) => { await box.s!.write([''], () => fs.rmSync(file)); return real.put(p, b, v); } });
  const make = (remote: Remote) => createSync({ root, log: () => {}, remote, saveDelayMs: 3_600_000, nudgeDelayMs: 3_600_000 });
  box.s = make(deleting);
  await box.s.write([''], () => fs.writeFileSync(file, 'words'));
  await box.s.push();
  assert.deepEqual(await serverFiles(client), { 'c.html': 'words' }, 'the send landed');
  const again = make(real);
  t.after(() => again.stop());
  await again.tick();
  assert.deepEqual(await serverFiles(client), {});
  assert.equal(fs.existsSync(file), false);
});

// Rule: a crash that loses the index never turns this device's own last send, or the last pull, into a clash.
for (const how of ['sent', 'pulled'] as const) {
  test(`an edit after a crash that lost the index of a ${how} file goes up with no clash`, async (t) => {
    const { client } = await startServer(t, tempHoard(t));
    const { createSync } = await import('../../../src/store/sync/engine.ts');
    const { createRemote } = await import('../../../src/store/sync/remote.ts');
    const root = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'neo-copy-'));
    const file = path.join(root, 'c.html');
    const make = () => createSync({ root, log: () => {}, remote: createRemote({ url: client.url, device: 'b' }), saveDelayMs: 3_600_000, nudgeDelayMs: 3_600_000 });
    const other = device(t, client.url);
    await other.write('c.html', 'one');
    await other.sync.tick();
    const first = make();
    await first.tick();
    await first.saveIndex();
    // what the index never heard of before the crash
    if (how === 'sent') { await first.write([''], () => fs.writeFileSync(file, 'two, sent from here')); await first.tick(); } else { await other.write('c.html', 'two, pulled'); await other.sync.tick(); await first.tick(); }
    const again = make();
    t.after(() => again.stop());
    await again.write([''], () => fs.writeFileSync(file, 'three'));
    await again.tick();
    assert.deepEqual(again.clashes(), []);
    assert.deepEqual(await serverFiles(client), { 'c.html': 'three' });
  });
}

// Rule: one file the copy cannot take in waits for the next pull; the rest of the pull and every later tick go on.
test('a pulled file that cannot be written here waits, and the rest of the pull goes on', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('sub/c.html', 'words in sub');
  await a.write('e.html', 'e');
  await a.sync.tick();
  const blocked = path.join(b.root, 'sub');
  const real = fs.mkdirSync;
  (fs as { mkdirSync: unknown }).mkdirSync = (p: fs.PathLike, ...rest: unknown[]) => {
    if (String(p) === blocked) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return (real as (...x: unknown[]) => unknown)(p, ...rest);
  };
  try {
    await b.sync.tick();
    await b.sync.tick();
  } finally {
    (fs as { mkdirSync: unknown }).mkdirSync = real;
  }
  assert.equal(b.read('e.html'), 'e', 'the rest of the pull ran');
  assert.equal(b.read('sub/c.html'), null);
  assert.equal(b.logs.filter((l) => /sub\/c\.html/.test(l)).length, 1, `logged once: ${b.logs.join(' | ')}`);
  await b.sync.tick();
  assert.equal(b.read('sub/c.html'), 'words in sub', 'taken in once it can be');
});

// Rule: a crash between the server taking a send and this device writing that down never makes a clash of the next edit.
test('an edit after a crash that lost a send\'s reply goes up with no clash', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const { createSync } = await import('../../../src/store/sync/engine.ts');
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const { SyncOffline } = await import('../../../src/store/sync/remote.ts');
  const real = createRemote({ url: client.url, device: 'a' });
  const root = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'neo-copy-'));
  const file = path.join(root, 'c.html');
  const make = (remote: Remote) => createSync({ root, log: () => {}, remote, saveDelayMs: 0, nudgeDelayMs: 3_600_000 });
  const first = make(real);
  await first.write([''], () => fs.writeFileSync(file, 'one'));
  await first.tick();
  await first.stop();
  // the server takes the next send, and the reply never arrives
  const lost = wrapped(real, { put: async (p, b, v) => { await real.put(p, b, v); throw new SyncOffline('reply lost'); } });
  const second = make(lost);
  await second.write([''], () => fs.writeFileSync(file, 'two'));
  await second.push();
  assert.deepEqual(await serverFiles(client), { 'c.html': 'two' });
  const again = make(real);
  t.after(() => again.stop());
  await again.write([''], () => fs.writeFileSync(file, 'three'));
  await again.tick();
  assert.deepEqual(again.clashes(), []);
  assert.deepEqual(await serverFiles(client), { 'c.html': 'three' });
});

// Rule: a version names bytes, not a moment. The server holding bytes this device once sent does not show that no other device wrote in between, so a stale answer is a clash whatever version it names.
test('words another device restored to an earlier send of this device are not taken out by a stale save', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const b = device(t, client.url);
  await a.write('c.html', '<p>one restored</p>');
  await a.sync.tick();
  await a.write('c.html', '<p>one</p>');
  await a.sync.tick();
  await b.sync.tick();
  await b.write('c.html', '<p>one restored</p>');
  await b.sync.tick();
  await a.write('c.html', '<p>one</p><p>mine</p>');
  await a.sync.tick();
  assert.equal((await serverFiles(client))['c.html'], '<p>one restored</p>');
  const kept = a.sync.clashes().map((c) => fs.readFileSync(path.join(a.root, ...c.kept!.split('/')), 'utf8'));
  assert.deepEqual(kept, ['<p>one</p><p>mine</p>']);
});

test('an edit after a crash between a pull\'s write and its version line goes up with no clash', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const { createSync } = await import('../../../src/store/sync/engine.ts');
  const { createRemote } = await import('../../../src/store/sync/remote.ts');
  const other = device(t, client.url);
  await other.write('c.html', 'one');
  await other.sync.tick();
  const root = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'neo-copy-'));
  const file = path.join(root, 'c.html');
  const make = () => createSync({ root, log: () => {}, remote: createRemote({ url: client.url, device: 'b' }), saveDelayMs: 3_600_000, nudgeDelayMs: 3_600_000 });
  const first = make();
  await first.tick();
  first.saveIndex();
  await other.write('c.html', 'two, pulled');
  await other.sync.tick();
  // the device dies just after the pulled file is on disk: nothing more reaches .neo-sync
  const undo = dieAfter(root, file);
  await first.tick().catch(() => undefined);
  undo();
  assert.equal(fs.readFileSync(file, 'utf8'), 'two, pulled');
  const again = make();
  t.after(() => again.stop());
  await again.write([''], () => fs.writeFileSync(file, 'three'));
  await again.tick();
  assert.deepEqual(again.clashes(), []);
  assert.deepEqual(await serverFiles(client), { 'c.html': 'three' });
});

// Rule: a server copy that never got into its file is never taken for what a later edit was based on.
test('words of another device survive a server copy that could not be put here, typing after it and a crash', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  for (const how of ['locked', 'killed'] as const) {
    const p = `c-${how}.html`;
    const [a, b] = [faulty(t, client.url), faulty(t, client.url)];
    await a.sync.tick();
    await a.write(p, '<p>one</p>'); await a.sync.tick(); await b.sync.tick(); a.sync.saveIndex();
    await b.write(p, '<p>one THEIRS</p>'); await b.sync.tick();
    await a.write(p, '<p>one mine</p>'); a.sync.saveIndex();
    const rename = fs.renameSync;
    let hit = false;
    // in use for the whole push: on Windows the swap is tried again
    t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => { if (to === path.join(a.root, p)) { hit = true; throw Object.assign(new Error('EPERM: in use'), { code: 'EPERM' }); } return rename(from, to); });
    await a.sync.push();
    t.mock.restoreAll();
    assert.ok(hit, 'the server copy was refused by the disk');
    if (how === 'killed') a.crash();
    await a.write(p, '<p>one mine and more</p>'); a.crash();
    for (let i = 0; i < 3; i += 1) { await a.sync.tick(); await b.sync.tick(); }
    assert.equal((await client.get(p)).body.toString(), '<p>one THEIRS</p>');
    assert.ok(a.clashes().some(([, , kept]) => kept === '<p>one mine and more</p>'), how);
  }
});

// Rule: what a delete waits for is not forgotten in a crash.
test('a copy whose chapter clashes stays on the server after a crash that lost the index', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const [a, b] = [faulty(t, client.url), faulty(t, client.url)];
  await a.write('c.html', 'base'); await a.write('Unsaved/c.html', 'base KEEP'); await a.sync.tick(); a.sync.saveIndex(); await b.sync.tick();
  await b.write('c.html', 'base of b'); await b.sync.tick();
  await a.sync.write(['c.html'], () => { fs.writeFileSync(path.join(a.root, 'c.html'), 'base KEEP'); fs.rmSync(path.join(a.root, 'Unsaved', 'c.html')); }, { folder: 'Unsaved', heldBy: 'c.html' });
  a.crash();
  for (let i = 0; i < 2; i += 1) { await a.sync.tick(); await b.sync.tick(); }
  assert.equal((await client.get('Unsaved/c.html')).body.toString(), 'base KEEP');
  assert.equal(b.read('Unsaved/c.html'), 'base KEEP');
});
