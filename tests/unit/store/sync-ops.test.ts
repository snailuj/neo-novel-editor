import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer as createHttp, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../../../server/http.ts';
import { createOpsQueue } from '../../../src/store/sync/ops.ts';
import { createRemote, SyncOffline, type Remote } from '../../../src/store/sync/remote.ts';
import { openTestTree, tempHoard } from '../server/support.ts';
import { device } from './sync-support.ts';

interface Cleanup { after(fn: () => void | Promise<void>): void }

// A hoard server with two toy ops in the shape of Librarian-Moves-To-Server's: `notes.add`
// adds a note to notes/<page>.json and answers its id (and, with `withList`, every note of
// the page, as marks.add answers every mark); `notes.reply` adds a reply to a note by id, 404
// not_found for an id it does not know, 400 bad_payload for no text, 409 busy for "server-busy".
// An Idempotency-Key already answered gets that answer again, and the op does not run.
// `pages.append` adds a paragraph to pages/<page>.html.
// `slow` holds back the next answer, after the op has run, by that many ms.
async function opsServer(t: Cleanup) {
  const { tree } = await openTestTree(tempHoard(t));
  const files = createServer(tree, { log: () => {} });
  let n = 0;
  const calls: string[] = [];
  const keys: string[] = [];
  const answered = new Map<string, [number, unknown]>();
  // `between`: answers from something in front of the server (a proxy's 429), the op never reaching it;
  // `down`: the server answers 503 rebase_in_progress; `answer`: it answers every op with this error
  const control: { slow: number; between: number; down: boolean; answer: [number, unknown] | null } = { slow: 0, between: 0, down: false, answer: null };
  const body = (req: IncomingMessage) => new Promise<unknown>((resolve) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => resolve(s ? JSON.parse(s) : null)); });
  const reply = (res: import('node:http').ServerResponse, status: number, json: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
  const read = async (p: string): Promise<{ notes: { id: string; text: string; replies: string[] }[] }> => {
    try { return JSON.parse((await tree.read(p)).bytes.toString('utf8')); } catch { return { notes: [] }; }
  };
  const write = async (p: string, data: unknown) => {
    const version = tree.changes(0, 100000).changes.find((c) => c.path === p)?.version ?? null;
    await tree.put(p, Buffer.from(JSON.stringify(data)), version === null ? { ifNoneMatch: '*' } : { ifMatch: version });
  };
  const server = createHttp(async (req, res) => {
    const m = /^\/v1\/ops\/(.+)$/.exec(req.url ?? '');
    if (!m) { files.emit('request', req, res); return; }
    const channel = decodeURIComponent(m[1]);
    const payload = await body(req) as { page: string; text?: string; id?: string; withList?: boolean };
    calls.push(`${channel} ${JSON.stringify(payload)}`);
    const key = req.headers['idempotency-key'];
    if (typeof key === 'string') keys.push(key);
    if (control.between > 0) { control.between -= 1; res.writeHead(429, { 'Content-Type': 'text/plain' }); res.end('slow down'); return; }
    if (control.down) return reply(res, 503, { code: 'rebase_in_progress', message: 'a rebase is stuck' });
    if (control.answer) return reply(res, ...control.answer);
    const seen = typeof key === 'string' ? answered.get(key) : undefined;
    if (seen) return reply(res, seen[0], seen[1]);
    const [status, json] = await runOp(channel, payload);
    // as #39 does (isFinal): busy, stale and an { ok: false } stale or held answer are not kept under the key
    const notFinal = (json as { code?: string }).code === 'busy' || ['stale', 'held'].includes(((json as { result?: { reason?: string } }).result ?? {}).reason ?? '');
    if (typeof key === 'string' && status < 500 && !notFinal) answered.set(key, [status, json]);
    const wait = control.slow;
    control.slow = 0;
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    if (!res.destroyed) reply(res, status, json);
  });
  async function runOp(channel: string, payload: { page: string; text?: string; id?: string; withList?: boolean }): Promise<[number, unknown]> {
    if (channel === 'pages.append') {
      const page = `pages/${payload.page}.html`;
      const old = await tree.read(page).catch(() => null);
      await tree.put(page, Buffer.from(`${old?.bytes.toString('utf8') ?? ''}<p>${payload.text}</p>\n`), old ? { ifMatch: old.version } : { ifNoneMatch: '*' });
      return [200, { result: null, seq: tree.currentSeq() }];
    }
    const p = `notes/${payload.page}.json`;
    const data = await read(p);
    if (!payload.text || payload.text === 'server-refuses') return [400, { code: 'bad_payload', message: 'no text' }];
    if (payload.text === 'server-busy') return [409, { code: 'busy', message: 'try later' }];
    // an answer that is not a refusal but says the op did nothing, as pages.write's and pages.edit's do
    if (payload.text === 'server-owned' || payload.text === 'server-stale') return [200, { result: { ok: false, reason: payload.text.slice(7) }, seq: tree.currentSeq() }];
    if (channel === 'notes.add') {
      n += 1;
      const note = { id: `srv-${n}`, text: payload.text, replies: [] };
      data.notes.push(note);
      await write(p, data);
      return [200, { result: payload.withList ? { id: note.id, notes: data.notes } : { id: note.id }, seq: tree.currentSeq() }];
    }
    const note = data.notes.find((x) => x.id === payload.id);
    if (!note) return [404, { code: 'not_found', message: 'no such note' }];
    note.replies.push(payload.text);
    await write(p, data);
    return [200, { result: null, seq: tree.currentSeq() }];
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await tree.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, tree, calls, keys, control, read, write };
}

