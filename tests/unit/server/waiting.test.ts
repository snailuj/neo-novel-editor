// Rules of the waiting tray: the server reads scribe's store and never writes in it; an id that is
// no sha256 never reaches the file system; one item makes one page however often Keep is sent, and
// whatever stops in between; and no log line holds a word of a transcript.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { createServer, type HttpOptions } from '../../../server/http.ts';
import { openWaiting } from '../../../server/waiting.ts';
import { openStore, type Item } from '../../../src/scribe/store.ts';
import { captureLog, openTestTree, tempHoard, type Hoard } from './hoard.ts';
import { clientFor, type Client } from './support.ts';

interface Cleanup { after(fn: () => void): void }

const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const at = (month: number, day: number) => Date.UTC(2026, month - 1, day, 12, 0);

interface Dropped {
  name: string;
  bytes?: string | Buffer;
  modified?: number;
  /** Fields of the record that the work would have filled in. */
  work?: Partial<Item>;
  text?: string;
}

/** A store as scribe leaves it, filled through scribe's own writer. */
async function scribeStore(h: Hoard, dropped: readonly Dropped[]): Promise<{ dir: string; ids: string[] }> {
  const dir = path.join(h.root, 'scribe');
  const drop = path.join(h.root, 'drop');
  mkdirSync(drop, { recursive: true });
  const store = await openStore(dir, () => {}, () => at(1, 1));
  const ids: string[] = [];
  for (const { name, bytes = `sound of ${name}`, modified = at(6, 3), work = {}, text } of dropped) {
    const source = path.join(drop, name);
    writeFileSync(source, bytes);
    const item = await store.keep(source, sha(bytes), { name, size: Buffer.byteLength(bytes), modified });
    await store.save(Object.assign(item, work));
    if (text !== undefined) await store.saveText(item.sha256, text);
    ids.push(item.sha256);
  }
  return { dir, ids };
}

/** A server on `h` with the tray on `store`. Started again on the same folders, it is the server after a restart. */
async function tray(t: Cleanup, h: Hoard, store: string, extra: Partial<HttpOptions> & { now?: () => number } = {}) {
  const { log, lines } = captureLog();
  const { tree } = await openTestTree(h, { log, lines });
  const waiting = await openWaiting({ store, state: h.state, log, now: extra.now });
  const server = createServer(tree, { log, waiting, ...extra });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const stop = async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await tree.close(); };
  t.after(stop);
  return { client: clientFor(server), lines, tree, stop };
}

const list = async (client: Client) => (await client.call('GET', '/v1/waiting')).json;

const HEARD = 'First words.\n\n---\nnot the cut\n\nLast words.\n\n---\n\nRecording: harbour memo.m4a\nLength: 1:05\n\nNothing was heard in these stretches:\n- 0:10 to 0:40\n';

test('the list gives each item newest first, with what scribe made of it', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [
    { name: 'harbour memo.m4a', modified: at(6, 3), work: { duration: 65_000, state: 'done' }, text: HEARD },
    { name: 'gate.wav', modified: at(6, 5), work: { duration: 9_000 } },
    { name: 'quay.mp3', modified: at(6, 1), work: { state: 'failed', tries: 3, reason: 'The recording holds no sound.' } },
    { name: 'page one.JPG', modified: at(6, 4), text: 'Ink words.\n\n---\n\nPhoto: page one.JPG\n' },
  ]);
  const { client } = await tray(t, h, dir);
  const reply = await client.call('GET', '/v1/waiting');
  assert.equal(reply.status, 200);
  const none = { text: null, remarks: [], reason: null, keptAs: null };
  assert.deepEqual(reply.json, { unreadable: 0, items: [
    { ...none, id: ids[1], kind: 'recording', name: 'gate.wav', date: '2026-06-05T12:00:00.000Z', lengthMs: 9000, bytes: 17, type: 'audio/wav', state: 'working' },
    { ...none, id: ids[3], kind: 'photo', name: 'page one.JPG', date: '2026-06-04T12:00:00.000Z', lengthMs: null, bytes: 21, type: 'image/jpeg', state: 'waiting', text: 'Ink words.', remarks: ['Photo: page one.JPG'] },
    { ...none, id: ids[0], kind: 'recording', name: 'harbour memo.m4a', date: '2026-06-03T12:00:00.000Z', lengthMs: 65_000, bytes: 25, type: 'audio/mp4', state: 'waiting', text: 'First words.\n\n---\nnot the cut\n\nLast words.', remarks: ['Recording: harbour memo.m4a', 'Length: 1:05', 'Nothing was heard in these stretches:', '- 0:10 to 0:40'] },
    { ...none, id: ids[2], kind: 'recording', name: 'quay.mp3', date: '2026-06-01T12:00:00.000Z', lengthMs: null, bytes: 17, type: 'audio/mpeg', state: 'failed', reason: 'The recording holds no sound.' },
  ] });
});

