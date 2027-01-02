import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer as createHttp, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../../../server/http.ts';
import { blobId } from '../../../src/store/sync/blob.ts';
import { createSync, type Sync } from '../../../src/store/sync/engine.ts';
import { createRemote } from '../../../src/store/sync/remote.ts';
import { openTestTree, tempHoard } from '../server/support.ts';

// Save ids, the device's side of port-plan/holiday-review/save-id.md: a save whose answer never
// came goes out again as the same save (id, base, bytes), and only a final answer ends it.

interface Cleanup { after(fn: () => void | Promise<void>): void }
interface Put { path: string; key: string | undefined; base: string | null; body: string; device: string | undefined }
/** What happens to one PUT: the connection drops before or after it lands, or another answer goes back before or after it lands. */
type Fault = 'drop' | 'lost' | { landed: boolean; status: number; body: string };

/**
 * A server that knows save ids (Clashes-Merge-By-Paragraph's side of the contract), or with
 * `ids: false` one from before, which ignores the header and answers without `sent`.
 * It merges a stale save with an id by putting its text after the server's.
 */
async function server(t: Cleanup, options: { ids: boolean }) {
  let { ids } = options;
  const { tree } = await openTestTree(tempHoard(t));
  const files = createServer(tree, { log: () => {}, signIn: 'open-for-tests' });
  const known = new Map<string, { base: string | null; sent: string }>();
  const puts: Put[] = [];
  const faults: Fault[] = [];
  // `goesAfter`: how many more requests are answered before the server is down; `unheard`: what was asked while it was
  const control = { failGets: 0, down: false, goesAfter: Infinity, unheard: [] as string[] };
  const isDown = () => control.down || (control.goesAfter -= 1) < 0;
  const always = new Map<string, Fault>();
  const versionOf = (p: string) => tree.changes(0, 100000).changes.find((c) => c.path === p)?.version ?? null;
  const read = async (p: string) => (await tree.read(p).catch(() => null))?.bytes.toString('utf8') ?? null;
  const bodyOf = (req: IncomingMessage) => new Promise<Buffer>((resolve) => { const all: Buffer[] = []; req.on('data', (c) => all.push(c)); req.on('end', () => resolve(Buffer.concat(all))); });
  async function put(p: string, bytes: Buffer, base: string | null, key: string | undefined): Promise<[number, object]> {
    const sent = blobId(bytes);
    const seen = ids && key ? known.get(`${p} ${key}`) : undefined;
    if (seen) {
      if (seen.base !== base || seen.sent !== sent) return [422, { code: 'key_reused', message: 'another save' }];
      const version = versionOf(p);
      return [200, { version, seq: tree.currentSeq(), sent, ...(version === sent ? {} : { merged: true }) }];
    }
    const now = versionOf(p);
    let merged = false;
    if (now !== base && now !== sent) {
      if (!ids || !key || now === null || base === null) return [412, { code: 'stale', message: 'stale', version: now }];
      merged = true;
    }
    const out = await tree.put(p, merged ? Buffer.concat([(await tree.read(p)).bytes, bytes]) : bytes, now === null ? { ifNoneMatch: '*' } : { ifMatch: now });
    if (ids && key) known.set(`${p} ${key}`, { base, sent });
    return [200, { version: out.version, seq: out.seq, ...(ids ? { sent } : {}), ...(merged ? { merged: true } : {}) }];
  }
  const send = (res: ServerResponse, status: number, body: string) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(body); };
  const http = createHttp(async (req, res) => {
    const m = /^\/v1\/files\/(.+)$/.exec(req.url ?? '');
    if (isDown()) { control.unheard.push(`${req.method} ${req.url}`); req.socket.destroy(); return; }
    if (m && req.method === 'GET' && control.failGets > 0) { control.failGets -= 1; req.socket.destroy(); return; }
    if (!m || req.method !== 'PUT') { files.emit('request', req, res); return; }
    const p = m[1].split('/').map(decodeURIComponent).join('/');
    const bytes = await bodyOf(req);
    const base = req.headers['if-match']?.replace(/"/g, '') ?? null;
    const key = req.headers['idempotency-key'] as string | undefined;
    puts.push({ path: p, key, base, body: bytes.toString('utf8'), device: req.headers['x-neo-device'] as string | undefined });
    const fault = always.get(p) ?? faults.shift();
    if (fault === 'drop') { req.socket.destroy(); return; }
    if (typeof fault === 'object' && !fault.landed) { send(res, fault.status, fault.body); return; }
    const [status, json] = await put(p, bytes, base, key);
    if (fault === 'lost') { req.socket.destroy(); return; }
    if (fault) { send(res, fault.status, fault.body); return; }
    send(res, status, JSON.stringify(json));
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  t.after(async () => { http.closeAllConnections(); await new Promise((resolve) => http.close(resolve)); await tree.close(); });
  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, tree, puts, faults, always, control, read,
    /** Another device's write. */
    async other(p: string, text: string) { const now = versionOf(p); await tree.put(p, Buffer.from(text), now === null ? { ifNoneMatch: '*' } : { ifMatch: now }); },
    /** From now on it is a server from before save ids. */
    forgetIds() { ids = false; },
    async remove(p: string) { await tree.remove(p, versionOf(p)!); },
  };
}

function copy(t: Cleanup, url: string) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'neo-copy-'));
  const logs: string[] = [];
  const at = (p: string) => path.join(root, ...p.split('/'));
  const open = () => createSync({ root, log: (s, d) => logs.push(`${s}: ${String(d)}`), remote: createRemote({ url, device: 'dev-1', timeoutMs: 5000 }), saveDelayMs: 3_600_000, nudgeDelayMs: 3_600_000 });
  const d = {
    root, logs, sync: open(),
    write: (p: string, text: string) => d.sync.write([''], () => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), text); }),
    remove: (p: string) => d.sync.write([''], () => fs.rmSync(at(p))),
    outside: (p: string, text: string) => fs.writeFileSync(at(p), text),
    read: (p: string) => { try { return fs.readFileSync(at(p), 'utf8'); } catch { return null; } },
    /** A new process on the same folder, whose last one died without saving its index. */
    crash(): Sync { d.sync = open(); return d.sync; },
    sends: () => { try { return fs.readdirSync(path.join(root, '.neo-sync', 'sends')); } catch { return []; } },
  };
  t.after(() => d.sync.stop());
  return d;
}
const settled = (d: ReturnType<typeof copy>) => assert.deepEqual([d.sync.pending(), d.sync.clashes(), d.sends()], [[], [], []]);
const same = (a: Put, b: Put) => assert.deepEqual(a, b, 'the same save: id, base and bytes');

