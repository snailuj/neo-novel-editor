// Rules of the waiting tray: the server reads scribe's store and never writes in it; an id that is
// no sha256 never reaches the file system; one item makes one page however often Keep is sent, and
// whatever stops in between; and no log line holds a word of a transcript.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