const CHANNELS = new Set(['notes.add', 'notes.reply', 'pages.append']);

/** A device with an ops queue whose local handlers do what the toy ops do, on the local copy, with local ids. */
function opsDevice(t: Cleanup, url: string, online: { on: boolean }, options: { timeoutMs?: number; root?: string; now?: () => number; duringOp?: () => void; whileWriting?: () => void; get?: (p: string) => void } = {}) {
  const plain = createRemote({ url, device: 'd', timeoutMs: options.timeoutMs ?? 5000 });
  // `duringOp` runs while an op is on its way to the server
  // `get` runs before each fetch of a file, and can refuse it
  const real: Remote = {
    ...plain,
    op: async (c, p, k) => { options.duringOp?.(); return plain.op(c, p, k); },
    get: async (p) => { options.get?.(p); return plain.get(p); },
  };
  const dead = createRemote({ url: 'http://127.0.0.1:9', device: 'd', timeoutMs: 2000 });
  const remote = () => (online.on ? real : dead);
  const box: { d?: ReturnType<typeof device> } = {};
  const switching: Remote = new Proxy(real, { get: (_t, k) => (remote() as unknown as Record<string | symbol, unknown>)[k] });
  const d = device(t, null, { remote: switching, root: options.root });
  box.d = d;
  const ops = createOpsQueue({ root: d.root, sync: d.sync, remote, log: (s, x) => d.logs.push(`${s}: ${String(x)}`), channels: CHANNELS, now: options.now });
  d.sync.setAfterPush((r) => ops.flush(r));
  let n = 0;
  const file = (page: string) => path.join(d.root, 'notes', `${page}.json`);
  const localRead = (page: string) => { try { return JSON.parse(fs.readFileSync(file(page), 'utf8')); } catch { return { notes: [] }; } };
  const localWrite = (page: string, data: unknown) => { fs.mkdirSync(path.dirname(file(page)), { recursive: true }); fs.writeFileSync(file(page), JSON.stringify(data)); };
  const handlers: Record<string, (p: unknown) => unknown> = {
    'notes.add': (raw) => {
      const p = raw as { page: string; text: string; withList?: boolean };
      if (!p.text) throw new TypeError('no text');
      n += 1;
      const data = localRead(p.page);
      const note = { id: `loc-${n}`, text: p.text, replies: [] as string[] };
      data.notes.push(note);
      localWrite(p.page, data);
      return p.withList ? { id: note.id, notes: data.notes } : { id: note.id };
    },
    'notes.reply': (raw) => {
      const p = raw as { page: string; text: string; id: string };
      const data = localRead(p.page);
      const note = data.notes.find((x: { id: string }) => x.id === p.id);
      if (!note) throw new RangeError('no such note');
      note.replies.push(p.text);
      localWrite(p.page, data);
      return null;
    },
    'notes.list': (raw) => localRead((raw as { page: string }).page),
  };
  handlers['pages.append'] = (raw) => {
    const p = raw as { page: string; text: string };
    const at = path.join(d.root, 'pages', `${p.page}.html`);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.appendFileSync(at, `<p>${p.text}</p>\n`);
    return null;
  };
  // `whileWriting` runs after the op's own write and before the queue looks at what changed
  const call = (channel: string, payload: unknown) => ops.call(channel, payload, (p) => { const out = handlers[channel](p); options.whileWriting?.(); return out; });
  return { d, ops, call, localRead };
}

// Rule: online, an op is the server's to run, and its files are in the copy by the time the window has the answer.
test('online, an op runs on the server and its file is here when it answers', async (t) => {
  const s = await opsServer(t);
  const { d, call, localRead } = opsDevice(t, s.url, { on: true });
  assert.deepEqual(await call('notes.add', { page: 'p', text: 'hello' }), { id: 'srv-1' });
  assert.deepEqual(localRead('p').notes.map((x: { id: string }) => x.id), ['srv-1']);
  assert.deepEqual(d.sync.pending(), []);
});

test('channels not queued (reads) answer from the copy, with no request', async (t) => {
  const s = await opsServer(t);
  const { call } = opsDevice(t, s.url, { on: true });
  assert.deepEqual(await call('notes.list', { page: 'p' }), { notes: [] });
  assert.deepEqual(s.calls, []);
});

test('online, a permanent refusal reaches the caller and nothing is queued', async (t) => {
  const s = await opsServer(t);
  const { ops, call } = opsDevice(t, s.url, { on: true });
  await assert.rejects(call('notes.add', { page: 'p', text: '' }), /refused by the server \(400 bad_payload\)/);
  assert.equal(ops.pending(), 0);
});