test('every save carries an id of its own, and the device it comes from', async (t) => {
  const s = await server(t, { ids: true });
  const d = copy(t, s.url);
  await d.write('a.html', 'one'); await d.write('b.bin', 'bytes'); await d.sync.tick();
  await d.write('a.html', 'two'); await d.sync.tick();
  await d.write('a.html', 'one'); await d.sync.tick();
  assert.equal(s.puts.length, 4);
  for (const p of s.puts) { assert.match(p.key!, /^[A-Za-z0-9._:-]{1,128}$/); assert.equal(p.device, 'dev-1'); }
  assert.equal(new Set(s.puts.map((p) => p.key)).size, 4, 'the same bytes saved again later are another save');
  settled(d);
});

for (const ids of [true, false]) {
  const name = ids ? 'a server that knows save ids' : 'a server from before save ids';
  for (const restart of [false, true]) {
    test(`${name}: a save whose answer was lost goes out again as it was${restart ? ' after a crash' : ''}, and newer typing waits for it`, async (t) => {
      const s = await server(t, { ids });
      const d = copy(t, s.url);
      await d.write('c.html', 'one'); await d.sync.tick();
      s.faults.push('lost', 'drop');
      await d.write('c.html', 'one two'); await d.sync.push();
      if (restart) d.crash();
      await d.write('c.html', 'three'); await d.sync.push();
      await d.sync.tick();
      const [, first, second, third, fourth] = s.puts;
      same(second, first); same(third, first);
      assert.deepEqual([fourth.body, fourth.base], ['three', blobId(Buffer.from('one two'))], 'the newer text is based on the bytes sent');
      assert.notEqual(fourth.key, first.key);
      assert.equal(await s.read('c.html'), 'three');
      settled(d);
    });
  }

  test(`${name}: a delete waits for the open save, then names the bytes sent`, async (t) => {
    const s = await server(t, { ids });
    const d = copy(t, s.url);
    s.faults.push('lost');
    await d.write('c.html', 'one'); await d.sync.push();
    await d.remove('c.html');
    await d.sync.tick(); await d.sync.tick();
    same(s.puts[1], s.puts[0]);
    assert.equal(await s.read('c.html'), null);
    settled(d);
  });

  test(`${name}: with the sent bytes lost here, the text as it is now goes up as a new save on the old base`, async (t) => {
    const s = await server(t, { ids });
    const d = copy(t, s.url);
    await d.write('c.html', 'one'); await d.sync.tick();
    s.faults.push('drop');
    await d.write('c.html', 'two'); await d.sync.push();
    fs.rmSync(path.join(d.root, '.neo-sync', 'sends'), { recursive: true });
    await d.write('c.html', 'three'); await d.sync.tick();
    const [, lost, next] = s.puts;
    assert.deepEqual([next.body, next.base], ['three', lost.base]);
    assert.notEqual(next.key, lost.key);
    assert.equal(await s.read('c.html'), 'three');
    settled(d);
  });
}

