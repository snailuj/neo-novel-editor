import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { startServer, tempHoard } from '../server/support.ts';
import { faulty, lister, type Faulty } from './sync-support.ts';

// Random histories of notes in three folders and at the top, on two devices and on the server
// itself, while the server starts again with one list of folders after another: files written,
// deleted and moved across the edge of the list, with lost requests, lost answers and crashes.
// In half of the histories the server starts again in the middle of a tick.
//
// At every step a file outside the list is as it was before the sync ran, and unless the server
// started again under it, a device asks nothing about one. At the end, with everything served
// again, the devices and the server hold the same, nothing waits, and every word typed is on the
// server, in a kept copy, or was in a file when someone deleted that. What a device had before its
// first connect may stay there until it is uploaded: it names all of that, and nothing else.
//
// NEO_FOLDER_SEEDS=from-to runs other seeds; a failure prints its seed and history.

const [FROM, TO] = (process.env.NEO_FOLDER_SEEDS ?? '1-30').split('-').map(Number);
const PLACES = ['lore/', 'inbox/', 'private/', ''];
const LISTS: (string[] | undefined)[] = [['lore/'], ['inbox/', 'lore/'], ['a.html', 'inbox/'], ['a.html', 'b.html', 'lore/', 'private/'], ['book-*/'], undefined];