// Rule: offline, an op answers from the copy at once; its file is never sent as a file; once back, the op runs on the server and the server's file replaces the local one.
test('offline, an op answers here, is queued, and on reconnect runs on the server in place of a file send', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const { d, ops, call, localRead } = opsDevice(t, s.url, online);
  assert.deepEqual(await call('notes.add', { page: 'p', text: 'hello' }), { id: 'loc-1' });
  assert.equal(ops.pending(), 1);
  assert.deepEqual(localRead('p').notes.map((x: { id: string }) => x.id), ['loc-1']);
  online.on = true;
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.deepEqual(s.calls, ['notes.add {"page":"p","text":"hello"}']);
  assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.id), ['srv-1'], 'the op made the file, not a file send');
  assert.deepEqual(localRead('p').notes.map((x: { id: string }) => x.id), ['srv-1']);
  assert.deepEqual([d.sync.pending(), d.sync.clashes()], [[], []]);
});

test('an id the server gave in place of a local one is put into the later queued ops', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const { d, call } = opsDevice(t, s.url, online);
  const { id } = await call('notes.add', { page: 'p', text: 'hello' }) as { id: string };
  await call('notes.reply', { page: 'p', id, text: 'a reply' });
  online.on = true;
  await d.sync.tick();
  assert.deepEqual((await s.read('notes/p.json')).notes, [{ id: 'srv-1', text: 'hello', replies: ['a reply'] }]);
});

test('while ops are queued, a new op queues behind them even online, so the order holds', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const { d, ops, call } = opsDevice(t, s.url, online);
  const { id } = await call('notes.add', { page: 'p', text: 'first' }) as { id: string };
  online.on = true;
  await call('notes.reply', { page: 'p', id, text: 'second' });
  assert.equal(ops.pending(), 2);
  assert.deepEqual(s.calls, []);
  await d.sync.tick();
  assert.deepEqual((await s.read('notes/p.json')).notes, [{ id: 'srv-1', text: 'first', replies: ['second'] }]);
});

test('a queued op the server refuses keeps what it wrote here aside and puts the server copy back', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const { d, ops, call, localRead } = opsDevice(t, s.url, online);
  await call('notes.add', { page: 'q', text: 'server-refuses' });
  assert.equal(ops.pending(), 1);
  online.on = true;
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.ok(d.logs.some((l) => /refused by the server \(400 bad_payload\)/.test(l)), d.logs.join('\n'));
  assert.deepEqual(localRead('q'), { notes: [] }, 'the server has no such file, so neither has the copy');
  const kept = fs.readdirSync(path.join(d.root, '.neo-sync', 'clashes'), { recursive: true }).map(String).filter((f) => f.endsWith('q.json'));
  assert.equal(kept.length, 1);
  assert.deepEqual(await s.read('notes/q.json'), { notes: [] });
});

// Rule: an op never double-applies: one that changes a file with unsent edits travels inside that file.
test('an offline op on a file with an unsent edit goes up inside the file, not as an op', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const { d, ops, call } = opsDevice(t, s.url, online);
  await d.write('notes/r.json', JSON.stringify({ notes: [{ id: 'hand', text: 't', replies: [] }] }));
  await call('notes.reply', { page: 'r', id: 'hand', text: 'r1' });
  assert.equal(ops.pending(), 0);
  online.on = true;
  await d.sync.tick();
  assert.deepEqual(s.calls, []);
  assert.deepEqual((await s.read('notes/r.json')).notes[0].replies, ['r1']);
});

test('queued ops survive a restart and are sent', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const first = opsDevice(t, s.url, online);
  await first.call('notes.add', { page: 'p', text: 'kept' });
  await first.d.sync.stop();
  const again = device(t, s.url, { root: first.d.root });
  const ops = createOpsQueue({ root: again.root, sync: again.sync, remote: () => createRemote({ url: s.url, device: 'd' }), log: () => {}, channels: CHANNELS });
  again.sync.setAfterPush((r) => ops.flush(r));
  online.on = true;
  await again.sync.tick();
  assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.id), ['srv-1'], 'the op made it, not a file send before the queue was read');
  assert.equal(ops.pending(), 0);
  assert.deepEqual(again.sync.pending(), []);
});

// Rule: a server that does not serve ops (before Librarian-Moves-To-Server) costs nothing: the op runs here and its files travel as files.
test('a server with no ops route: online calls run here, queued ones are let go as files', async (t) => {
  const hoard = tempHoard(t);
  const { startServer } = await import('../server/support.ts');
  const { client } = await startServer(t, hoard);
  const online = { on: false };
  const { d, ops, call, localRead } = opsDevice(t, client.url, online);
  await call('notes.add', { page: 'p', text: 'queued' });
  assert.equal(ops.pending(), 1);
  online.on = true;
  assert.deepEqual(await call('notes.add', { page: 'p', text: 'now' }), { id: 'loc-2' }, 'queued behind the first');
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.deepEqual(await call('notes.add', { page: 'p', text: 'later' }), { id: 'loc-3' });
  await d.sync.tick();
  const server = JSON.parse((await client.get('notes/p.json')).body.toString('utf8'));
  assert.deepEqual(server.notes.map((x: { text: string }) => x.text), ['queued', 'now', 'later']);
  assert.deepEqual(localRead('p'), server);
  assert.deepEqual([d.sync.pending(), d.sync.clashes()], [[], []]);
});