// Rule: only a final answer in the library server's own form ends a save; after any other the device does not know, and says the same save again.
for (const [what, status, body] of [
  ['a 401', 401, '{"code":"unauthorised","message":"sign in"}'], ['a 403', 403, 'no'], ['a proxy\'s 404 page', 404, '<html>not found</html>'],
  ['a 408', 408, ''], ['a 429', 429, 'slow down'], ['a 500', 500, '{"code":"internal","message":"internal error"}'], ['a 503', 503, '{"code":"rebase_in_progress","message":"stuck"}'],
  ['a 200 page from a sign-in portal', 200, '<html>welcome</html>'], ['a 200 with no version', 200, '{}'],
] as const) {
  for (const landed of [true, false]) {
    test(`${what} ${landed ? 'after' : 'before'} the save landed is no answer`, async (t) => {
      const s = await server(t, { ids: true });
      const d = copy(t, s.url);
      s.faults.push({ landed, status, body });
      await d.write('c.html', 'one'); await d.sync.push();
      assert.deepEqual(d.sync.pending(), ['c.html']);
      await d.sync.tick();
      same(s.puts[1], s.puts[0]);
      assert.equal(await s.read('c.html'), 'one');
      settled(d);
    });
  }
}

test('a final refusal ends the save, so the next one has an id of its own', async (t) => {
  for (const [status, code] of [[400, 'bad_header'], [400, 'bad_path'], [409, 'case_clash'], [409, 'path_conflict'], [413, 'too_large'], [428, 'precondition_required']] as const) {
    const s = await server(t, { ids: true });
    const d = copy(t, s.url);
    s.faults.push({ landed: false, status, body: JSON.stringify({ code, message: 'no' }) });
    await d.write('c.html', 'one'); await d.sync.push();
    assert.deepEqual([d.sync.pending(), d.sync.clashes().map((c) => c.code), d.sends()], [[], [`${status} ${code}`], []]);
    await d.write('c.html', 'two'); await d.sync.tick();
    assert.notEqual(s.puts[1].key, s.puts[0].key, code);
    assert.equal(await s.read('c.html'), 'two');
  }
});

test('key_reused is logged, and the text goes up under a new id', async (t) => {
  const s = await server(t, { ids: true });
  const d = copy(t, s.url);
  s.faults.push({ landed: false, status: 422, body: '{"code":"key_reused","message":"another save"}' });
  await d.write('c.html', 'one'); await d.sync.tick();
  assert.ok(d.logs.some((l) => l.includes('key_reused')));
  assert.notEqual(s.puts[1].key, s.puts[0].key);
  assert.equal(await s.read('c.html'), 'one');
  settled(d);
});

test('a repeat of a save that landed, after another device wrote on it, is no clash and brings that device\'s words here', async (t) => {
  const s = await server(t, { ids: true });
  const d = copy(t, s.url);
  s.faults.push('lost');
  await d.write('c.html', 'one'); await d.sync.push();
  await s.other('c.html', 'one and theirs');
  await d.sync.tick();
  same(s.puts[1], s.puts[0]);
  assert.equal(d.read('c.html'), 'one and theirs');
  assert.equal(await s.read('c.html'), 'one and theirs');
  settled(d);
});

// Rule: a merged save stays open until its merged file is here.
for (const restart of [false, true]) {
  test(`a merged save whose file cannot be fetched goes out again as it was${restart ? ', after a crash too' : ''}`, async (t) => {
    const s = await server(t, { ids: true });
    const d = copy(t, s.url);
    await d.write('c.html', 'one'); await d.sync.tick();
    await s.other('c.html', 'theirs');
    await d.write('c.html', 'mine');
    s.control.failGets = 1;
    await d.sync.push();
    assert.deepEqual([d.sync.pending(), d.read('c.html')], [['c.html'], 'mine']);
    if (restart) d.crash();
    await d.sync.push();
    same(s.puts[2], s.puts[1]);
    assert.equal(d.read('c.html'), 'theirsmine');
    // this server glues the two texts into one word, so the words sent are not on the page it made
    assert.deepEqual(d.sync.clashes().map((c) => c.kind), ['merged']);
    assert.deepEqual([d.sync.pending(), d.sends()], [[], []]);
  });
}