test('a record that cannot be read is logged, counted and left out, and one still being taken is only left out', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [
    { name: 'good.m4a', text: 'Kept words.\n' }, { name: 'torn.m4a' }, { name: 'odd.m4a', work: { size: 'large' as unknown as number } }, { name: 'taking.m4a' },
  ]);
  writeFileSync(path.join(dir, 'items', ids[1], 'record.json'), '{"sha256": "secret words');
  rmSync(path.join(dir, 'items', ids[3], 'record.json'));
  mkdirSync(path.join(dir, 'items', 'notes'));
  const { client, lines } = await tray(t, h, dir);
  const { items, unreadable } = await list(client);
  assert.deepEqual([items.map((i: { id: string; text: string }) => [i.id, i.text]), unreadable], [[[ids[0], 'Kept words.']], 2]);
  const said = lines.filter((l) => l.msg === 'waiting.record_unreadable');
  assert.deepEqual(said.map((l) => l.id).sort(), [ids[1], ids[2]].map((id) => id.slice(0, 12)).sort());
  assert.ok(!JSON.stringify(lines).includes('secret words'), 'the parser quotes what it read, so its message is not passed on');
});

test('a store that cannot be reached is 503, and one scribe has put nothing in yet is an empty list', async (t) => {
  const h = tempHoard(t);
  const dir = path.join(h.root, 'share');
  const { client } = await tray(t, h, dir);
  const id = 'ab'.repeat(32);
  for (const route of ['/v1/waiting', `/v1/waiting/${id}/original`]) {
    const reply = await client.call('GET', route);
    assert.deepEqual([route, reply.status, reply.json.code], [route, 503, 'store_unreachable']);
  }
  mkdirSync(dir);
  assert.deepEqual(await list(client), { items: [], unreadable: 0 });
});

const SOUND = '0123456789abcdefghij';

test('the original is streamed whole or by one range, under its own type and a safe name', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [
    // a name no Windows disk would take, as the record of a store filled elsewhere may hold
    { name: 'quay.M4A', bytes: SOUND, work: { names: ['the "quay" \u00e9t\u00e9 (1)\n.M4A'] } }, { name: 'empty.wav', bytes: '' },
  ]);
  const { client } = await tray(t, h, dir);
  const ask = (id: string, range?: string) => client.call('GET', `/v1/waiting/${id}/original`, { headers: range === undefined ? {} : { Range: range } });
  const whole = await ask(ids[0]);
  assert.deepEqual([whole.status, whole.body.toString(), whole.headers['content-type'], whole.headers['content-length'], whole.headers['accept-ranges'], whole.headers['x-content-type-options'], whole.headers['content-range']],
    [200, SOUND, 'audio/mp4', '20', 'bytes', 'nosniff', undefined]);
  assert.equal(whole.headers['content-disposition'], "inline; filename=\"the _quay_ _t_ (1)_.M4A\"; filename*=UTF-8''the%20_quay_%20%C3%A9t%C3%A9%20%281%29_.M4A");
  for (const [range, body, span] of [
    ['bytes=2-5', '2345', '2-5/20'], ['bytes=15-', 'fghij', '15-19/20'], ['bytes=-4', 'ghij', '16-19/20'], ['bytes=18-99', 'ij', '18-19/20'], ['bytes=-99', SOUND, '0-19/20'], ['bytes=0-0', '0', '0-0/20'],
  ]) {
    const part = await ask(ids[0], range);
    assert.deepEqual([range, part.status, part.body.toString(), part.headers['content-range'], part.headers['content-length']], [range, 206, body, `bytes ${span}`, String(body.length)]);
  }
  for (const range of ['bytes=20-', 'bytes=25-30', 'bytes=-0']) {
    const none = await ask(ids[0], range);
    assert.deepEqual([range, none.status, none.json.code, none.headers['content-range'], none.headers['accept-ranges']], [range, 416, 'range_not_satisfiable', 'bytes */20', 'bytes']);
  }
  // what is not one range of bytes is not one the tray answers, so the whole is given
  for (const range of ['bytes=0-1,4-5', 'bytes=5-2', 'items=0-1', 'bytes=-', 'bytes=a-b']) {
    const all = await ask(ids[0], range);
    assert.deepEqual([range, all.status, all.body.toString()], [range, 200, SOUND]);
  }
  const empty = await ask(ids[1]);
  assert.deepEqual([empty.status, empty.headers['content-length'], empty.body.length], [200, '0', 0]);
  assert.equal((await ask(ids[1], 'bytes=0-')).status, 416);
  assert.equal((await client.call('POST', `/v1/waiting/${ids[0]}/original`)).status, 405);
  rmSync(path.join(dir, 'items', ids[0], 'original.m4a'));
  const gone = await ask(ids[0]);
  assert.deepEqual([gone.status, gone.json.code], [404, 'not_found']);
});