// Rule: an op runs on the server once, however many times it is sent: every send of one op carries the same key, across restarts.
test('an answer slower than the timeout does not run the op twice', async (t) => {
  const s = await opsServer(t);
  const { d, ops, call, localRead } = opsDevice(t, s.url, { on: true }, { timeoutMs: 300 });
  s.control.slow = 1000;
  assert.deepEqual(await call('notes.add', { page: 'p', text: 'once' }), { id: 'loc-1' }, 'the timeout made it run here');
  assert.equal(ops.pending(), 1);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.equal(s.keys.length, 2);
  assert.equal(s.keys[0], s.keys[1], 'the resend carried the first key');
  assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.text), ['once']);
  assert.deepEqual(localRead('p').notes.map((x: { id: string }) => x.id), ['srv-1']);
});

test('an op sent before a crash is sent again under the same key after it', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const first = opsDevice(t, s.url, online);
  await first.call('notes.add', { page: 'p', text: 'kept' });
  await first.call('notes.add', { page: 'p', text: 'also' });
  // the server runs both, and the device dies before it writes the answers down
  online.on = true;
  const lines = fs.readFileSync(path.join(first.d.root, '.neo-sync', 'ops.jsonl'), 'utf8');
  await first.d.sync.tick();
  await first.d.sync.stop();
  fs.writeFileSync(path.join(first.d.root, '.neo-sync', 'ops.jsonl'), lines);
  const again = opsDevice(t, s.url, online, { root: first.d.root });
  await again.d.sync.tick();
  assert.equal(again.ops.pending(), 0);
  assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.text), ['kept', 'also'], 'each op ran once');
  assert.deepEqual([...new Set(s.keys)].length, 2);
});

// Rule: a queued op that names a local id reaches the thing that op made, never another device's.
test('a reply queued on a new note lands on that note when the answer lists other devices\' notes too', async (t) => {
  const s = await opsServer(t);
  await s.write('notes/p.json', { notes: [{ id: 'srv-0', text: 'from another device', replies: [] }] });
  const online = { on: false };
  const { d, call } = opsDevice(t, s.url, online);
  const { id } = await call('notes.add', { page: 'p', text: 'mine', withList: true }) as { id: string };
  await call('notes.reply', { page: 'p', id, text: 'my reply' });
  online.on = true;
  await d.sync.tick();
  const notes = (await s.read('notes/p.json')).notes;
  assert.deepEqual(notes.find((x) => x.text === 'from another device')!.replies, []);
  assert.deepEqual(notes.find((x) => x.text === 'mine')!.replies, ['my reply']);
});

// Rule: the map of local ids to server ids forgets an id once no window can still hold it.
test('learned ids are forgotten after a week', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  let now = Date.UTC(2026, 0, 1);
  const { d, call } = opsDevice(t, s.url, online, { now: () => now });
  await call('notes.add', { page: 'p', text: 'one' });
  online.on = true;
  await d.sync.tick();
  const file = path.join(d.root, '.neo-sync', 'ops.jsonl');
  assert.match(fs.readFileSync(file, 'utf8'), /loc-1/);
  now += 8 * 24 * 60 * 60_000;
  online.on = false;
  await call('notes.add', { page: 'p', text: 'two' });
  online.on = true;
  await d.sync.tick();
  const text = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(text, /"loc-1"/);
  assert.match(text, /loc-2/);
});

// Rule: one op the server keeps putting off waits at the head of the queue, and never stops the pull.
test('an op the server keeps putting off holds the queue but not the pull', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const { d, ops, call } = opsDevice(t, s.url, online);
  await call('notes.add', { page: 'p', text: 'server-busy' });
  await call('notes.add', { page: 'p', text: 'behind it' });
  await s.tree.put('other.html', Buffer.from('<p>from another device</p>'), { ifNoneMatch: '*' });
  online.on = true;
  await d.sync.tick();
  assert.equal(d.read('other.html'), '<p>from another device</p>', 'the pull ran');
  assert.equal(ops.pending(), 2, 'the op behind it waits, so the order holds');
  assert.equal(d.sync.status().online, true);
  await d.sync.tick();
  assert.equal(d.logs.filter((l) => /409 busy/.test(l)).length, 1, `logged once: ${d.logs.join(' | ')}`);
});

// Rule: the server's copy that ends a hold never replaces words written to that file from outside the store meanwhile.
test('an edit made outside the store to a held file outlives the op that held it', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const { d, ops, call } = opsDevice(t, s.url, online);
  await call('notes.add', { page: 'p', text: 'queued' });
  const file = path.join(d.root, 'notes', 'p.json');
  fs.writeFileSync(file, JSON.stringify({ notes: [{ id: 'hand', text: 'typed outside', replies: [] }] }));
  online.on = true;
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  const here = fs.readFileSync(file, 'utf8');
  const kept = d.sync.clashes().map((c) => (c.kept ? fs.readFileSync(path.join(d.root, ...c.kept.split('/')), 'utf8') : ''));
  assert.ok([here, ...kept].some((x) => x.includes('typed outside')), `the outside words survive: ${here} | ${kept.join(' | ')}`);
});