test('a delete made while a save was merged does not take the other device\'s words', async (t) => {
  const s = await server(t, { ids: true });
  const d = copy(t, s.url);
  await d.write('c.html', 'one'); await d.sync.tick();
  await s.other('c.html', 'theirs');
  s.faults.push('lost');
  await d.write('c.html', 'mine'); await d.sync.push();
  await d.remove('c.html');
  await d.sync.tick(); await d.sync.tick();
  assert.equal(await s.read('c.html'), 'theirsmine');
  assert.equal(d.read('c.html'), 'theirsmine');
  assert.deepEqual(d.sync.pending(), []);
});

// Rule: a repeat whose file is gone on the server removes the copy here only if it holds nothing newer than the bytes sent.
for (const newer of ['nothing', 'typing', 'an outside edit no scan has seen', 'a delete'] as const) {
  test(`a repeat whose file is gone on the server, with ${newer} here since`, async (t) => {
    const s = await server(t, { ids: true });
    const d = copy(t, s.url);
    s.faults.push('lost');
    await d.write('c.html', 'one'); await d.sync.push();
    await s.remove('c.html');
    if (newer === 'typing') await d.write('c.html', 'one and newer');
    if (newer === 'a delete') await d.remove('c.html');
    if (newer.startsWith('an outside')) d.outside('c.html', 'one and newer');
    // push first: a tick's scan would journal the outside edit before the answer
    await d.sync.push(); await d.sync.tick();
    same(s.puts[1], s.puts[0]);
    const text = newer === 'nothing' || newer === 'a delete' ? null : 'one and newer';
    assert.equal(d.read('c.html'), text);
    assert.equal(await s.read('c.html'), text);
    if (text) { assert.equal(s.puts[2].base, null, 'sent as a create'); assert.notEqual(s.puts[2].key, s.puts[0].key); }
    settled(d);
  });
}

// Rule: a file whose own requests fail holds up only itself. Everything else waits only when the server itself does not answer.
for (const [what, fault] of [
  ['a proxy\'s 413 page', { landed: false, status: 413, body: '<html>413 Request Entity Too Large</html>' }],
  ['the server\'s own 500', { landed: false, status: 500, body: '{"code":"internal","message":"internal error"}' }],
  ['a connection dropped each time', 'drop'],
] as const) {
  test(`one file that always gets ${what} stops no other save and no fetch`, async (t) => {
    const s = await server(t, { ids: false });
    const d = copy(t, s.url);
    await d.sync.tick();
    s.always.set('cover.png', fault as Fault);
    await d.write('cover.png', 'big'); await d.write('c.html', 'mine'); await s.other('theirs.html', 'theirs');
    for (let i = 0; i < 4; i += 1) await d.sync.tick();
    assert.equal(await s.read('c.html'), 'mine');
    assert.equal(d.read('theirs.html'), 'theirs');
    assert.deepEqual(d.sync.pending(), ['cover.png']);
    assert.equal(d.logs.filter((l) => l.includes('cover.png')).length, 1, 'said once');
    s.always.clear();
    await d.sync.tick();
    assert.equal(await s.read('cover.png'), 'big');
    settled(d);
  });
}

test('with no server there, a push asks once and stops', async (t) => {
  const s = await server(t, { ids: false });
  const d = copy(t, s.url);
  for (const p of ['a.html', 'b.html', 'c.html']) await d.write(p, p);
  s.control.down = true;
  await d.sync.tick();
  assert.deepEqual(s.control.unheard, ['GET /v1/state']);
  assert.equal(d.sync.status().online, false);
  s.control.down = false;
  await d.sync.tick();
  settled(d);
});

test('a server that goes away right after a push begins is sent one save and no more', async (t) => {
  const s = await server(t, { ids: false });
  const d = copy(t, s.url);
  await d.sync.tick();
  for (const p of ['a.html', 'b.html', 'c.html', 'd.html']) await d.write(p, p);
  s.control.goesAfter = 1; // the question what it serves
  await d.sync.tick();
  assert.equal(s.control.unheard.filter((r) => r.startsWith('PUT')).length, 1, s.control.unheard.join(', '));
  assert.deepEqual([d.sync.status().online, d.sync.pending().length], [false, 4]);
  s.control.goesAfter = Infinity;
  await d.sync.tick();
  settled(d);
});