function rng(seed: number): () => number {
  let a = seed * 7919;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface Seen { lists: number; outside: number; deleted: number; moved: number; faults: number; crashes: number; clashes: number; refused: number; stayed: number; uploads: number }

async function history(t: TestContext, seed: number, seen: Seen): Promise<void> {
  const next = rng(seed);
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)];
  const { client } = await startServer(t, tempHoard(t));
  const server = lister(client.url, pick(LISTS));
  const devices = ['A', 'B'].map((name) => faulty(t, client.url, { remote: server.remote(name) }));
  const name = (d: Faulty) => 'AB'[devices.indexOf(d)];
  const midTick = seed % 2 === 0;
  const said: string[] = [];
  const typed: string[] = [];
  const excused = new Set<string>();
  const word = () => { typed.push(`w${typed.length}x`); return typed[typed.length - 1]; };
  const forget = (text: string) => { for (const w of typed) if (text.includes(w)) excused.add(w); };
  const onServer = async (): Promise<Record<string, string>> => {
    const out: Record<string, string> = {};
    for (const c of (await client.changes(0, 5000)).json.changes) if (c.version !== null) out[c.path] = (await client.get(c.path)).body.toString('utf8');
    return out;
  };
  const anywhere = () => `${pick(PLACES)}${pick(['a', 'b', 'c'])}.html`;

  const steps: Record<string, (d: Faulty) => Promise<string | null>> = {
    async write(d) { const p = anywhere(); await d.write(p, `${d.read(p) ?? ''}${word()} `); return p; },
    async remove(d) {
      const p = pick(Object.keys(d.files()));
      if (!p) return null;
      forget(d.read(p)!); seen.deleted += 1;
      await d.remove(p);
      return p;
    },
    async move(d) {
      const [from, to] = [pick(Object.keys(d.files())), anywhere()];
      if (!from || d.read(to) !== null) return null;
      seen.moved += 1;
      const at = (p: string) => path.join(d.root, ...p.split('/'));
      await d.sync.write([''], () => { fs.mkdirSync(path.dirname(at(to)), { recursive: true }); fs.renameSync(at(from), at(to)); });
      return `${from} to ${to}`;
    },
    // git, or the librarian, on the server: it is held back by no list
    async there() {
      const files = await onServer();
      const p = anywhere();
      if (files[p] !== undefined && int(4) === 0) { forget(files[p]); await client.del(p, String((await client.get(p)).headers.etag).replace(/"/g, '')); return `${p} deleted`; }
      const etag = files[p] === undefined ? undefined : String((await client.get(p)).headers.etag);
      assert.ok((await client.put(p, `${files[p] ?? ''}${word()} `, etag ? { 'If-Match': etag } : { 'If-None-Match': '*' })).status < 300);
      return p;
    },
    async list() {
      const folders = pick(LISTS);
      seen.lists += 1;
      if (midTick && int(2)) { const left = int(6); server.restartAfter(left, folders); return `${folders} after ${left} requests`; }
      await server.restart(folders);
      return String(folders);
    },
    async fault(d) { const f = { kind: pick(['lost', 'drop'] as const), call: pick(['put', 'put', 'remove', 'get', 'changes'] as const) }; d.faults.push(f); seen.faults += 1; return `${f.call} ${f.kind}`; },
    async upload(d) { const some = d.sync.staying().filter(() => int(2)).map((e) => e.path); await d.sync.upload(some); seen.uploads += some.length; return some.join(' '); },
    async crash(d) { if (int(2)) d.sync.saveIndex(); d.crash(); seen.crashes += 1; return null; },
    async sync(d) {
      const how = pick(['tick', 'tick', 'push', 'pull'] as const);
      const outside = () => Object.entries(d.files()).filter(([p]) => !server.serves(p));
      const before = Object.fromEntries(outside());
      const turnedAway = server.refused.length;
      await d.sync[how]();
      if (!midTick) {
        assert.deepEqual(Object.fromEntries(outside()), before, `${name(d)} changed a file outside the list. ${told()}`);
        assert.deepEqual(server.refused.slice(turnedAway), [], `${name(d)} asked about a file outside the list. ${told()}`);
        seen.outside += Object.keys(before).length;
      }
      return how;
    },
  };
  const told = () => `seed ${seed}:\n  ${said.join('\n  ')}\n`;
  // in every third history both devices and the server hold files before they first meet
  const before = seed % 3 === 0 ? ['write', 'write', 'there', 'write', 'write', 'write', 'there', 'write'] : [];
  for (let i = 0; i < 45; i += 1) {
    const d = pick(devices);
    const what = before.pop() ?? pick(['write', 'write', 'write', 'remove', 'move', 'there', 'there', 'list', 'fault', 'crash', 'upload', 'sync', 'sync', 'sync', 'sync']);
    said.push(`${name(d)} ${what}`);
    said[said.length - 1] += ` ${await steps[what](d) ?? ''}`;
  }
  for (const d of devices) d.faults.length = 0;
  await server.restart(undefined);
  for (let i = 0; i < 4; i += 1) for (const d of devices) await d.sync.tick();
  const had = await onServer();
  for (const d of devices) {
    const stays = d.sync.staying().map((e) => e.path);
    assert.deepEqual(stays, Object.keys(d.files()).filter((p) => had[p] === undefined).sort(), `${name(d)} does not name all that is only there. ${told()}`);
    seen.stayed += stays.length;
    await d.sync.upload();
  }
  for (let i = 0; i < 4; i += 1) for (const d of devices) await d.sync.tick();

  const end = await onServer();
  for (const d of devices) {
    assert.deepEqual(d.sync.pending(), [], `${name(d)} still waits. ${told()}`);
    assert.deepEqual(d.files(), end, `${name(d)} and the server differ. ${told()}`);
  }
  const kept = devices.flatMap((d) => d.clashes().map(([, , text]) => text ?? ''));
  seen.clashes += kept.length; seen.refused += server.refused.length;
  const all = [...Object.values(end), ...kept].join(' ');
  for (const w of typed) assert.ok(excused.has(w) || all.includes(w), `${w} is gone. ${told()}`);
}

test('random histories under a changing list of folders lose no word and touch nothing outside it', async (t) => {
  const seen: Seen = { lists: 0, outside: 0, deleted: 0, moved: 0, faults: 0, crashes: 0, clashes: 0, refused: 0, stayed: 0, uploads: 0 };
  for (let seed = FROM; seed <= TO; seed += 1) await t.test(`seed ${seed}`, (s) => history(s, seed, seen));
  t.diagnostic(JSON.stringify(seen));
  if (TO - FROM > 20) for (const [k, n] of Object.entries(seen)) assert.ok(n > 0, `no history had any ${k}`);
});