// Rule: the server's copy that ends a hold never replaces words written to that file from outside the store during the op's round trip.
test('an edit made outside the store while a held op is on its way outlives the op', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  let file = '';
  let armed = false;
  const { d, ops, call } = opsDevice(t, s.url, online, { duringOp: () => { if (armed) { armed = false; fs.writeFileSync(file, JSON.stringify({ notes: [{ id: 'hand', text: 'typed outside', replies: [] }] })); } } });
  file = path.join(d.root, 'notes', 'p.json');
  await call('notes.add', { page: 'p', text: 'queued' });
  online.on = true;
  armed = true;
  await d.sync.tick();
  assert.equal(armed, false, 'the outside edit ran during the op');
  assert.equal(ops.pending(), 0);
  const here = fs.readFileSync(file, 'utf8');
  const kept = d.sync.clashes().map((c) => (c.kept ? fs.readFileSync(path.join(d.root, ...c.kept.split('/')), 'utf8') : ''));
  assert.ok([here, ...kept].some((x) => x.includes('typed outside')), `the outside words survive: ${here} | ${kept.join(' | ')}`);
});

// Rule: no refusal holds the queue for good: an op put off for long enough is refused on the record, its local words kept aside, and the ops behind it go.
test('an op put off for over an hour and twenty tries is refused, kept aside and recorded, and the queue moves on', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  let now = Date.UTC(2026, 0, 1);
  const { d, ops, call } = opsDevice(t, s.url, online, { now: () => now });
  await call('notes.add', { page: 'q', text: 'server-busy' });
  await call('notes.add', { page: 'p', text: 'behind it' });
  online.on = true;
  for (let i = 0; i < 25 && ops.pending() === 2; i += 1) { await d.sync.tick(); now += 5 * 60_000; }
  assert.equal(ops.pending(), 0);
  assert.equal(new Set(s.keys.filter((_, i) => s.calls[i]?.includes('server-busy'))).size, 1, 'every send of the op used one key');
  const [clash] = d.sync.clashes();
  assert.equal(clash.kind, 'refused');
  assert.match(clash.code ?? '', /409 busy/);
  assert.match(fs.readFileSync(path.join(d.root, ...clash.kept!.split('/')), 'utf8'), /server-busy/);
  assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.text), ['behind it']);
});

test('a queued op the server refuses for good leaves a clash record', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const { d, call } = opsDevice(t, s.url, online);
  await call('notes.add', { page: 'q', text: 'server-refuses' });
  online.on = true;
  await d.sync.tick();
  const [clash] = d.sync.clashes();
  assert.deepEqual([clash.kind, clash.path, clash.code], ['refused', 'notes/q.json', '400 bad_payload']);
});

// Rule: an op the server answers with { ok: false } did nothing there, so its local words are never replaced without a record.
test('an op answered { ok: false, reason: owned } is refused for good, kept aside and recorded', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const { d, ops, call } = opsDevice(t, s.url, online);
  await call('notes.add', { page: 'q', text: 'server-owned' });
  online.on = true;
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  const [clash] = d.sync.clashes();
  assert.deepEqual([clash.kind, clash.code], ['refused', 'owned']);
  assert.match(fs.readFileSync(path.join(d.root, ...clash.kept!.split('/')), 'utf8'), /server-owned/);
});

test('an op answered { ok: false, reason: stale } is put off, then refused on the record, and never holds the queue for good', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  let now = Date.UTC(2026, 0, 1);
  const { d, ops, call } = opsDevice(t, s.url, online, { now: () => now });
  await call('notes.add', { page: 'q', text: 'server-stale' });
  online.on = true;
  await d.sync.tick();
  assert.equal(ops.pending(), 1, 'put off, not taken as done');
  assert.deepEqual(d.sync.clashes(), []);
  for (let i = 0; i < 25 && ops.pending() === 1; i += 1) { now += 5 * 60_000; await d.sync.tick(); }
  assert.equal(ops.pending(), 0);
  const [clash] = d.sync.clashes();
  assert.deepEqual([clash.kind, clash.code], ['refused', 'stale']);
  assert.match(fs.readFileSync(path.join(d.root, ...clash.kept!.split('/')), 'utf8'), /server-stale/);
});

// Rule: once a send under a key may have reached the server, every later send of that op uses the same key.
test('a retry that a proxy refuses after a lost answer keeps the key, so the op runs once', async (t) => {
  const s = await opsServer(t);
  const { d, ops, call } = opsDevice(t, s.url, { on: true }, { timeoutMs: 300 });
  s.control.slow = 1000;
  await call('notes.add', { page: 'p', text: 'once' });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  s.control.between = 1;
  await d.sync.tick();
  assert.equal(ops.pending(), 1, 'the proxy put it off');
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.equal(new Set(s.keys).size, 1, `one key for every send: ${s.keys.join(' ')}`);
  assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.text), ['once']);
});