// Rule: a save sent again never replaces what another device put there since, unless its bytes are kept aside.
for (const [ids, name] of [[true, 'a server that knows save ids'], [false, 'a server from before save ids']] as const) {
  test(`${name}: a repeat does not undo another device putting the old words back`, async (t) => {
    const s = await server(t, { ids });
    const d = copy(t, s.url);
    await d.write('c.html', 'one KEEP'); await d.sync.tick();
    s.faults.push('lost');
    await d.write('c.html', 'one'); await d.sync.push();
    await s.other('c.html', 'one KEEP');
    await d.sync.tick(); await d.sync.tick();
    assert.equal(await s.read('c.html'), 'one KEEP');
    assert.equal(d.read('c.html'), 'one KEEP');
    assert.deepEqual([d.sync.pending(), d.sends()], [[], []]);
  });

  test(`${name}: a repeat of a save that never landed is no clash, whatever this device did just before`, async (t) => {
    const s = await server(t, { ids });
    const d = copy(t, s.url);
    // the base comes from an own save, a pull, and a clash's fetch in turn, each not yet passed by a pull
    await d.sync.tick(); await d.write('c.html', 'one'); await d.sync.push();
    s.faults.push('drop'); await d.write('c.html', 'two'); await d.sync.push(); await d.sync.push();
    await s.other('c.html', 'three'); await d.sync.pull();
    s.faults.push('drop'); await d.write('c.html', 'four'); await d.sync.push(); await d.sync.push();
    assert.equal(await s.read('c.html'), 'four');
    assert.deepEqual(d.sync.clashes(), []);
    await s.other('c.bin', 'theirs'); await d.write('c.bin', 'mine'); await d.sync.push();
    assert.equal(d.sync.clashes().length, 1);
    s.faults.push('drop'); await d.write('c.bin', 'mine again'); await d.sync.push(); await d.sync.push();
    assert.equal(await s.read('c.bin'), 'mine again');
    assert.equal(d.sync.clashes().length, 1);
  });
}

test('a new file whose request was lost goes up even if another device deleted that path meanwhile', async (t) => {
  const s = await server(t, { ids: false });
  const d = copy(t, s.url);
  await s.other('c.html', 'old'); await d.sync.tick(); await s.remove('c.html');
  await d.write('c.html', 'mine');
  s.faults.push({ landed: true, status: 503, body: '' }, 'drop');
  await d.sync.push(); await d.sync.push(); await d.sync.push(); await d.sync.tick();
  assert.deepEqual([await s.read('c.html'), d.read('c.html')], ['mine', 'mine']);
  settled(d);
});

test('a repeat that is the first call to a server from before save ids does not go over what another device put back', async (t) => {
  const s = await server(t, { ids: true });
  const d = copy(t, s.url);
  await d.write('c.html', 'one KEEP'); await d.sync.tick();
  s.faults.push('lost');
  await d.write('c.html', 'one'); await d.sync.push();
  s.forgetIds();
  await s.other('c.html', 'one KEEP');
  await d.sync.tick();
  assert.equal(await s.read('c.html'), 'one KEEP');
  assert.equal(d.read('c.html'), 'one KEEP');
});

test('a chapter put back here is sent again when the repeat of its save finds the file gone; one taken out there goes', async (t) => {
  for (const putBack of [true, false]) {
    const s = await server(t, { ids: true });
    const d = copy(t, s.url);
    const [book, c2] = ['book-a/book.json', 'book-a/chapters/c2.html'];
    const list = (chapterOrder: string[], more = {}) => JSON.stringify({ id: 'book-a', chapterOrder, ...more });
    await d.write(book, list(['c1', 'c2'])); await d.write('book-a/chapters/c1.html', '1'); await d.write(c2, '2'); await d.sync.tick();
    await d.write(c2, '2 more'); s.faults.push('lost'); await d.sync.push();
    await s.other(book, list(['c1'], { removedChapters: ['c2'] })); await s.remove(c2);
    // put back here: this device had seen it taken out and named it again
    if (putBack) await d.write(book, list(['c1', 'c2'], { title: 'T' }));
    if (putBack) await s.other(book, list(['c1', 'c2']));
    await d.sync.tick(); await d.sync.tick(); await d.sync.tick();
    assert.equal(await s.read(c2), putBack ? '2 more' : null);
    assert.equal(d.read(c2), putBack ? '2 more' : null);
    assert.deepEqual(JSON.parse(d.read(book)!).chapterOrder, putBack ? ['c1', 'c2'] : ['c1']);
    settled(d);
  }
});
