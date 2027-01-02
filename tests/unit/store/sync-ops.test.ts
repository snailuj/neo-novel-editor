import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createServer as createHttp, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { refusal } from '../../../server/guard.ts';
import { createServer } from '../../../server/http.ts';
import { createOpsQueue } from '../../../src/store/sync/ops.ts';
import { createRemote, SyncOffline, type Remote } from '../../../src/store/sync/remote.ts';
import { openTestTree, tempHoard } from '../server/support.ts';
import type { Tree } from '../../../server/tree.ts';
import { device, foldCase } from './sync-support.ts';

interface Cleanup { after(fn: () => void | Promise<void>): void }

// A hoard server with two toy ops in the shape of Librarian-Moves-To-Server's: `notes.add`
// adds a note to notes/<page>.json and answers its id (and, with `withList`, every note of
// the page, as marks.add answers every mark); `notes.reply` adds a reply to a note by id, 404
// not_found for an id it does not know, 400 bad_payload for no text, 409 busy for "server-busy".
// An Idempotency-Key already answered gets that answer again, and the op does not run.
// `pages.append` adds a paragraph to pages/<page>.html. `pages.edit`, `pages.create` and `pages.rename`
// are the app's, on the paths they name: an edit whose `before` is not the page answers { ok: false, stale },
// `marks.add` puts a comment on a page there is, and a rename takes the page's comments along and changes the links to it in the pages `links` names.
// `slow` holds back the next answer, after the op has run, by that many ms.
/** Where a new or renamed page goes: `path` as the tests write it, from the root, or as the app sends it, inside the page's tree. */
const target = (payload: unknown): string => {
  const { id, tree, path: p, newPath } = payload as { id?: string; tree?: string; path?: string; newPath?: string };
  if (newPath !== undefined) return `${id!.slice(0, id!.indexOf('/'))}/${newPath}`;
  return tree === undefined || p!.startsWith(`${tree}/`) ? p! : `${tree}/${p}`;
};