// Rule: only the library server's own verdict on an op uses up its tries; a server that is down or a proxy that refuses makes it wait, as long as that lasts, without stopping the pull.
for (const [name, set] of [
  ['a 503 rebase_in_progress', (c: { down: boolean; between: number }) => { c.down = true; }],
  ['a proxy\'s 429', (c: { down: boolean; between: number }) => { c.between = 1000; }],
] as const) {
  test(`${name} lasting hours keeps the op waiting, never refused, and the pull goes on`, async (t) => {
    const s = await opsServer(t);
    const online = { on: false };
    let now = Date.UTC(2026, 0, 1);
    const { d, ops, call } = opsDevice(t, s.url, online, { now: () => now });
    await call('notes.add', { page: 'p', text: 'valid' });
    set(s.control);
    online.on = true;
    for (let i = 0; i < 30; i += 1) { now += 10 * 60_000; await d.sync.tick(); }
    assert.equal(ops.pending(), 1);
    assert.deepEqual(d.sync.clashes(), []);
    await s.tree.put('other.html', Buffer.from('<p>from another device</p>'), { ifNoneMatch: '*' });
    await d.sync.tick();
    assert.equal(d.read('other.html'), '<p>from another device</p>', 'the pull ran');
    s.control.down = false; s.control.between = 0;
    await d.sync.tick();
    assert.equal(ops.pending(), 0);
    assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.text), ['valid']);
  });
}

/** Everywhere the words of a device can be: its files, the server's, and what it kept aside. */
async function everywhere(d: ReturnType<typeof device>, tree: Awaited<ReturnType<typeof opsServer>>['tree']): Promise<string> {
  const kept = d.sync.clashes().map((c) => (c.kept ? fs.readFileSync(path.join(d.root, ...c.kept.split('/')), 'utf8') : ''));
  const server = await Promise.all(tree.changes(0, 100000).changes.filter((c) => c.version !== null).map(async (c) => (await tree.read(c.path)).bytes.toString('utf8')));
  return [...Object.values(d.files()), ...server, ...kept].join('\n');
}
const outside = (root: string, p: string, text: string) => { const at = path.join(root, ...p.split('/')); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); };

// Rule: an offline op holds only what it wrote itself; a change made to the copy by anything else is never replaced unseen by the server's copy.
for (const queuedFirst of [false, true]) {
  test(`an outside edit no scan has seen outlives an offline op on the same file${queuedFirst ? ', with an earlier op already holding it' : ''}`, async (t) => {
    const s = await opsServer(t);
    const online = { on: true };
    const { d, ops, call } = opsDevice(t, s.url, online);
    await d.write('pages/w.html', '<p>first</p>\n');
    await d.sync.tick();
    online.on = false;
    if (queuedFirst) await call('pages.append', { page: 'w', text: 'held' });
    outside(d.root, 'pages/w.html', `${d.read('pages/w.html')}<p>typed outside</p>\n`);
    await call('pages.append', { page: 'w', text: 'appended' });
    online.on = true;
    for (let i = 0; i < 3; i += 1) await d.sync.tick();
    assert.equal(ops.pending(), 0);
    assert.deepEqual(d.sync.pending(), []);
    const all = await everywhere(d, s.tree);
    for (const words of ['typed outside', 'appended']) assert.ok(all.includes(words), `${words} survives: ${all}`);
  });
}

test('outside changes to other files while an offline op writes go up as files', async (t) => {
  const s = await opsServer(t);
  const online = { on: true };
  let root = '';
  let armed = false;
  const { d, ops, call } = opsDevice(t, s.url, online, { whileWriting: () => {
    if (!armed) return;
    armed = false;
    outside(root, 'book.json', '{"title":"Renamed"}');
    outside(root, 'new.html', '<p>brand new</p>');
    fs.rmSync(path.join(root, 'gone.html'));
  } });
  root = d.root;
  await d.write('book.json', '{"title":"Old"}');
  await d.write('gone.html', '<p>to go</p>');
  await d.sync.tick();
  online.on = false;
  armed = true;
  await call('notes.add', { page: 'p', text: 'the op' });
  assert.equal(armed, false);
  assert.equal(ops.pending(), 1, 'the op is queued');
  online.on = true;
  await d.sync.tick();
  assert.equal((await s.tree.read('book.json')).bytes.toString('utf8'), '{"title":"Renamed"}');
  assert.equal((await s.tree.read('new.html')).bytes.toString('utf8'), '<p>brand new</p>');
  await assert.rejects(s.tree.read('gone.html'));
  assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.id), ['srv-1'], 'the op ran on the server, once');
  assert.deepEqual([d.read('book.json'), d.read('new.html'), d.read('gone.html')], ['{"title":"Renamed"}', '<p>brand new</p>', null]);
  assert.deepEqual([d.sync.pending(), d.sync.clashes()], [[], []]);
});

for (const [kind, channel, p, edit] of [
  ['page', 'pages.append', 'pages/p.html', (text: string) => `${text}<p>typed outside</p>\n`],
  ['sidecar', 'notes.add', 'notes/p.json', (text: string) => { const j = JSON.parse(text); j.notes.push({ id: 'hand', text: 'typed outside', replies: [] }); return JSON.stringify(j); }],
] as const) {
  test(`an outside edit to the ${kind} an offline op is writing outlives the op`, async (t) => {
    const s = await opsServer(t);
    const online = { on: false };
    let root = '';
    const { d, ops, call } = opsDevice(t, s.url, online, { whileWriting: () => outside(root, p, edit(fs.readFileSync(path.join(root, ...p.split('/')), 'utf8'))) });
    root = d.root;
    await call(channel, { page: 'p', text: 'the op' });
    assert.equal(ops.pending(), 1, 'the op is queued');
    online.on = true;
    for (let i = 0; i < 3; i += 1) await d.sync.tick();
    assert.deepEqual([ops.pending(), d.sync.pending()], [0, []]);
    assert.ok((await everywhere(d, s.tree)).includes('typed outside'));
  });
}