/** Every way the server could look at the file system, watched. */
function watchDisk(t: Parameters<Parameters<typeof test>[1] & object>[0]): () => string[] {
  const spies = [
    ...(['readFile', 'readdir', 'stat', 'lstat', 'open', 'access', 'realpath', 'writeFile', 'mkdir', 'rename', 'unlink'] as const).map((name) => [name, t.mock.method(fsp, name)] as const),
    ...(['createReadStream', 'existsSync', 'statSync', 'readFileSync'] as const).map((name) => [name, t.mock.method(fs, name)] as const),
  ];
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return () => spies.flatMap(([name, spy]) => spy.mock.calls.map((call) => `${name} ${String(call.arguments[0])}`));
}

test('an id that is no sha256 is 404 and never reaches the file system, and one not in the store is 404', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [{ name: 'here.m4a', text: 'Words.\n' }]);
  // records that a path built from the id would find
  const bad = [ids[0].toUpperCase(), ids[0].slice(1), `${ids[0]}a`, `g${ids[0].slice(1)}`, '..%2Fbait', '%2e%2e', '..', ''];
  for (const id of [ids[0].toUpperCase(), ids[0].slice(1), `${ids[0]}a`, `g${ids[0].slice(1)}`, '..']) {
    const folder = path.join(dir, 'items', id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'record.json'), JSON.stringify({ sha256: id, ext: 'm4a', names: [], size: 1, modified: 0, duration: null, reason: null, state: 'done' }));
    writeFileSync(path.join(folder, 'original.m4a'), 'x');
  }
  const { client } = await tray(t, h, dir);
  const calls = watchDisk(t);
  const routes = (id: string) => [['GET', `/v1/waiting/${id}/original`], ['POST', `/v1/waiting/${id}/keep`], ['POST', `/v1/waiting/${id}/set-aside`], ['POST', `/v1/waiting/${id}/put-back`]];
  for (const [method, route] of bad.flatMap(routes)) {
    const reply = await client.call(method, route, { body: method === 'POST' ? '{"title":"t","text":"x"}' : undefined, headers: { 'Idempotency-Key': 'k1' } });
    assert.deepEqual([method, route, reply.status, reply.json.code], [method, route, 404, 'not_found']);
  }
  assert.deepEqual(calls(), []);
  for (const [method, route] of routes('ab'.repeat(32))) {
    const reply = await client.call(method, route, { body: method === 'POST' ? '{"title":"t","text":"x"}' : undefined, headers: { 'Idempotency-Key': 'k1' } });
    assert.deepEqual([method, route, reply.status, reply.json.code], [method, route, 404, 'not_found']);
  }
  assert.ok(calls().some((call) => call.includes('ab'.repeat(32))), 'the watch sees what the server reads');
});