async function opsServer(t: Cleanup) {
  const { tree } = await openTestTree(tempHoard(t));
  const files = createServer(tree, { log: () => {}, signIn: 'open-for-tests' });
  let n = 0;
  const calls: string[] = [];
  const keys: string[] = [];
  const answered = new Map<string, [number, unknown]>();
  // `between`: answers from something in front of the server (a proxy's 429), the op never reaching it;
  // `down`: the server answers 503 rebase_in_progress; `answer`: it answers every op, or those of `refuses`, with this;
  // `merge`: what a page another device changed becomes, given the text sent; without it such a save is refused.
  // `credit`: runs as a git.credit arrives; `cut`: how many of those lose their connection before an answer
  const control: { cut: number; slow: number; between: number; down: boolean; answer: [number, unknown] | null; refuses?: string; credit: (() => Promise<void>) | null; merge: ((text: string) => string) | null } = { cut: 0, slow: 0, between: 0, down: false, answer: null, credit: null, merge: null };
  const body = (req: IncomingMessage) => new Promise<unknown>((resolve) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => resolve(s ? JSON.parse(s) : null)); });
  const reply = (res: import('node:http').ServerResponse, status: number, json: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(json)); };
  const read = async (p: string): Promise<{ notes: { id: string; text: string; replies: string[] }[] }> => {
    try { return JSON.parse((await tree.read(p)).bytes.toString('utf8')); } catch { return { notes: [] }; }
  };
  const write = async (p: string, data: unknown) => {
    const version = tree.changes(0, 100000).changes.find((c) => c.path === p)?.version ?? null;
    await tree.put(p, Buffer.from(JSON.stringify(data)), version === null ? { ifNoneMatch: '*' } : { ifMatch: version });
  };
  const put = tree.put.bind(tree) as (...args: Parameters<Tree['put']>) => ReturnType<Tree['put']>;
  tree.put = (async (p: string, bytes: Buffer, pre: Parameters<Tree['put']>[2]) => {
    try { return await put(p, bytes, pre); } catch (err) {
      if ((err as { code?: string }).code !== 'stale' || !control.merge) throw err;
      return { ...await put(p, Buffer.from(control.merge(bytes.toString('utf8'))), { ifMatch: (await tree.read(p)).version }), merged: true };
    }
  }) as Tree['put'];
  const server = createHttp(async (req, res) => {
    const m = /^\/v1\/ops\/(.+)$/.exec(req.url ?? '');
    if (!m) {
      // a stale save without an id is refused by every server, also by one that merges
      if (req.method === 'PUT' && /\.html$/.test(req.url ?? '')) delete req.headers['idempotency-key'];
      files.emit('request', req, res);
      return;
    }
    const channel = decodeURIComponent(m[1]);
    const payload = await body(req) as { page: string; text?: string; id?: string; withList?: boolean };
    calls.push(`${channel} ${JSON.stringify(payload)}`);
    const key = req.headers['idempotency-key'];
    if (typeof key === 'string') keys.push(key);
    if (channel === 'git.credit') await control.credit?.();
    if (channel === 'git.credit' && control.cut > 0) { control.cut -= 1; req.socket.destroy(); return; }
    if (control.between > 0) { control.between -= 1; res.writeHead(429, { 'Content-Type': 'text/plain' }); res.end('slow down'); return; }
    if (control.down) return reply(res, 503, { code: 'rebase_in_progress', message: 'a rebase is stuck' });
    if (control.answer && channel === (control.refuses ?? channel)) return reply(res, ...control.answer);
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
    if (channel === 'pages.edit') {
      const { page, before, after } = payload as unknown as PageEdit;
      const old = await tree.read(page).catch(() => null);
      const reason = !old ? 'missing' : old.bytes.toString('utf8') !== before ? 'stale' : null;
      if (!reason) await tree.put(page, Buffer.from(after), { ifMatch: old!.version });
      return [200, { result: reason ? { ok: false, reason } : { ok: true }, seq: tree.currentSeq() }];
    }
    if (channel === 'pages.create' || channel === 'pages.rename') {
      const { id, html } = payload as unknown as { id: string; html: string };
      const to = target(payload);
      const old = channel === 'pages.rename' ? await tree.read(id) : null;
      if (old && id !== to && id.toLowerCase() === to.toLowerCase()) {
        for (const [from, dest] of [[id, to], [marksOf(id), marksOf(to)]]) { const f = await tree.read(from).catch(() => null); if (f) await tree.move(from, dest, f.version); }
        return [200, { result: { id: to }, seq: tree.currentSeq() }];
      }
      await tree.put(to, old ? Buffer.from(old.bytes) : Buffer.from(html), { ifNoneMatch: '*' });
      if (old) await tree.remove(id, old.version);
      const marks = old && await tree.read(marksOf(id)).catch(() => null);
      if (marks) { await tree.put(marksOf(to), Buffer.from(marks.bytes), { ifNoneMatch: '*' }); await tree.remove(marksOf(id), marks.version); }
      for (const p of (payload as { links?: string[] }).links ?? []) {
        const page = await tree.read(p);
        await tree.put(p, Buffer.from(page.bytes.toString('utf8').replaceAll(id, to)), { ifMatch: page.version });
      }
      return [200, { result: { id: to }, seq: tree.currentSeq() }];
    }
    if (channel === 'marks.add') {
      const { page, text } = payload;
      if (!await tree.read(page).catch(() => null)) return [409, { code: 'refused', message: `${page} is not a page` }];
      const old = await tree.read(marksOf(page)).catch(() => null);
      await tree.put(marksOf(page), Buffer.from(marked(old?.bytes.toString('utf8') ?? null, text!)), old ? { ifMatch: old.version } : { ifNoneMatch: '*' });
      return [200, { result: null, seq: tree.currentSeq() }];
    }
    if (channel === 'git.credit') return [200, { result: null, seq: tree.currentSeq() }];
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

/** A page's comments with one more. */
const marked = (old: string | null, text: string): string => JSON.stringify([...(old ? JSON.parse(old) as string[] : []), text]);
const marksOf = (p: string) => `.neo/marks/${p}.json`;
interface PageEdit { page: string; before: string; after: string; as: 'librarian' | 'author' }
const CHANNELS = new Set(['notes.add', 'notes.reply', 'pages.append', 'pages.edit', 'pages.create', 'pages.rename', 'marks.add']);

/** A device with an ops queue whose local handlers do what the toy ops do, on the local copy, with local ids. */
function opsDevice(t: Cleanup, url: string, online: { on: boolean }, options: { timeoutMs?: number; root?: string; now?: () => number; duringOp?: () => void; answered?: () => Promise<void>; whileWriting?: () => void; get?: (p: string) => void; put?: (p: string) => void; ignoring?: boolean } = {}) {
  const plain = createRemote({ url, device: 'd', timeoutMs: options.timeoutMs ?? 5000 });
  // `duringOp` runs while an op is on its way to the server, `answered` once the server has answered it and before the window hears
  // `get` and `put` run before each fetch and each send of a file, and can refuse it
  const real: Remote = {
    ...plain,
    op: async (c, p, k) => { options.duringOp?.(); const out = await plain.op(c, p, k); await options.answered?.(); return out; },
    get: async (p) => { options.get?.(p); return plain.get(p); },
    put: async (p, ...rest) => { options.put?.(p); return plain.put(p, ...rest); },
  };
  const dead = createRemote({ url: 'http://127.0.0.1:1022', device: 'd', timeoutMs: 2000 });
  const remote = () => (online.on ? real : dead);
  const box: { d?: ReturnType<typeof device> } = {};
  const switching: Remote = new Proxy(real, { get: (_t, k) => (remote() as unknown as Record<string | symbol, unknown>)[k] });
  const d = device(t, null, { remote: switching, root: options.root });
  box.d = d;
  if (options.ignoring) foldCase(t, d.root);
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
  handlers['pages.edit'] = (raw) => {
    const { page, before, after } = raw as PageEdit;
    const now = d.read(page);
    if (now !== before) return { ok: false, reason: now === null ? 'missing' : 'stale' };
    fs.writeFileSync(path.join(d.root, ...page.split('/')), after);
    return { ok: true };
  };
  const put = (to: string, html: string) => { const at = path.join(d.root, ...to.split('/')); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, html); return { id: to }; };
  handlers['marks.add'] = (raw) => { const { page, text } = raw as { page: string; text: string }; put(marksOf(page), marked(d.read(marksOf(page)), text)); return null; };
  handlers['pages.create'] = (raw) => { return put(target(raw), (raw as { html: string }).html); };
  handlers['pages.rename'] = (raw) => {
    const { id, links = [] } = raw as { id: string; links?: string[] };
    const to = target(raw);
    for (const [from, dest] of [[id, to], [marksOf(id), marksOf(to)]]) {
      const text = d.read(from);
      if (text === null) continue;
      if (from.toLowerCase() === dest.toLowerCase()) { fs.renameSync(path.join(d.root, ...from.split('/')), path.join(d.root, ...dest.split('/'))); continue; }
      put(dest, text);
      fs.rmSync(path.join(d.root, ...from.split('/')));
    }
    for (const p of links) put(p, d.read(p)!.replaceAll(id, to));
    return { id: to };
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

// Rule: only the library server's own verdict on an op uses up its tries; a server that is down, a proxy that refuses or a server called by a name it does not answer to makes it wait, as long as that lasts, without stopping the pull.
for (const [name, set] of [
  ['a 503 rebase_in_progress', (c: { down: boolean; between: number }) => { c.down = true; }],
  ['a proxy\'s 429', (c: { down: boolean; between: number }) => { c.between = 1000; }],
  // the server's own answer, but about the name in its address: it holds until someone gives the server that name
  ['the server not answering to its name', (c: { answer: [number, unknown] | null }) => { const no = refusal('POST', { host: 'argos.tail1234.ts.net' }, {})!; c.answer = [no.status, { code: no.code, message: no.message }]; }],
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
    s.control.down = false; s.control.between = 0; s.control.answer = null;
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
  // the first answer is lost, and only once a pull has brought the page here: no time limit decides the order
  let lose = true;
  const { d, ops, call } = opsDevice(t, s.url, { on: true }, { answered: async () => {
    if (!lose) return;
    lose = false;
    while (!d.read('notes/p.json')) await d.sync.tick();
    throw new SyncOffline('the answer was lost');
  } });
  await call('notes.add', { page: 'p', text: 'once' });
  assert.equal(ops.pending(), 1);
  assert.equal(JSON.parse(d.read('notes/p.json')!).notes.length, 2, 'here twice until the op is answered');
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

// Rule: what the writer types in a note is a file like a chapter: offline, or behind queued librarian ops,
// it never waits for the queue, and it is on the server or on the page, never only in the hidden folder.
const NOTE = 'lore/Tide.html';
const p3 = (one: string, two: string, three: string) => `<p>${one}</p>\n<p>${two}</p>\n<p>${three}</p>\n`;
/** A device with the note both sides hold, and what the pane does to it. */
async function noteDevice(t: Cleanup, options: Parameters<typeof opsDevice>[3] = {}) {
  const s = await opsServer(t);
  await s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three')), { ifNoneMatch: '*' });
  const online = { on: true };
  const dev = opsDevice(t, s.url, online, options);
  await dev.d.sync.tick();
  assert.equal(dev.d.read(NOTE), p3('one', 'two', 'three'));
  const edit = (after: string, as: 'librarian' | 'author' = 'author', page = NOTE) => dev.call('pages.edit', { page, before: dev.d.read(page), after, as });
  const there = async (page = NOTE) => (await s.tree.read(page)).bytes.toString('utf8');
  const kept = () => dev.d.sync.clashes().map((c) => [c.path, c.kept ? fs.readFileSync(path.join(dev.d.root, ...c.kept.split('/')), 'utf8') : null]);
  return { s, online, ...dev, edit, there, kept };
}

test('a note edited offline goes up as a file, and is no op', async (t) => {
  const { s, online, d, ops, edit, there, kept } = await noteDevice(t);
  online.on = false;
  assert.deepEqual(await edit(p3('one A', 'two', 'three')), { ok: true });
  assert.deepEqual(await edit(p3('one A', 'two A', 'three')), { ok: true });
  assert.equal(ops.pending(), 0);
  online.on = true;
  await d.sync.tick();
  assert.deepEqual(s.calls, []);
  assert.equal(await there(), p3('one A', 'two A', 'three'));
  assert.deepEqual([d.sync.pending(), kept()], [[], []]);
});

test('a note made offline, then typed in, goes up as a file', async (t) => {
  const { s, online, d, ops, call, edit, there, kept } = await noteDevice(t);
  online.on = false;
  await call('pages.create', { tree: 'lore', path: 'lore/New.html', html: '<p></p>' });
  await edit('<p>words</p>', 'author', 'lore/New.html');
  assert.equal(ops.pending(), 0);
  online.on = true;
  await d.sync.tick();
  assert.deepEqual(s.calls, []);
  assert.equal(await there('lore/New.html'), '<p>words</p>');
  assert.deepEqual([d.sync.pending(), kept()], [[], []]);
});

test('a note edited behind a librarian op the server keeps putting off is on the server at the next tick', async (t) => {
  const { online, d, ops, call, edit, there } = await noteDevice(t);
  online.on = false;
  await call('notes.add', { page: 'p', text: 'server-busy' });
  online.on = true;
  await edit(p3('one', 'two A', 'three'));
  await d.sync.tick();
  assert.equal(ops.pending(), 1, 'the librarian op still waits');
  assert.equal(await there(), p3('one', 'two A', 'three'));
});

test('once the server is known to be away, a note edit does not ask it', async (t) => {
  let asked = 0;
  const { online, d, edit } = await noteDevice(t, { duringOp: () => { asked += 1; } });
  await edit(p3('one A', 'two', 'three'));
  assert.equal(asked, 1, 'online it is the server\'s to make');
  online.on = false;
  await d.sync.tick();
  assert.equal(d.sync.status().online, false);
  online.on = true; // back, and no tick has found out yet
  assert.deepEqual(await edit(p3('one A', 'two A', 'three')), { ok: true });
  assert.equal(asked, 1);
});

test('back online before the words typed offline have gone, the next edits of that page are not refused', async (t) => {
  const { online, d, ops, edit, there, kept } = await noteDevice(t);
  online.on = false;
  await edit(p3('one A', 'two', 'three'));
  online.on = true;
  assert.deepEqual(await edit(p3('one A', 'two A', 'three')), { ok: true });
  assert.deepEqual(await edit(p3('one A', 'two A', 'three L'), 'librarian'), { ok: true });
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.equal(await there(), p3('one A', 'two A', 'three L'));
  assert.deepEqual([d.sync.pending(), kept()], [[], []]);
});

test('a librarian op on a page whose words have not gone yet sends them first, then runs on the server', async (t) => {
  const { s, d, edit, there, kept } = await noteDevice(t);
  await d.write(NOTE, p3('one A', 'two', 'three'));
  assert.deepEqual(await edit(p3('one A', 'two', 'three L'), 'librarian'), { ok: true });
  assert.equal(s.calls.length, 1);
  assert.match(s.calls[0], /"as":"librarian"/);
  assert.equal(await there(), p3('one A', 'two', 'three L'));
  assert.deepEqual([d.sync.pending(), kept()], [[], []]);
});

test('the librarian\'s edit of a page is still an op, offline and on return', async (t) => {
  const { s, online, d, ops, edit, there } = await noteDevice(t);
  online.on = false;
  await edit(p3('one', 'two', 'three L'), 'librarian');
  assert.equal(ops.pending(), 1);
  online.on = true;
  await d.sync.tick();
  assert.equal(s.calls.length, 1);
  assert.equal(await there(), p3('one', 'two', 'three L'));
  assert.deepEqual(d.sync.pending(), []);
});

test('online, a note edit the server calls stale comes back to the pane, with the page as it is now', async (t) => {
  const { s, d, edit, there, kept } = await noteDevice(t);
  await s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three B')), { ifMatch: (await s.tree.read(NOTE)).version });
  assert.deepEqual(await edit(p3('one A', 'two', 'three')), { ok: false, reason: 'stale' });
  assert.equal(d.read(NOTE), p3('one', 'two', 'three B'));
  assert.deepEqual(await edit(p3('one A', 'two', 'three B')), { ok: true });
  assert.equal(await there(), p3('one A', 'two', 'three B'));
  assert.deepEqual([d.sync.pending(), kept()], [[], []]);
});

for (const first of ['the librarian\'s edit of the page', 'a rename'] as const) {
  for (const restart of [false, true]) {
    test(`words typed on a page after ${first} was queued go up on top of it${restart ? ', a restart between' : ''}`, async (t) => {
      const one = await noteDevice(t);
      one.online.on = false;
      const page = first === 'a rename' ? 'lore/Surf.html' : NOTE;
      if (first === 'a rename') await one.call('pages.rename', { id: NOTE, path: page });
      else await one.edit(p3('one', 'two', 'three L'), 'librarian');
      const was = one.d.read(page)!;
      await one.edit(was.replace('one', 'one A'), 'author', page);
      assert.equal(one.ops.pending(), 1, 'the first is an op, the words are not');
      if (restart) await one.d.sync.stop();
      const { d, ops } = restart ? opsDevice(t, one.s.url, one.online, { root: one.d.root }) : one;
      one.online.on = true;
      await d.sync.tick();
      assert.equal(ops.pending(), 0);
      assert.equal(one.s.calls.length, 1);
      assert.equal(await one.there(page), was.replace('one', 'one A'));
      assert.deepEqual([d.sync.pending(), d.sync.clashes()], [[], []]);
    });
  }
}

test('a note edit whose answer was lost, then typed on, ends as typed', async (t) => {
  const { s, d, ops, edit, there, kept } = await noteDevice(t, { timeoutMs: 300 });
  s.control.slow = 1000;
  assert.deepEqual(await edit(p3('one A', 'two', 'three')), { ok: true });
  assert.deepEqual(await edit(p3('one A and more', 'two', 'three')), { ok: true });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.equal(await there(), p3('one A and more', 'two', 'three'));
  assert.deepEqual([d.sync.pending(), kept()], [[], []]);
});

for (const as of ['author', 'librarian'] as const) {
  test(`the writer's words on a page never wait out ${as === 'author' ? 'an edit of theirs' : 'a librarian edit'} the server calls stale`, async (t) => {
    const { s, online, d, ops, edit, there, kept } = await noteDevice(t, { timeoutMs: 300 });
    if (as === 'librarian') online.on = false;
    else s.control.answer = [500, { code: 'internal', message: 'broke' }]; // it may have run, so it is queued under its key
    await edit(p3('one X', 'two', 'three'), as);
    assert.equal(ops.pending(), 1);
    await edit(p3('one X', 'two A', 'three'));
    s.control.answer = null;
    online.on = true;
    await s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three B')), { ifMatch: (await s.tree.read(NOTE)).version });
    await d.sync.tick();
    await d.sync.tick();
    assert.equal(ops.pending(), 0);
    assert.equal(d.read(NOTE), await there());
    // sent as a file, a server that merges notes (#38) has all of it; one that does not has the page kept aside whole
    assert.ok(d.sync.clashes().every((c) => c.kind === 'stale'), JSON.stringify(d.sync.clashes()));
    const all = [await there(), ...kept().map(([, text]) => text)].join('');
    for (const words of ['one X', 'two A', 'three B']) assert.ok(all.includes(words), `${words}: ${all}`);
  });
}

// Rule: a rename is the server's to run however the page's own words reach it. They go first, as a file;
// the rename follows as an op, so it takes along whatever other devices put on the page meanwhile.
const SURF = 'lore/Surf.html';
const comment = (words: string) => JSON.stringify({ marks: [{ id: words, thread: [{ body: `${words} said here` }] }] });
/** Every synced file on the server. */
async function onServer(tree: Awaited<ReturnType<typeof opsServer>>['tree']): Promise<Record<string, string>> {
  const live = tree.changes(0, 100000).changes.filter((c) => c.version !== null);
  return Object.fromEntries(await Promise.all(live.map(async (c) => [c.path, (await tree.read(c.path)).bytes.toString('utf8')] as const)));
}

for (const restart of [false, true]) {
  test(`a note typed in and then renamed offline takes the other device's comment along${restart ? ', a restart between' : ''}`, async (t) => {
    const one = await noteDevice(t);
    one.online.on = false;
    await one.edit(p3('one A', 'two', 'three'));
    await one.call('pages.rename', { id: NOTE, path: SURF });
    assert.equal(one.ops.pending(), 1, 'the rename is an op');
    assert.equal(one.d.read(NOTE), null);
    await one.s.tree.put(marksOf(NOTE), Buffer.from(comment('B')), { ifNoneMatch: '*' });
    if (restart) await one.d.sync.stop();
    const { d, ops } = restart ? opsDevice(t, one.s.url, one.online, { root: one.d.root }) : one;
    one.online.on = true;
    await d.sync.tick();
    const want = { [SURF]: p3('one A', 'two', 'three'), [marksOf(SURF)]: comment('B') };
    assert.deepEqual(await onServer(one.s.tree), want);
    assert.deepEqual(d.files(), want);
    assert.deepEqual([ops.pending(), d.sync.pending(), d.sync.clashes()], [0, [], []]);
    assert.deepEqual(fs.readdirSync(path.join(d.root, '.neo-sync', 'ahead')), [], 'the words kept for the rename are let go');
  });
}

test('words typed in a page that links to a renamed one go up before the rename too', async (t) => {
  const { s, online, d, ops, call, edit, kept } = await noteDevice(t);
  const linked = (href: string, two: string) => p3(`<a href="${href}">Tide</a>`, two, 'three');
  await s.tree.put('lore/Quay.html', Buffer.from(linked(NOTE, 'two')), { ifNoneMatch: '*' });
  await d.sync.tick();
  online.on = false;
  await edit(linked(NOTE, 'two A'), 'author', 'lore/Quay.html');
  await call('pages.rename', { id: NOTE, path: SURF, links: ['lore/Quay.html'] });
  await s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three B')), { ifMatch: (await s.tree.read(NOTE)).version });
  online.on = true;
  await d.sync.tick();
  const want = { [SURF]: p3('one', 'two', 'three B'), 'lore/Quay.html': linked(SURF, 'two A') };
  assert.deepEqual(await onServer(s.tree), want);
  assert.deepEqual(d.files(), want);
  assert.deepEqual([ops.pending(), d.sync.pending(), kept()], [0, [], []]);
});

test('typed, renamed, typed and renamed again offline: every word is on the last name', async (t) => {
  const { s, online, d, ops, call, edit, kept } = await noteDevice(t);
  online.on = false;
  await edit(p3('one A', 'two', 'three'));
  await call('pages.rename', { id: NOTE, path: SURF });
  await edit(p3('one A', 'two A', 'three'), 'author', SURF);
  await call('pages.rename', { id: SURF, path: 'lore/Foam.html' });
  await edit(p3('one A', 'two A', 'three A'), 'author', 'lore/Foam.html');
  assert.equal(ops.pending(), 2);
  online.on = true;
  await d.sync.tick();
  const want = { 'lore/Foam.html': p3('one A', 'two A', 'three A') };
  assert.deepEqual(await onServer(s.tree), want);
  assert.deepEqual(d.files(), want);
  assert.deepEqual([ops.pending(), d.sync.pending(), kept()], [0, [], []]);
});

test('a note the server never had is renamed offline as a file: its first name never leaves the device', async (t) => {
  const { s, online, d, ops, call, edit } = await noteDevice(t);
  online.on = false;
  await call('pages.create', { tree: 'lore', path: 'lore/Untitled.html', html: '<p></p>' });
  await edit('<p>words</p>', 'author', 'lore/Untitled.html');
  await call('pages.rename', { id: 'lore/Untitled.html', path: SURF });
  await s.tree.put('lore/Untitled.html', Buffer.from('<p>theirs</p>'), { ifNoneMatch: '*' });
  online.on = true;
  await d.sync.tick();
  await d.sync.tick();
  const want = { [NOTE]: p3('one', 'two', 'three'), 'lore/Untitled.html': '<p>theirs</p>', [SURF]: '<p>words</p>' };
  assert.deepEqual(await onServer(s.tree), want);
  assert.deepEqual(d.files(), want);
  assert.deepEqual([ops.pending(), d.sync.pending(), d.sync.clashes()], [0, [], []]);
});

// Rule: however the words that go before a rename fare, they are sent or kept aside once, and the rename follows.
for (const [what, meet] of [
  ['the other device wrote in the note', async (s: Awaited<ReturnType<typeof opsServer>>) => { await s.tree.put(NOTE, Buffer.from(p3('one B', 'two', 'three')), { ifMatch: (await s.tree.read(NOTE)).version }); }],
  ['the other device deleted the note', async (s: Awaited<ReturnType<typeof opsServer>>) => { await s.tree.remove(NOTE, (await s.tree.read(NOTE)).version); }],
] as const) {
  test(`a note typed in and renamed offline when ${what}: both sides' words are kept`, async (t) => {
    const { s, online, d, ops, call, edit, kept } = await noteDevice(t);
    online.on = false;
    await edit(p3('one A', 'two', 'three'));
    await call('pages.rename', { id: NOTE, path: SURF });
    await meet(s);
    online.on = true;
    for (let i = 0; i < 3; i += 1) await d.sync.tick();
    assert.equal(ops.pending(), 0);
    assert.deepEqual(d.sync.pending(), []);
    const there = await onServer(s.tree);
    assert.deepEqual(Object.keys(there).filter((p) => p.endsWith('.html')), [SURF], 'one note, under the new name');
    assert.deepEqual(d.files(), there);
    assert.ok(kept().length <= 1, JSON.stringify(kept()));
    const all = [...Object.values(there), ...kept().map(([, text]) => text)].join('');
    for (const words of what.includes('wrote') ? ['one A', 'one B'] : ['one A']) assert.ok(all.includes(words), `${words}: ${all}`);
  });
}

test('the answer to the words sent before a rename is lost, and the app restarts: they stand once', async (t) => {
  const one = await noteDevice(t, { timeoutMs: 300 });
  one.online.on = false;
  await one.edit(p3('one A', 'two', 'three'));
  await one.call('pages.rename', { id: NOTE, path: SURF });
  const put = one.s.tree.put.bind(one.s.tree);
  let lost = 0;
  one.s.tree.put = (async (...args: Parameters<Tree['put']>) => { const out = await put(...args); if (args[0] === NOTE && lost++ === 0) await new Promise((resolve) => setTimeout(resolve, 800)); return out; }) as typeof one.s.tree.put;
  one.online.on = true;
  await one.d.sync.tick();
  assert.equal(lost, 1);
  assert.equal(one.ops.pending(), 1, 'the rename waits for the words');
  await one.d.sync.stop();
  const { d, ops } = opsDevice(t, one.s.url, one.online, { root: one.d.root });
  await d.sync.tick();
  await d.sync.tick();
  const want = { [SURF]: p3('one A', 'two', 'three') };
  assert.deepEqual(await onServer(one.s.tree), want);
  assert.deepEqual(d.files(), want);
  assert.deepEqual([ops.pending(), d.sync.pending(), d.sync.clashes()], [0, [], []]);
});

test('a rename the server refuses leaves the words typed before it on the page, under its old name', async (t) => {
  const { s, online, d, ops, call, edit, there } = await noteDevice(t);
  online.on = false;
  await edit(p3('one A', 'two', 'three'));
  await call('pages.rename', { id: NOTE, path: SURF });
  s.control.answer = [409, { code: 'refused', message: 'taken' }];
  online.on = true;
  await d.sync.tick();
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.equal(await there(), p3('one A', 'two', 'three'));
  assert.deepEqual(d.files(), { [NOTE]: p3('one A', 'two', 'three') });
});

test('words that can never be sent do not hold the ops behind their rename for good', async (t) => {
  let clock = Date.now();
  const { s, online, d, ops, call, edit } = await noteDevice(t, { now: () => clock });
  online.on = false;
  await edit(p3('one A', 'two', 'three'));
  await call('pages.rename', { id: NOTE, path: SURF });
  await call('notes.add', { page: 'p', text: 'behind' });
  const put = s.tree.put.bind(s.tree);
  s.tree.put = (async (...args: Parameters<Tree['put']>) => { if (args[0] === NOTE) throw new Error('not this one'); return put(...args); }) as typeof s.tree.put;
  online.on = true;
  await d.sync.tick();
  assert.deepEqual([ops.pending(), s.calls], [2, []], 'the rename waits for the words');
  for (let i = 0; i < 25; i += 1) { clock += 5 * 60_000; await d.sync.tick(); }
  assert.equal(ops.pending(), 0);
  assert.deepEqual((await s.read('notes/p.json')).notes.map((x) => x.text), ['behind']);
  assert.equal((await onServer(s.tree))[SURF], p3('one A', 'two', 'three'));
});

// Rule: an op on a page never reaches the server ahead of the words typed there, whatever this device last heard of the server.
for (const heard of ['away', 'nothing yet'] as const) {
  for (const op of ['a rename', 'a librarian edit'] as const) {
    test(`words typed offline, the server back but last heard of as ${heard}: ${op} sends them first`, async (t) => {
      const one = await noteDevice(t);
      one.online.on = false;
      await one.edit(p3('one A', 'two', 'three'));
      if (heard === 'away') await one.d.sync.tick(); else await one.d.sync.stop();
      const { d, ops, call } = heard === 'away' ? one : opsDevice(t, one.s.url, one.online, { root: one.d.root });
      assert.equal(d.sync.status().online, heard === 'away' ? false : null);
      one.online.on = true;
      if (op === 'a rename') await call('pages.rename', { id: NOTE, path: SURF });
      else assert.deepEqual(await call('pages.edit', { page: NOTE, before: p3('one A', 'two', 'three'), after: p3('one A', 'two', 'three L'), as: 'librarian' }), { ok: true });
      assert.equal(one.s.calls.length, 1, 'the server ran it, once');
      await d.sync.tick();
      const want = op === 'a rename' ? { [SURF]: p3('one A', 'two', 'three') } : { [NOTE]: p3('one A', 'two', 'three L') };
      assert.deepEqual(await onServer(one.s.tree), want);
      assert.deepEqual(d.files(), want);
      assert.deepEqual([ops.pending(), d.sync.pending(), d.sync.clashes()], [0, [], []]);
    });
  }
}

// Rule: words typed on top of a queued op never replace what another device put on the page meanwhile.
for (const op of ['a rename', 'a librarian op'] as const) {
  test(`words typed after ${op} was queued do not take the other device's words out`, async (t) => {
    const { s, online, d, call, edit, there, kept } = await noteDevice(t);
    online.on = false;
    const page = op === 'a rename' ? SURF : NOTE;
    if (op === 'a rename') await call('pages.rename', { id: NOTE, path: SURF });
    else await call('pages.append', { page: 'w', text: 'L' });
    const at = op === 'a rename' ? page : 'pages/w.html';
    const mine = op === 'a rename' ? p3('one A', 'two', 'three') : `${d.read(at)}<p>typed A</p>\n`;
    await edit(mine, 'author', at);
    if (op === 'a rename') await s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three B')), { ifMatch: (await s.tree.read(NOTE)).version });
    else await s.tree.put(at, Buffer.from('<p>three B</p>\n'), { ifNoneMatch: '*' });
    online.on = true;
    for (let i = 0; i < 3; i += 1) await d.sync.tick();
    assert.ok((await there(at)).includes('three B'), await there(at));
    assert.equal(d.read(at), await there(at));
    assert.ok([await there(at), ...kept().map(([, text]) => text)].join('').includes(op === 'a rename' ? 'one A' : 'typed A'));
  });
}

/**
 * Makes the toy server merge a page saved on an older copy, paragraph by paragraph, as #38 does: it needs the
 * bytes of that copy, which it has only if a device sent or wrote them there once.
 */
function merges(s: Awaited<ReturnType<typeof opsServer>>): void {
  const put = s.tree.put.bind(s.tree);
  const had = new Map<string, string>();
  const keep = (bytes: Uint8Array) => had.set(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), Buffer.from(bytes).toString('utf8'));
  s.tree.put = (async (...[p, bytes, pre]: Parameters<Tree['put']>) => {
    keep(bytes);
    const now = await s.tree.read(p).catch(() => null);
    if (now) keep(now.bytes);
    const base = had.get(pre.ifMatch ?? '');
    if (!p.endsWith('.html') || !now || base === undefined || pre.ifMatch === now.version) return put(p, bytes, pre);
    const [b, theirs, ours] = [base, now.bytes.toString('utf8'), Buffer.from(bytes).toString('utf8')].map((t) => t.split('\n'));
    assert.ok(b.length === theirs.length && b.length === ours.length, 'the toy merge takes changed paragraphs only');
    const out = await put(p, Buffer.from(b.map((line, i) => (ours[i] === line ? theirs[i] : ours[i])).join('\n')), { ifMatch: now.version });
    return { ...out, merged: true };
  }) as typeof s.tree.put;
}

// Rule: words typed on top of a queued op meet what other devices put on the page as any two edits do: they are merged with it.
for (const restart of [false, true]) {
  test(`words typed after an offline rename and the other device's words are both on the page${restart ? ', a restart between' : ''}`, async (t) => {
    const one = await noteDevice(t);
    merges(one.s);
    one.online.on = false;
    await one.call('pages.rename', { id: NOTE, path: SURF });
    await one.edit(p3('one A', 'two', 'three'), 'author', SURF);
    await one.s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three B')), { ifMatch: (await one.s.tree.read(NOTE)).version });
    if (restart) await one.d.sync.stop();
    const { d, ops } = restart ? opsDevice(t, one.s.url, one.online, { root: one.d.root }) : one;
    one.online.on = true;
    for (let i = 0; i < 2; i += 1) await d.sync.tick();
    const want = { [SURF]: p3('one A', 'two', 'three B') };
    assert.deepEqual(await onServer(one.s.tree), want);
    assert.deepEqual(d.files(), want);
    assert.deepEqual([ops.pending(), d.sync.pending(), d.sync.clashes()], [0, [], []]);
    assert.deepEqual(fs.readdirSync(path.join(d.root, '.neo-sync', 'ahead')), []);
  });
}

test('typed, renamed, typed, renamed and typed offline: every word is on the page beside the other device\'s', async (t) => {
  const { s, online, d, ops, call, edit, kept } = await noteDevice(t);
  merges(s);
  online.on = false;
  await edit(p3('one A', 'two', 'three'));
  await call('pages.rename', { id: NOTE, path: SURF });
  await edit(p3('one A', 'two A', 'three'), 'author', SURF);
  await call('pages.rename', { id: SURF, path: 'lore/Foam.html' });
  await edit(p3('one A and more', 'two A', 'three'), 'author', 'lore/Foam.html');
  await s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three B')), { ifMatch: (await s.tree.read(NOTE)).version });
  online.on = true;
  for (let i = 0; i < 2; i += 1) await d.sync.tick();
  const want = { 'lore/Foam.html': p3('one A and more', 'two A', 'three B') };
  assert.deepEqual(await onServer(s.tree), want);
  assert.deepEqual(d.files(), want);
  assert.deepEqual([ops.pending(), d.sync.pending(), kept()], [0, [], []]);
});

// Rule: words the server did not take from an op are in no copy it is given as one both sides started from, or its merge would take them out as the other device's doing.
for (const as of ['author', 'librarian'] as const) {
  for (const restart of [false, true]) {
    test(`${as === 'author' ? 'a save that dropped' : 'a librarian edit made offline'}, then a rename and more words, with the note changed elsewhere: every word is kept${restart ? ', a restart between' : ''}`, async (t) => {
      let clock = Date.now();
      const now = () => clock;
      const one = await noteDevice(t, { now });
      merges(one.s);
      if (as === 'author') one.s.control.answer = [500, { code: 'internal', message: 'broke' }]; // it may have run, so it is queued under its key
      else one.online.on = false;
      await one.edit(p3('one A', 'two', 'three'), as);
      one.online.on = false;
      one.s.control.answer = null;
      await one.call('pages.rename', { id: NOTE, path: SURF });
      await one.edit(p3('one A', 'two A', 'three'), 'author', SURF);
      assert.equal(one.ops.pending(), 2, 'the edit and the rename wait');
      await one.s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three B')), { ifMatch: (await one.s.tree.read(NOTE)).version });
      if (restart) await one.d.sync.stop();
      const { d, ops } = restart ? opsDevice(t, one.s.url, one.online, { root: one.d.root, now }) : one;
      one.online.on = true;
      for (let i = 0; i < 30; i += 1) { clock += 5 * 60_000; await d.sync.tick(); }
      // the two cannot be merged without the words, so the note as typed here is kept beside the other device's
      const want = { [SURF]: p3('one', 'two', 'three B'), 'lore/Surf (2).html': p3('one A', 'two A', 'three') };
      assert.deepEqual(await onServer(one.s.tree), want);
      assert.deepEqual(d.files(), want);
      assert.deepEqual([ops.pending(), d.sync.pending()], [0, []]);
    });
  }
}

for (const what of ['a librarian edit of another note', 'a comment on the note'] as const) {
  test(`${what} the server refuses does not keep words typed after a rename from being merged`, async (t) => {
    let sent = 0;
    const one = await noteDevice(t, { duringOp: () => { one.s.control.answer = sent++ ? null : [409, { code: 'refused', message: 'not this one' }]; } });
    const { s, online, d, ops, call, edit } = one;
    merges(s);
    await s.tree.put('lore/Other.html', Buffer.from('<p>other</p>\n'), { ifNoneMatch: '*' });
    await d.sync.tick();
    online.on = false;
    if (what === 'a comment on the note') await call('marks.add', { page: NOTE, text: 'why' });
    else await edit('<p>other L</p>\n', 'librarian', 'lore/Other.html');
    await call('pages.rename', { id: NOTE, path: SURF });
    await edit(p3('one A', 'two', 'three'), 'author', SURF);
    await s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three B')), { ifMatch: (await s.tree.read(NOTE)).version });
    online.on = true;
    for (let i = 0; i < 2; i += 1) await d.sync.tick();
    assert.equal(d.sync.clashes()[0]?.kind, 'refused');
    assert.equal(ops.pending(), 0);
    const files = await onServer(s.tree);
    assert.deepEqual([files[SURF], files['lore/Surf (2).html']], [p3('one A', 'two', 'three B'), undefined]);
  });
}

test('the server is lost between an op and the words typed on top of it: they still meet the other device\'s', async (t) => {
  // every request the first tick back makes is the last one, in turn
  for (let cut = 1; cut < 30; cut += 1) {
    const one = await noteDevice(t);
    merges(one.s);
    one.online.on = false;
    await one.call('pages.rename', { id: NOTE, path: SURF });
    await one.edit(p3('one A', 'two', 'three'), 'author', SURF);
    await one.s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three B')), { ifMatch: (await one.s.tree.read(NOTE)).version });
    const real = createRemote({ url: one.s.url, device: 'd', timeoutMs: 5000 });
    let left = cut;
    const cutting = Object.fromEntries(Object.entries(real).map(([k, v]) => [k, typeof v !== 'function' ? v : async (...args: unknown[]) => {
      if (left <= 0) throw new SyncOffline('cut');
      left -= 1;
      const out = await (v as (...a: unknown[]) => Promise<unknown>)(...args);
      if (left === 0) throw new SyncOffline('cut, the answer lost');
      return out;
    }])) as unknown as Remote;
    one.d.sync.setRemote(cutting);
    await one.d.sync.tick();
    const done = left > 0;
    await one.d.sync.stop();
    one.online.on = true;
    const { d, ops } = opsDevice(t, one.s.url, one.online, { root: one.d.root });
    for (let i = 0; i < 2; i += 1) await d.sync.tick();
    const want = { [SURF]: p3('one A', 'two', 'three B') };
    assert.deepEqual(await onServer(one.s.tree), want, `cut at ${cut}`);
    assert.deepEqual(d.files(), want, `cut at ${cut}`);
    assert.deepEqual([ops.pending(), d.sync.pending(), d.sync.clashes()], [0, [], []], `cut at ${cut}`);
    if (done) return;
  }
  assert.fail('the tick never ended');
});

// Rule: two devices that each make a note of one name while apart end with two notes, whole, each with its own comments.
const NEW = 'lore/New.html';
const SECOND = 'lore/New (2).html';
for (const restart of [false, true]) {
  test(`a note made offline under a name another device took meanwhile is kept beside it, comments and all${restart ? ', a restart between' : ''}`, async (t) => {
    const one = await noteDevice(t);
    one.online.on = false;
    await one.call('pages.create', { tree: 'lore', path: NEW, html: '<p>mine</p>' });
    await one.call('marks.add', { page: NEW, text: 'on mine' });
    await one.edit('<p>mine and more</p>', 'author', NEW);
    await one.call('marks.add', { page: NEW, text: 'more on mine' });
    await one.s.tree.put(NEW, Buffer.from('<p>theirs</p>'), { ifNoneMatch: '*' });
    await one.s.tree.put(marksOf(NEW), Buffer.from(marked(null, 'on theirs')), { ifNoneMatch: '*' });
    if (restart) await one.d.sync.stop();
    const { d, ops } = restart ? opsDevice(t, one.s.url, one.online, { root: one.d.root }) : one;
    one.online.on = true;
    for (let i = 0; i < 2; i += 1) await d.sync.tick();
    const want = {
      [NOTE]: p3('one', 'two', 'three'),
      [NEW]: '<p>theirs</p>', [marksOf(NEW)]: marked(null, 'on theirs'),
      [SECOND]: '<p>mine and more</p>', [marksOf(SECOND)]: marked(marked(null, 'on mine'), 'more on mine'),
    };
    assert.deepEqual(await onServer(one.s.tree), want);
    assert.deepEqual(d.files(), want);
    assert.deepEqual([ops.pending(), d.sync.pending()], [0, []]);
    assert.deepEqual(d.sync.clashes().map((c) => [c.path, c.kept]), [[NEW, SECOND]], 'the record says where it is');
  });
}

test('the second note takes the first number no note has, here or on the server', async (t) => {
  const { s, online, d, call, there } = await noteDevice(t);
  await d.write('projects/new (2).html', '<p>another tree</p>');
  await d.sync.tick();
  online.on = false;
  await call('pages.create', { tree: 'lore', path: NEW, html: '<p>mine</p>' });
  await s.tree.put(NEW, Buffer.from('<p>theirs</p>'), { ifNoneMatch: '*' });
  await s.tree.put('lore/New (3).html', Buffer.from('<p>a third</p>'), { ifNoneMatch: '*' });
  online.on = true;
  for (let i = 0; i < 3; i += 1) await d.sync.tick();
  const words = Object.fromEntries(Object.entries(await onServer(s.tree)).filter(([p]) => /new/i.test(p)));
  assert.equal(Object.values(words).filter((w) => w === '<p>mine</p>').length, 1, JSON.stringify(words));
  assert.equal(words['lore/New (2).html'], undefined, 'the title is taken in another tree');
  assert.deepEqual([await there(NEW), await there('lore/New (3).html')], ['<p>theirs</p>', '<p>a third</p>']);
  assert.deepEqual([d.files(), d.sync.pending()], [await onServer(s.tree), []]);
});

test('a new note whose every word is in the other device\'s note of that name makes no second one', async (t) => {
  const { s, online, d, call } = await noteDevice(t);
  online.on = false;
  await call('pages.create', { tree: 'lore', path: NEW, html: '<h1>New</h1><p></p>' });
  await s.tree.put(NEW, Buffer.from('<h1>New</h1><p>theirs</p>'), { ifNoneMatch: '*' });
  online.on = true;
  for (let i = 0; i < 2; i += 1) await d.sync.tick();
  assert.deepEqual(await onServer(s.tree), { [NOTE]: p3('one', 'two', 'three'), [NEW]: '<h1>New</h1><p>theirs</p>' });
  assert.deepEqual([d.files(), d.sync.pending()], [await onServer(s.tree), []]);
});

test('a folder that meets the server for the first time does not double its notes', async (t) => {
  const s = await opsServer(t);
  await s.tree.put(NOTE, Buffer.from('<p>theirs</p>'), { ifNoneMatch: '*' });
  const { d } = opsDevice(t, s.url, { on: true });
  outside(d.root, NOTE, '<p>an older copy</p>');
  for (let i = 0; i < 2; i += 1) await d.sync.tick();
  assert.deepEqual(await onServer(s.tree), { [NOTE]: '<p>theirs</p>' });
  assert.equal(d.sync.clashes().length, 1);
});

test('a new note that links to one renamed offline, its own name taken meanwhile, is kept beside the other', async (t) => {
  const { s, online, d, ops, call } = await noteDevice(t);
  online.on = false;
  await call('pages.create', { tree: 'lore', path: NEW, html: `<p>mine, see ${NOTE}</p>` });
  await call('pages.rename', { id: NOTE, path: SURF, links: [NEW] });
  await s.tree.put(NEW, Buffer.from('<p>theirs</p>'), { ifNoneMatch: '*' });
  online.on = true;
  for (let i = 0; i < 3; i += 1) await d.sync.tick();
  const there = await onServer(s.tree);
  assert.deepEqual(Object.keys(there).sort(), [SECOND, NEW, SURF].sort());
  assert.equal(there[NEW], '<p>theirs</p>');
  assert.match(there[SECOND], /^<p>mine, see /);
  assert.deepEqual([d.files(), ops.pending(), d.sync.pending()], [there, 0, []]);
});

test('a new note whose name another device took in other capitals is kept beside it', async (t) => {
  const { s, online, d, ops, call } = await noteDevice(t);
  online.on = false;
  await call('pages.create', { tree: 'lore', path: NEW, html: '<p>mine</p>' });
  await call('marks.add', { page: NEW, text: 'on mine' });
  await s.tree.put('lore/new.html', Buffer.from('<p>theirs</p>'), { ifNoneMatch: '*' });
  online.on = true;
  for (let i = 0; i < 2; i += 1) await d.sync.tick();
  const want = { [NOTE]: p3('one', 'two', 'three'), 'lore/new.html': '<p>theirs</p>', [SECOND]: '<p>mine</p>', [marksOf(SECOND)]: marked(null, 'on mine') };
  assert.deepEqual(await onServer(s.tree), want);
  assert.deepEqual([d.files(), ops.pending(), d.sync.pending()], [want, 0, []]);
});

// Rule: a rename that changes only the capitals keeps one note, its words and its comments, on every kind of disk.
for (const ignoring of [true, false]) {
  for (const typed of ['nowhere', 'before', 'after', 'both'] as const) {
    test(`a note renamed offline to other capitals, typed on ${typed}, on a disk that ${ignoring ? 'ignores case' : 'tells case apart'}`, async (t) => {
      const { s, online, d, ops, call, edit } = await noteDevice(t, { ignoring });
      const upper = NOTE.replace(/[^/]+$/, (n) => n.toUpperCase().replace('.HTML', '.html'));
      assert.notEqual(upper, NOTE);
      await call('marks.add', { page: NOTE, text: 'a comment' });
      online.on = false;
      const words = { nowhere: ['one', 'three'], before: ['one A', 'three'], after: ['one', 'three B'], both: ['one A', 'three B'] }[typed];
      if (typed === 'before' || typed === 'both') await edit(p3('one A', 'two', 'three'));
      await call('pages.rename', { id: NOTE, path: upper });
      if (typed === 'after' || typed === 'both') await edit(p3(words[0], 'two', words[1]), 'author', upper);
      online.on = true;
      for (let i = 0; i < 4; i += 1) await d.sync.tick();
      const want = { [upper]: p3(words[0], 'two', words[1]), [marksOf(upper)]: marked(null, 'a comment') };
      assert.deepEqual(await onServer(s.tree), want);
      assert.deepEqual(d.files(), want);
      assert.deepEqual([ops.pending(), d.sync.pending(), d.sync.clashes()], [0, [], []]);
    });
  }
}

// Rule: what the window asks of a page in a folder renamed by case here reaches the server's page, whether the server answers or not.
for (const connected of [true, false]) {
  test(`a page in a folder this disk spells in another case is edited, commented on, joined and renamed from the window, ${connected ? 'connected' : 'offline'}`, async (t) => {
    const { s, online, d, ops, call, edit } = await noteDevice(t, { ignoring: true });
    await s.tree.put('lore/places/Quay.html', Buffer.from('<p>quay</p>'), { ifNoneMatch: '*' });
    await d.sync.tick();
    await d.sync.write([''], () => fs.renameSync(path.join(d.root, 'lore/places'), path.join(d.root, 'lore/Places')));
    await d.sync.tick();
    online.on = connected;
    const page = 'lore/Places/Quay.html';
    await edit('<p>quay L</p>', 'librarian', page);
    await call('marks.add', { page, text: 'a comment' });
    await edit('<p>quay L</p><p>typed</p>', 'author', page);
    await call('pages.create', { tree: 'lore', path: 'Places/Pier.html', html: '<p>pier</p>' });
    await call('pages.rename', { id: page, newPath: 'Places/Dock.html', openBookId: null });
    online.on = true;
    for (let i = 0; i < 4; i += 1) await d.sync.tick();
    const want = { [NOTE]: p3('one', 'two', 'three'), 'lore/places/Dock.html': '<p>quay L</p><p>typed</p>', [marksOf('lore/places/Dock.html')]: marked(null, 'a comment'), 'lore/places/Pier.html': '<p>pier</p>' };
    assert.deepEqual(await onServer(s.tree), want);
    const lower = (f: Record<string, string>) => Object.fromEntries(Object.entries(f).map(([p, w]) => [p.toLowerCase(), w]));
    assert.deepEqual(lower(d.files()), lower(want));
    assert.deepEqual([ops.pending(), d.sync.pending(), d.sync.clashes()], [0, [], []]);
  });
}

test('a librarian edit refused before the rename queued behind it makes no second note', async (t) => {
  let clock = Date.now();
  const { s, online, d, ops, call, edit, kept } = await noteDevice(t, { now: () => clock });
  online.on = false;
  await edit(p3('one', 'two', 'three L'), 'librarian');
  await call('pages.rename', { id: NOTE, path: SURF });
  await s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three B')), { ifMatch: (await s.tree.read(NOTE)).version });
  online.on = true;
  for (let i = 0; i < 25; i += 1) { clock += 5 * 60_000; await d.sync.tick(); }
  assert.equal(ops.pending(), 0);
  assert.deepEqual(await onServer(s.tree), { [SURF]: p3('one', 'two', 'three B') });
  assert.deepEqual(d.files(), await onServer(s.tree));
  assert.ok(kept().some(([, text]) => text?.includes('three L')), 'the refused edit is kept aside');
});

test('a page still open on the first name goes on with its own words: they are the second note\'s', async (t) => {
  for (const back of [true, false]) {
    const { s, online, d, call } = await noteDevice(t);
    online.on = false;
    await call('pages.create', { tree: 'lore', path: NEW, html: '<p>mine</p>' });
    await s.tree.put(NEW, Buffer.from('<p>theirs</p>'), { ifNoneMatch: '*' });
    online.on = true;
    for (let i = 0; i < 2; i += 1) await d.sync.tick();
    assert.equal(d.read(SECOND), '<p>mine</p>');
    online.on = back;
    const typed = (before: string, after: string, as = 'author') => call('pages.edit', { page: NEW, before, after, as });
    assert.deepEqual(await typed('<p>mine</p>', '<p>mine and more</p>'), { ok: true });
    assert.deepEqual(await typed('<p>mine and more</p>', '<p>mine and more yet</p>'), { ok: true });
    assert.deepEqual(await typed('<p>theirs</p>', '<p>theirs, too</p>'), { ok: true }, 'the note that has the name is written as ever');
    online.on = true;
    for (let i = 0; i < 2; i += 1) await d.sync.tick();
    const { [NEW]: first, [SECOND]: second } = await onServer(s.tree);
    assert.deepEqual([first, second], ['<p>theirs, too</p>', '<p>mine and more yet</p>']);
    assert.deepEqual([d.files(), d.sync.pending()], [await onServer(s.tree), []]);
  }
});

// Rule: a librarian edit whose words go up inside a file is told to the server (git.credit) before that file is, whatever
// sends the file and however long the queue waits. The words themselves never wait for that to work.
const told = (s: Awaited<ReturnType<typeof opsServer>>): (PageEdit & { withdrawn?: true })[] => s.calls.filter((c) => c.startsWith('git.credit ')).map((c) => JSON.parse(c.slice('git.credit '.length)));
const credits = (s: Awaited<ReturnType<typeof opsServer>>) => told(s).filter((c) => !c.withdrawn);
const withdrawn = (s: Awaited<ReturnType<typeof opsServer>>) => told(s).filter((c) => c.withdrawn).map(({ withdrawn: _, ...c }) => c);

for (const how of ['a tick', 'the push after a save', 'a tick after a restart'] as const) {
  test(`a librarian edit accepted on words typed offline is credited before the page goes up: ${how}`, async (t) => {
    const one = await noteDevice(t);
    const { s, online, edit, there } = one;
    online.on = false;
    await edit(p3('one A', 'two', 'three'));
    const typed = one.d.read(NOTE)!;
    await edit(p3('one A', 'two', 'three L'), 'librarian');
    await edit(p3('one A', 'two A', 'three L'));
    assert.equal(one.ops.pending(), 0, 'it goes up inside the file');
    if (how === 'a tick after a restart') await one.d.sync.stop();
    const { d } = how === 'a tick after a restart' ? opsDevice(t, s.url, online, { root: one.d.root }) : one;
    let atCredit = '';
    s.control.credit = async () => { atCredit = await there(); };
    online.on = true;
    await (how === 'the push after a save' ? d.sync.push() : d.sync.tick());
    assert.deepEqual(credits(s), [{ page: NOTE, before: typed, after: p3('one A', 'two', 'three L') }]);
    assert.equal(atCredit, p3('one', 'two', 'three'), 'the file had not gone yet');
    assert.equal(await there(), p3('one A', 'two A', 'three L'));
    await edit(p3('one A', 'two A', 'three M'));
    await d.sync.tick();
    assert.equal(credits(s).length, 1, 'told once');
    assert.deepEqual([d.sync.pending(), d.sync.clashes()], [[], []]);
  });
}

// Rule: a librarian edit in a new note is credited to the librarian under the name the server takes the note by.
for (const [why, page, theirs, to, ignoring] of [
  ['its folder is spelt otherwise on the server', 'lore/Places/Pier.html', 'lore/places/Quay.html', 'lore/places/Pier.html', true],
  ['another device took its name', 'lore/New.html', 'lore/New.html', 'lore/New (2).html', false],
  ['another device took its name in other capitals', 'lore/New.html', 'lore/new.html', 'lore/New (2).html', false],
] as const) {
  for (const stop of ['none', 'before it is sent', 'once the server was told'] as const) {
    test(`a librarian edit in a new note is credited under the name it ends with, as ${why}, stop: ${stop}`, async (t) => {
      const one = await noteDevice(t, { ignoring });
      const { s, online } = one;
      online.on = false;
      await one.call('pages.create', { tree: 'lore', path: page.slice('lore/'.length), html: '<p>mine</p>' });
      await one.edit('<p>mine</p><p>L</p>', 'librarian', page);
      await one.edit('<p>mine</p><p>L</p><p>typed</p>', 'author', page);
      await s.tree.put(theirs, Buffer.from('<p>theirs</p>'), { ifNoneMatch: '*' });
      online.on = true;
      if (stop === 'once the server was told') {
        s.control.credit = async () => { online.on = false; };
        await one.d.sync.tick();
        s.control.credit = null;
        online.on = true;
        assert.deepEqual(credits(s).map((c) => c.page), [page], 'told of it under the first name');
      }
      if (stop !== 'none') await one.d.sync.stop();
      const { d, ops } = stop === 'none' ? one : opsDevice(t, s.url, online, { root: one.d.root, ignoring });
      const seen: [string, boolean][] = [];
      s.control.credit = async () => { seen.push([told(s).at(-1)!.page, to in await onServer(s.tree)]); };
      for (let i = 0; i < 4; i += 1) await d.sync.tick();
      const files = await onServer(s.tree);
      assert.deepEqual([files[theirs], files[to]], ['<p>theirs</p>', '<p>mine</p><p>L</p><p>typed</p>']);
      const last = credits(s).at(-1)!;
      assert.deepEqual(last, { page: to, before: '<p>mine</p>', after: '<p>mine</p><p>L</p>' });
      assert.equal(credits(s).filter((c) => c.page === to).length, 1, 'told once');
      assert.equal(seen.find(([p]) => p === to)![1], false, 'told before the note goes up');
      assert.deepEqual(withdrawn(s).map((c) => c.page), [...new Set(credits(s).map((c) => c.page))].filter((p) => p !== to), 'what the server was told under the first name is taken back');
      assert.deepEqual([ops.pending(), d.sync.pending()], [0, []]);
    });
  }
}

test('a librarian edit made under a name another program changed the capitals of is told to the server in its spelling', async (t) => {
  const { s, online, d, edit } = await noteDevice(t, { ignoring: true });
  const upper = NOTE.replace(/[^/]+$/, (n) => n.toUpperCase().replace('.HTML', '.html'));
  online.on = false;
  await d.sync.write([''], () => fs.renameSync(path.join(d.root, NOTE), path.join(d.root, upper)));
  await edit(p3('one A', 'two', 'three'), 'author', upper);
  await edit(p3('one A', 'two', 'three L'), 'librarian', upper);
  online.on = true;
  for (let i = 0; i < 3; i += 1) await d.sync.tick();
  assert.deepEqual(credits(s), [{ page: NOTE, before: p3('one A', 'two', 'three'), after: p3('one A', 'two', 'three L') }]);
  assert.deepEqual(await onServer(s.tree), { [NOTE]: p3('one A', 'two', 'three L') });
});

test('a librarian op given up for the writer\'s words is credited before they go up', async (t) => {
  const { s, online, d, ops, edit, there } = await noteDevice(t);
  online.on = false;
  await edit(p3('one', 'two', 'three L'), 'librarian');
  await edit(p3('one', 'two A', 'three L'));
  assert.equal(ops.pending(), 1);
  s.control.answer = [404, { code: 'unknown_op', message: 'no such op' }];
  s.control.credit = async () => { s.control.answer = null; };
  online.on = true;
  await d.sync.tick();
  assert.deepEqual(credits(s), [{ page: NOTE, before: p3('one', 'two', 'three'), after: p3('one', 'two', 'three L') }]);
  assert.equal(await there(), p3('one', 'two A', 'three L'));
});

for (const [name, answer, goes] of [
  ['does not know git.credit', [404, { code: 'unknown_op', message: 'no such op' }], true],
  ['refuses it', [400, { code: 'bad_payload', message: 'no' }], true],
  ['breaks on it for now', [500, { code: 'internal', message: 'broke' }], false],
  ['has something in front of it that is down for now', [502, { error: 'bad gateway' }], false],
  ['has something in front of it that turns it away', [413, { error: 'too large' }], true],
  ['is stuck', [503, { code: 'rebase_in_progress', message: 'a rebase is stuck' }], false],
] as const) {
  test(`a server that ${name}: the page ${goes ? 'goes up all the same' : 'waits, and is credited afterwards'}`, async (t) => {
    const { s, online, d, edit, there } = await noteDevice(t);
    online.on = false;
    await edit(p3('one A', 'two', 'three'));
    await edit(p3('one A', 'two', 'three L'), 'librarian');
    s.control.answer = [...answer];
    online.on = true;
    await d.sync.tick();
    assert.ok(credits(s).length > 0, 'it was asked');
    assert.equal(await there(), goes ? p3('one A', 'two', 'three L') : p3('one', 'two', 'three'));
    s.control.answer = null;
    const asked = credits(s).length;
    await d.sync.tick();
    assert.equal(await there(), p3('one A', 'two', 'three L'));
    assert.equal(credits(s).length, goes ? asked : asked + 1);
  });
}

test('a connection cut while the server is told of an edit costs the edit no credit, and the page waits for it', async (t) => {
  const { s, online, d, edit, there } = await noteDevice(t);
  online.on = false;
  await edit(p3('one A', 'two', 'three'));
  await edit(p3('one A', 'two', 'three L'), 'librarian');
  const at: string[] = [];
  s.control.credit = async () => { at.push(await there()); };
  s.control.cut = 1;
  online.on = true;
  await d.sync.tick();
  await d.sync.tick();
  assert.deepEqual(at, [p3('one', 'two', 'three'), p3('one', 'two', 'three')], 'told again before the page goes');
  assert.equal(new Set(s.keys.slice(-2)).size, 1, 'under one key, so an answer that was lost is not done twice');
  assert.equal(await there(), p3('one A', 'two', 'three L'));
  assert.deepEqual(d.sync.pending(), []);
});

for (const [how, fail] of [['cut every time', { cut: Infinity }], ['answered 500 every time', { answer: [500, { code: 'internal', message: 'broke' }] }]] as const) {
  test(`the page goes up without the credit where the telling is ${how}`, async (t) => {
    const { s, online, d, edit, there } = await noteDevice(t);
    online.on = false;
    await edit(p3('one A', 'two', 'three'));
    await edit(p3('one A', 'two', 'three L'), 'librarian');
    Object.assign(s.control, fail);
    online.on = true;
    let ticks = 0;
    while (d.sync.pending().length && ticks < 20) { await d.sync.tick(); ticks += 1; }
    assert.equal(await there(), p3('one A', 'two', 'three L'));
    assert.ok(ticks > 1 && ticks <= 5, `${ticks} ticks`);
  });
}

test('a page of the librarian\'s words renamed before it ever went up is credited under its new name', async (t) => {
  const { s, online, d, call, edit, there } = await noteDevice(t);
  online.on = false;
  await call('pages.create', { tree: 'lore', path: 'lore/New.html', html: '<p>words</p>' });
  await edit('<p>words</p>\n<p>words L</p>', 'librarian', 'lore/New.html');
  await call('pages.rename', { id: 'lore/New.html', path: 'lore/Newer.html' });
  online.on = true;
  await d.sync.tick();
  assert.deepEqual(credits(s).map((c) => c.page), ['lore/Newer.html']);
  assert.equal(await there('lore/Newer.html'), '<p>words</p>\n<p>words L</p>');
});

test('the writer\'s own edits, and a librarian edit that did not take, are credited to nobody', async (t) => {
  const { s, online, d, call, edit } = await noteDevice(t);
  online.on = false;
  await edit(p3('one A', 'two', 'three'));
  assert.deepEqual(await call('pages.edit', { page: NOTE, before: 'something else', after: 'x', as: 'librarian' }), { ok: false, reason: 'stale' });
  online.on = true;
  await d.sync.tick();
  assert.deepEqual(credits(s), []);
});

test('a device away for longer than the week still has the librarian\'s edit credited', async (t) => {
  let days = 0;
  const { s, online, d, ops, call, edit } = await noteDevice(t, { now: () => Date.now() + days * 24 * 60 * 60_000 });
  online.on = false;
  await edit(p3('one A', 'two', 'three'));
  await edit(p3('one A', 'two', 'three L'), 'librarian');
  days = 30;
  // a rename has the queue written out afresh
  await call('pages.create', { tree: 'lore', path: 'lore/B.html', html: '<p>b</p>' });
  await edit('<p>b</p>\n<p>L</p>', 'librarian', 'lore/B.html');
  await call('pages.rename', { id: 'lore/B.html', path: 'lore/C.html' });
  online.on = true;
  await d.sync.tick();
  assert.equal(ops.pending(), 0);
  assert.deepEqual(credits(s).map((c) => c.page).sort(), ['lore/C.html', NOTE]);
});

// Rule: a librarian edit the server refuses never goes up as the writer's words. With nothing typed on the page since, the
// server's copy takes its place; otherwise it goes up inside the file, and the server is told of it first, whenever the writer typed.
const REFUSED = [200, { result: { ok: false, reason: 'refused' } }] as [number, unknown];
for (const when of ['before the device connects', 'after the refusal, before the server\'s copy arrives', 'while the server\'s copy is on its way', 'after a restart'] as const) {
  test(`a refused librarian edit the writer typed beside is told to the server before the page goes up: typed ${when}`, async (t) => {
    let onGet: (() => void) | null = null;
    const one = await noteDevice(t, { get: (p) => { if (p === NOTE) onGet?.(); } });
    const { s, online, edit, there } = one;
    let { d } = one;
    online.on = false;
    await edit(p3('one', 'two', 'three L'), 'librarian');
    const type = () => fs.writeFileSync(path.join(d.root, ...NOTE.split('/')), p3('one A', 'two', 'three L'));
    if (when === 'before the device connects') await edit(p3('one A', 'two', 'three L'));
    s.control.answer = REFUSED;
    online.on = true;
    if (when === 'while the server\'s copy is on its way') onGet = () => { onGet = null; type(); };
    if (when.startsWith('after')) {
      onGet = () => { throw new SyncOffline('the line is cut', { whole: true }); };
      await d.sync.tick();
      assert.equal(one.ops.pending(), 1, 'refused, and still waiting for the server\'s copy');
      onGet = null;
      if (when === 'after a restart') { await d.sync.stop(); ({ d } = opsDevice(t, s.url, online, { root: d.root })); }
      type();
    }
    let atCredit = '';
    s.control.credit = async () => { atCredit = await there(); };
    for (let i = 0; i < 3; i += 1) await d.sync.tick();
    assert.deepEqual(credits(s), [{ page: NOTE, before: p3('one', 'two', 'three'), after: p3('one', 'two', 'three L') }]);
    assert.equal(atCredit, p3('one', 'two', 'three'), 'the file had not gone yet');
    assert.equal(await there(), p3('one A', 'two', 'three L'));
    assert.deepEqual(d.sync.pending(), []);
  });
}

test('a refused librarian edit nobody typed beside is not told to the server, and its page is the server\'s again', async (t) => {
  const { s, online, d, edit, there } = await noteDevice(t);
  online.on = false;
  await edit(p3('one', 'two', 'three L'), 'librarian');
  s.control.answer = REFUSED;
  online.on = true;
  await d.sync.tick();
  await d.sync.tick();
  assert.deepEqual([credits(s), d.read(NOTE), await there()], [[], p3('one', 'two', 'three'), p3('one', 'two', 'three')]);
});

test('the server is told of the librarian\'s edits of a page in the order they were made, also when the first of them was refused last', async (t) => {
  for (const restart of [false, true]) {
    const one = await noteDevice(t);
    const { s, online, edit } = one;
    online.on = false;
    await edit(p3('one', 'two', 'three L'), 'librarian');
    await edit(p3('one A', 'two', 'three L'));
    // inside the file at once, as the page has typing on it; the first edit is still an op
    await edit(p3('one A', 'two', 'three M'), 'librarian');
    assert.equal(one.ops.pending(), 1);
    if (restart) await one.d.sync.stop();
    const { d } = restart ? opsDevice(t, s.url, online, { root: one.d.root }) : one;
    s.control.answer = REFUSED;
    online.on = true;
    for (let i = 0; i < 3; i += 1) await d.sync.tick();
    assert.deepEqual(credits(s).map((c) => c.after), [p3('one', 'two', 'three L'), p3('one A', 'two', 'three M')]);
  }
});

for (const why of ['refused', 'stale'] as const) {
  test(`a librarian edit that stays ${why} is told to the server when the writer typed on the page and renamed it since`, async (t) => {
    let now = Date.now();
    const { s, online, d, ops, call, edit, there } = await noteDevice(t, { now: () => now });
    online.on = false;
    await edit(p3('one', 'two', 'three L'), 'librarian');
    await edit(p3('one A', 'two', 'three L'));
    await call('pages.rename', { id: NOTE, path: SURF });
    s.control.answer = [200, { result: { ok: false, reason: why } }];
    s.control.refuses = 'pages.edit';
    online.on = true;
    for (let i = 0; i < 25 && (ops.pending() || i < 4); i += 1) { now += 5 * 60_000; await d.sync.tick(); }
    assert.equal(ops.pending(), 0);
    assert.equal(credits(s).length, 1);
    assert.equal(await there(SURF), p3('one A', 'two', 'three L'));
  });
}

// Rule: the server is told of an edit only for a file it will take: one it refuses leaves it looking for an edit that is not on the page.
// Rule: the server hears of a librarian edit before its page, whatever became of the page there, and hears that it never came if the page is refused.
for (const later of ['at once', 'once it answers', 'after a restart'] as const) {
  test(`a page another device changed meanwhile goes aside, and the server is told that the librarian's edit in it never came: ${later}`, async (t) => {
    const { s, online, d, edit, there, kept } = await noteDevice(t);
    online.on = false;
    await edit(p3('one A', 'two', 'three'));
    await edit(p3('one A', 'two', 'three L'), 'librarian');
    await s.tree.put(NOTE, Buffer.from(p3('one', 'two B', 'three')), { ifMatch: (await s.tree.read(NOTE)).version });
    online.on = true;
    // the server goes away once it has been told
    if (later !== 'at once') s.control.credit = async () => { s.control.credit = async () => { s.control.cut = 1; }; };
    await d.sync.tick();
    assert.equal(d.read(NOTE), p3('one', 'two B', 'three'));
    assert.deepEqual(kept(), [[NOTE, p3('one A', 'two', 'three L')]]);
    assert.equal(credits(s).length, 1, 'the baseline: it was told');
    s.control.credit = null;
    const { sync } = later === 'after a restart' ? opsDevice(t, s.url, online, { root: d.root }).d : d;
    for (let i = 0; i < 3; i += 1) await sync.tick();
    assert.deepEqual(withdrawn(s).slice(later === 'at once' ? 0 : 1), credits(s), 'once, when it answers');
    assert.equal(await there(), p3('one', 'two B', 'three'));
  });
}

test('a page another device changed meanwhile is merged by the server, which is told of the librarian\'s edit in it before', async (t) => {
  const { s, online, d, edit, there, kept } = await noteDevice(t);
  online.on = false;
  await edit(p3('one', 'two', 'three mine'));
  await edit(p3('one', 'two', 'three L'), 'librarian');
  await edit(p3('one A', 'two', 'three L'));
  await s.tree.put(NOTE, Buffer.from(p3('one', 'two B', 'three')), { ifMatch: (await s.tree.read(NOTE)).version });
  s.control.merge = (text) => { assert.equal(credits(s).length, 1, 'told before the page came'); return text.replace('two', 'two B'); };
  online.on = true;
  await d.sync.tick();
  assert.deepEqual([d.read(NOTE), await there()], [p3('one A', 'two B', 'three L'), p3('one A', 'two B', 'three L')]);
  assert.deepEqual([credits(s).length, withdrawn(s), kept(), d.sync.pending()], [1, [], [], []]);
});

test('the server merges the page and the librarian\'s line is not on it: the writer\'s words that it replaced offline are kept aside', async (t) => {
  const { s, online, d, edit, kept } = await noteDevice(t);
  online.on = false;
  await edit(p3('one', 'two', 'three mine'));
  await edit(p3('one', 'two', 'three L'), 'librarian');
  await edit(p3('one A', 'two', 'three L'));
  await s.tree.put(NOTE, Buffer.from(p3('one', 'two', 'three B')), { ifMatch: (await s.tree.read(NOTE)).version });
  s.control.merge = () => p3('one A', 'two', 'three B');
  online.on = true;
  await d.sync.tick();
  assert.equal(d.read(NOTE), p3('one A', 'two', 'three B'));
  // the words kept, then a record of the save the server merged with words left out, which keeps none
  assert.deepEqual(kept(), [[NOTE, p3('one', 'two', 'three mine')], [NOTE, null]]);
  assert.deepEqual(d.sync.clashes().map((c) => c.kind), ['stale', 'merged']);
});

test('a page deleted on the server meanwhile goes up again as a new file, and the server is told of the librarian\'s edit in it', async (t) => {
  const { s, online, d, edit, there } = await noteDevice(t);
  online.on = false;
  await edit(p3('one A', 'two', 'three'));
  await edit(p3('one A', 'two', 'three L'), 'librarian');
  await s.tree.remove(NOTE, (await s.tree.read(NOTE)).version);
  online.on = true;
  await d.sync.tick();
  await d.sync.tick();
  assert.equal(await there(), p3('one A', 'two', 'three L'));
  assert.equal(credits(s).length, 1);
});

test('the answer to a save is lost and the librarian then edits the page: the server is told of the edit all the same', async (t) => {
  const { s, online, d, ops, edit, there } = await noteDevice(t, { timeoutMs: 300 });
  online.on = false;
  await edit(p3('one A', 'two', 'three'));
  const put = s.tree.put.bind(s.tree);
  s.tree.put = (async (...args: Parameters<Tree['put']>) => { const out = await put(...args); await new Promise((resolve) => setTimeout(resolve, 800)); return out; }) as typeof s.tree.put;
  online.on = true;
  await d.sync.tick();
  assert.deepEqual([d.sync.pending(), await there()], [[NOTE], p3('one A', 'two', 'three')], 'the save landed, and this device does not know');
  s.tree.put = put;
  online.on = false;
  await edit(p3('one A', 'two', 'three L'), 'librarian');
  assert.equal(ops.pending(), 0, 'it goes up inside the file');
  online.on = true;
  await d.sync.tick();
  await d.sync.tick();
  assert.equal(await there(), p3('one A', 'two', 'three L'));
  assert.equal(credits(s).length, 1);
});

test('of two librarian edits of a page one is refused and the next is stale, the server\'s copy not to be fetched between: the server is told of both before the page goes up', async (t) => {
  let refused = () => {};
  const { s, online, d, ops, edit, there } = await noteDevice(t, { get: (p) => { if (p === NOTE) refused(); } });
  online.on = false;
  await edit(p3('one', 'two', 'three L'), 'librarian');
  await edit(p3('one', 'two L', 'three L'), 'librarian');
  await edit(p3('one A', 'two L', 'three L'));
  assert.equal(ops.pending(), 2);
  s.control.answer = REFUSED;
  refused = () => { refused = () => {}; s.control.answer = null; throw new SyncOffline(`GET ${NOTE}: 403`); };
  online.on = true;
  for (let i = 0; i < 4; i += 1) await d.sync.tick();
  assert.deepEqual([ops.pending(), await there()], [0, p3('one A', 'two L', 'three L')]);
  assert.deepEqual(credits(s).map((c) => c.after), [p3('one', 'two', 'three L'), p3('one', 'two L', 'three L')]);
  await edit(p3('one A', 'two L', 'three A'));
  await d.sync.tick();
  assert.equal(credits(s).length, 2, 'told once');
});

// Rule: a clash keeps every word written here aside, also the writer's own words that the librarian replaced before they were ever sent.
for (const n of [1, 2]) {
  test(`the writer's words that ${n} librarian edit(s) replaced offline are kept aside when the page clashes`, async (t) => {
    const { s, online, d, edit, kept } = await noteDevice(t);
    online.on = false;
    await edit(p3('one', 'two', 'three mine'));
    await edit(p3('one', 'two', 'three L'), 'librarian');
    if (n === 2) {
      await edit(p3('one ours', 'two', 'three L'));
      await edit(p3('one L', 'two', 'three L'), 'librarian');
    }
    await s.tree.put(NOTE, Buffer.from(p3('one', 'two B', 'three')), { ifMatch: (await s.tree.read(NOTE)).version });
    online.on = true;
    await d.sync.tick();
    assert.equal(d.read(NOTE), p3('one', 'two B', 'three'));
    const texts = kept().map(([, text]) => text);
    assert.equal(new Set(d.sync.clashes().map((c) => c.kept)).size, n + 1, 'no copy is written over another');
    for (const words of ['three mine', ...(n === 2 ? ['one ours', 'one L'] : ['three L'])]) assert.ok(texts.some((x) => x?.includes(words)), words);
  });
}

test('another device saves the page between the telling and the send: the writer\'s words that the librarian replaced offline are kept aside', async (t) => {
  const { s, online, d, edit, there, kept } = await noteDevice(t);
  online.on = false;
  await edit(p3('one', 'two', 'three mine'));
  await edit(p3('one', 'two', 'three L'), 'librarian');
  s.control.credit = async () => { s.control.credit = null; await s.tree.put(NOTE, Buffer.from(p3('one', 'two B', 'three')), { ifMatch: (await s.tree.read(NOTE)).version }); };
  online.on = true;
  for (let i = 0; i < 4; i += 1) await d.sync.push();
  assert.equal(credits(s).length, 1, 'the baseline: the server was told, and then refused the page');
  assert.deepEqual([d.read(NOTE), await there()], [p3('one', 'two B', 'three'), p3('one', 'two B', 'three')]);
  assert.deepEqual(kept().map(([, text]) => text).sort(), [p3('one', 'two', 'three L'), p3('one', 'two', 'three mine')]);
});

for (const restarts of [false, true]) {
  test(`the server is told, the send is cut off${restarts ? ', the device restarts' : ''}, and another device saves before the next try: the writer's words that the librarian replaced offline are kept aside`, async (t) => {
    let cut = false;
    const { s, online, d, edit, there } = await noteDevice(t, { put: (p) => { if (cut && p === NOTE) throw new SyncOffline(`PUT ${p}: cut`); } });
    online.on = false;
    await edit(p3('one', 'two', 'three mine'));
    await edit(p3('one', 'two', 'three L'), 'librarian');
    cut = true;
    online.on = true;
    await d.sync.push();
    assert.equal(credits(s).length, 1, 'the baseline: the server was told');
    assert.equal(await there(), p3('one', 'two', 'three'), 'the baseline: and did not get the page');
    await s.tree.put(NOTE, Buffer.from(p3('one', 'two B', 'three')), { ifMatch: (await s.tree.read(NOTE)).version });
    cut = false;
    const { sync } = restarts ? opsDevice(t, s.url, online, { root: d.root }).d : d;
    for (let i = 0; i < 4; i += 1) await sync.push();
    assert.equal(credits(s).length, 1, 'told once');
    assert.deepEqual([d.read(NOTE), await there()], [p3('one', 'two B', 'three'), p3('one', 'two B', 'three')]);
    const aside = sync.clashes().map((c) => fs.readFileSync(path.join(d.root, ...c.kept!.split('/')), 'utf8'));
    assert.deepEqual(aside.sort(), [p3('one', 'two', 'three L'), p3('one', 'two', 'three mine')]);
  });
}

// Rule: the queue says how many ops wait and since when, and tells listeners each time it grows or shrinks.
test('queued() counts the waiting ops, and listeners hear each one join and leave', async (t) => {
  const s = await opsServer(t);
  const online = { on: false };
  const { d, ops, call } = opsDevice(t, s.url, online);
  const heard: number[] = [];
  ops.onChange(() => { throw new Error('boom'); });
  const off = ops.onChange(() => { heard.push(ops.queued().count); });
  assert.deepEqual(ops.queued(), { count: 0, oldestAt: null });
  await call('notes.add', { page: 'p', text: 'first' });
  const first = ops.queued().oldestAt!;
  await new Promise((resolve) => setTimeout(resolve, 5));
  await call('notes.add', { page: 'q', text: 'second' });
  assert.deepEqual(ops.queued(), { count: 2, oldestAt: first });
  assert.equal(new Date(first).toISOString(), first);
  assert.deepEqual(heard, [1, 2]);
  online.on = true;
  await d.sync.tick();
  assert.deepEqual(heard, [1, 2, 1, 0]);
  assert.deepEqual(ops.queued(), { count: 0, oldestAt: null });
  assert.ok(d.logs.some((l) => l.includes('boom')));
  off();
});