// Rule: the op's own file is still the op's when the server ran it, and a pull brought it here, before the lost answer made it run here too.
test('an op the server ran and a pull brought here before it ran here too stands once', async (t) => {
  const s = await opsServer(t);
  const { d, ops, call } = opsDevice(t, s.url, { on: true }, { timeoutMs: 600 });
  s.control.slow = 1500;
  const answer = call('notes.add', { page: 'p', text: 'once' });
  while (!d.read('notes/p.json')) await d.sync.tick();
  await answer;
  assert.equal(ops.pending(), 1);
  assert.equal(JSON.parse(d.read('notes/p.json')!).notes.length, 2, 'here twice until the op is answered');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  for (let i = 0; i < 2; i += 1) await d.sync.tick();
  assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.text), ['once']);
  assert.deepEqual(JSON.parse(d.read('notes/p.json')!).notes.length, 1);
  assert.deepEqual([ops.pending(), d.sync.pending(), d.sync.clashes()], [0, [], []]);
});

// Rule: a refused op's local words are kept aside even when a later queued op wrote the same file.
test('a refused op with another op queued behind it on the same file keeps its words aside', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const { d, ops, call } = opsDevice(t, s.url, online);
  await call('notes.add', { page: 'p', text: 'server-refuses' });
  await call('notes.add', { page: 'p', text: 'fine' });
  online.on = true;
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.text), ['fine']);
  assert.ok((await everywhere(d, s.tree)).includes('server-refuses'));
  assert.deepEqual(d.sync.clashes().map((c) => c.kind), ['refused']);
});

// Rule: an error in the library server's own form is its verdict on the op: final, unless it is one of the few that pass.
for (const code of ['bad_move', 'bad_name', 'bad_path', 'too_large', 'precondition_required', 'method_not_allowed', 'a_code_made_up_later']) {
  test(`an op the server answers with ${code} is refused on the record and the queue moves on`, async (t) => {
    const s = await opsServer(t);
    const online = { on: false };
    const { d, ops, call } = opsDevice(t, s.url, online);
    await call('notes.add', { page: 'q', text: 'refused words' });
    online.on = true;
    s.control.answer = [400, { code, message: 'no' }];
    await d.sync.tick();
    assert.equal(ops.pending(), 0);
    assert.deepEqual(d.sync.clashes().map((c) => [c.kind, c.code]), [['refused', `400 ${code}`]]);
    await assert.rejects(call('notes.add', { page: 'q', text: 'online' }), (err: { code?: string }) => err.code === code, 'and online the caller hears it');
    s.control.answer = null;
    await call('notes.add', { page: 'p', text: 'behind it' });
    assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.text), ['behind it']);
  });
}

test('an op that breaks the server every time (500 internal) is refused after its tries; a gateway error in the same form is waited out', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  let now = Date.UTC(2026, 0, 1);
  const { d, ops, call } = opsDevice(t, s.url, online, { now: () => now });
  await call('notes.add', { page: 'q', text: 'breaks it' });
  online.on = true;
  s.control.answer = [429, { code: 'rate_limited', message: 'slow down' }];
  for (let i = 0; i < 30; i += 1) { now += 10 * 60_000; await d.sync.tick(); }
  assert.equal(ops.pending(), 1, 'a gateway says nothing about the op');
  s.control.answer = [500, { code: 'internal', message: 'internal error' }];
  for (let i = 0; i < 25; i += 1) { now += 10 * 60_000; await d.sync.tick(); }
  assert.equal(ops.pending(), 0);
  assert.deepEqual(d.sync.clashes().map((c) => [c.kind, c.code]), [['refused', '500 internal']]);
});

// Rule: a server that does not run librarian ops leaves them to the device, whichever way it says so: no route (404), or not set up for them (503 tool_unavailable).
test('a server not set up for ops (503): online calls run here, queued ones are let go as files', async (t) => {
  const s = await opsServer(t);
  s.control.answer = [503, { code: 'tool_unavailable', message: 'the librarian ops are not configured' }];
  const online = { on: false };
  const { d, ops, call, localRead } = opsDevice(t, s.url, online);
  await call('notes.add', { page: 'p', text: 'queued' });
  online.on = true;
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.deepEqual(await call('notes.add', { page: 'p', text: 'later' }), { id: 'loc-2' });
  assert.equal(ops.pending(), 0, 'run here, not queued');
  await d.sync.tick();
  assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.text), ['queued', 'later']);
  assert.deepEqual(await s.read('notes/p.json'), localRead('p'));
  assert.deepEqual([d.sync.pending(), d.sync.clashes()], [[], []]);
});

// Rules for an op that is done on the server and whose files cannot be brought down yet: it
// waits alone. The ops behind it go up, the pull runs, and what a refused one wrote here is kept
// aside once, however many ticks it takes.
const locked = (t: Cleanup, d: ReturnType<typeof device>, p: string) => {
  const real = fs.renameSync;
  const at = path.join(d.root, ...p.split('/'));
  const mocked = { on: true };
  fs.renameSync = (from, to) => {
    if (mocked.on && String(to) === at) throw Object.assign(new Error(`EBUSY: resource busy or locked, rename '${p}'`), { code: 'EBUSY' });
    return real(from, to);
  };
  t.after(() => { fs.renameSync = real; });
  return mocked;
};

for (const refused of [true, false]) {
  test(`the file of ${refused ? 'a refused' : 'an accepted'} op is locked: it waits alone, and is kept aside at most once`, async (t) => {
    const s = await opsServer(t);
    const online = { on: false };
    const { d, ops, call } = opsDevice(t, s.url, online);
    await s.write('notes/q.json', { notes: [{ id: 'srv-0', text: 'there before', replies: [] }] });
    online.on = true; await d.sync.tick(); online.on = false;
    await call('notes.add', { page: 'q', text: refused ? 'server-refuses' : 'fine' });
    await call('notes.add', { page: 'other', text: 'behind it' });
    await s.tree.put('from-b.html', Buffer.from('<p>from another device</p>'), { ifNoneMatch: '*' });
    const lock = locked(t, d, 'notes/q.json');
    online.on = true;
    for (let i = 0; i < 4; i += 1) await d.sync.tick();
    assert.equal(d.read('from-b.html'), '<p>from another device</p>', 'the pull ran');
    assert.deepEqual((await s.read('notes/other.json')).notes.map((n) => n.text), ['behind it'], 'the op behind it went up');
    assert.equal(ops.pending(), 1);
    assert.equal(d.sync.clashes().length, refused ? 1 : 0);
    assert.equal(s.calls.length, 2, 'neither op was sent again');
    assert.ok(d.logs.filter((l) => /EBUSY/.test(l)).length === 1, `logged once: ${d.logs.join(' | ')}`);
    // a new process on the same folder still has only that file to bring in
    const again = opsDevice(t, s.url, online, { root: d.root });
    await again.d.sync.tick();
    assert.equal(again.d.sync.clashes().length, refused ? 1 : 0);
    lock.on = false;
    await again.d.sync.tick();
    assert.equal(again.ops.pending(), 0);
    assert.deepEqual(again.d.sync.pending(), []);
    assert.equal(again.d.sync.clashes().length, refused ? 1 : 0);
    assert.equal(again.d.read('notes/q.json'), (await s.tree.read('notes/q.json')).bytes.toString('utf8'));
  });
}

test('the fetch after an op is refused every time: the ops behind it still go up, and its words are kept aside', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const bad = { on: true, asked: 0 };
  const { d, ops, call } = opsDevice(t, s.url, online, { get: (p) => { if (bad.on && p === 'notes/q.json') { bad.asked += 1; throw new SyncOffline(`GET ${p}: 403`); } } });
  await call('notes.add', { page: 'q', text: 'server-refuses' });
  await call('notes.add', { page: 'other', text: 'behind it' });
  await call('notes.add', { page: 'q', text: 'fine' });
  online.on = true;
  for (let i = 0; i < 4; i += 1) await d.sync.tick();
  assert.deepEqual((await s.read('notes/other.json')).notes.map((n) => n.text), ['behind it']);
  assert.deepEqual((await s.read('notes/q.json')).notes.map((n) => n.text), ['fine']);
  assert.equal(ops.pending(), 2);
  assert.equal(d.sync.clashes().length, 1);
  assert.match(fs.readFileSync(path.join(d.root, ...d.sync.clashes()[0].kept!.split('/')), 'utf8'), /server-refuses/);
  bad.on = false;
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.deepEqual(d.sync.pending(), []);
  assert.equal(d.read('notes/q.json'), (await s.tree.read('notes/q.json')).bytes.toString('utf8'));
});

test('when every fetch is refused the queue asks a few times and stops', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const bad = { on: true, asked: 0 };
  const { d, ops, call } = opsDevice(t, s.url, online, { get: (p) => { if (bad.on) { bad.asked += 1; throw new SyncOffline(`GET ${p}: 403`); } } });
  for (let i = 0; i < 12; i += 1) await call('notes.add', { page: `p${i}`, text: `t${i}` });
  online.on = true;
  await d.sync.tick();
  assert.ok(bad.asked <= 6, `asked ${bad.asked} times`); // three by the queue, three by the pull
  assert.equal(ops.pending(), 12);
  bad.on = false;
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
});

test('a fault in the queue does not keep the pull from running', async (t) => {
  const s = await opsServer(t);
  const { d } = opsDevice(t, s.url, { on: true });
  await s.tree.put('from-b.html', Buffer.from('<p>b</p>'), { ifNoneMatch: '*' });
  d.sync.setAfterPush(async () => { throw new Error('EIO: ops.jsonl'); });
  await d.sync.tick();
  assert.equal(d.read('from-b.html'), '<p>b</p>');
  assert.equal(d.logs.filter((l) => /EIO/.test(l)).length, 1);
});
