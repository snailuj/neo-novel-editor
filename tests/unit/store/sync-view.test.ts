import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSync } from '../../../src/store/sync/engine.ts';
import { createRemote, SyncOffline, type Remote } from '../../../src/store/sync/remote.ts';
import { startServer, tempHoard } from '../server/support.ts';
import { device } from './sync-support.ts';

/** A remote whose every request meets `answer`. */
const answering = (answer: () => Promise<Response> | never): Remote => createRemote({ url: 'http://stub', device: 'a', fetch: (async () => answer()) as typeof fetch });
const unreachable = () => answering(() => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); });

// Rule: whatever waits to be sent is named in the status, with the time of the oldest of it.
test('an offline write shows as a pending path with its time', async (t) => {
  const a = device(t, null);
  assert.deepEqual([a.sync.status().pendingPaths, a.sync.status().oldestPendingAt], [[], null]);
  await a.write('b.html', 'one');
  await new Promise((r) => setTimeout(r, 5));
  await a.write('a.html', 'two');
  const s = a.sync.status();
  assert.deepEqual(s.pendingPaths, ['b.html', 'a.html']);
  const at = JSON.parse((await import('node:fs')).readFileSync(`${a.root}/.neo-sync/journal.jsonl`, 'utf8').split('\n')[0]).at;
  assert.equal(s.oldestPendingAt, at);
});

// Rule: listeners hear every change to the pending set, a cycle starting and ending, and a clash; one that throws breaks nothing.
test('listeners hear writes, the send, and the cycle ending; a throwing one is logged', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const a = device(t, client.url);
  const seen: [number, boolean][] = [];
  a.sync.onChange(() => { throw new Error('boom'); });
  const off = a.sync.onChange(() => { const s = a.sync.status(); seen.push([s.pending, s.trying]); });
  await a.write('c.html', 'one');
  assert.deepEqual(seen.at(-1), [1, false], 'the write was heard');
  seen.length = 0;
  await a.sync.tick();
  assert.ok(seen.some(([, trying]) => trying), 'heard the cycle start');
  assert.ok(seen.some(([pending, trying]) => pending === 0 && trying), 'heard the ack while sending');
  assert.deepEqual(seen.at(-1), [0, false], 'heard the cycle end');
  assert.ok(a.logs.some((l) => l.includes('boom')));
  off();
  seen.length = 0;
  await a.write('d.html', 'two');
  assert.deepEqual(seen, []);
});

test('a clash record reaches listeners', async (t) => {
  const a = device(t, null);
  await a.write('c.html', 'one');
  let heard = 0;
  a.sync.onChange(() => { heard = a.sync.status().clashes; });
  a.sync.keepAside('c.html', 'why', 'words');
  assert.equal(heard, 1);
});

// Rule: a cycle that cannot finish says why, and the next one that does clears it.
for (const [name, remote, kind, status] of [
  ['no network', unreachable(), 'network', null],
  ['a server error', answering(async () => new Response('broke', { status: 500 })), 'http', 500],
  ['a refused sign-in', answering(async () => new Response('{}', { status: 401 })), 'http', 401],
  ['a request to wait', answering(async () => new Response('', { status: 429 })), 'http', 429],
  ['a library paused for a repair', answering(async () => new Response('{"code":"rebase_in_progress","message":"stuck"}', { status: 503 })), 'paused', 503],
  ['another 503', answering(async () => new Response('{"code":"tool_unavailable"}', { status: 503 })), 'http', 503],
] as const) {
  test(`lastError after ${name} is ${kind}`, async (t) => {
    const a = device(t, null, { remote });
    await a.sync.tick();
    const s = a.sync.status();
    assert.equal(s.online, false);
    assert.deepEqual([s.lastError?.kind, s.lastError?.status], [kind, status]);
    assert.ok(s.lastError?.message);
    const { client } = await startServer(t, tempHoard(t));
    a.sync.setRemote(createRemote({ url: client.url, device: 'a' }));
    await a.sync.tick();
    assert.equal(a.sync.status().lastError, null);
  });
}

// Rule: the times of the last try and the next are those of the clock and the tick.
test('lastAttemptAt is when the cycle began, and nextAttemptAt one interval on while started', async (t) => {
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  const a = device(t, null);
  const sync = createSync({ root: a.root, log: () => {}, remote: unreachable(), now: () => clock });
  t.after(() => sync.stop());
  assert.deepEqual([sync.status().lastAttemptAt, sync.status().nextAttemptAt], [null, null]);
  await sync.tick();
  assert.deepEqual([sync.status().lastAttemptAt, sync.status().nextAttemptAt], ['2026-01-01T00:00:00.000Z', null]);
  clock += 1000;
  sync.start(30_000);
  await sync.tick();
  assert.deepEqual([sync.status().lastAttemptAt, sync.status().nextAttemptAt], ['2026-01-01T00:00:01.000Z', '2026-01-01T00:00:31.000Z']);
  await sync.stop();
  assert.equal(sync.status().nextAttemptAt, null);
});

// Rule: two calls of tryNow while a cycle runs share it, and answer whether the server answered.
test('tryNow joins the running cycle and asks the server once', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const real = createRemote({ url: client.url, device: 'a' });
  let listed = 0;
  const a = device(t, null, { remote: { ...real, changes: (...args) => { listed += 1; return real.changes(...args); } } });
  const [x, y] = await Promise.all([a.sync.tryNow(), a.sync.tryNow()]);
  assert.deepEqual([x, y], [{ ok: true, reason: null }, { ok: true, reason: null }]);
  assert.equal(listed, 1);
  const [ticked, tried] = await Promise.all([a.sync.tick(), a.sync.tryNow()]);
  assert.deepEqual([ticked, tried.ok, listed], [undefined, true, 2]);
});

test('tryNow says why it failed, and that there is no server', async (t) => {
  const a = device(t, null, { remote: unreachable() });
  const out = await a.sync.tryNow();
  assert.equal(out.ok, false);
  assert.match(out.reason!, /fetch failed/);
  const b = device(t, null);
  assert.deepEqual(await b.sync.tryNow(), { ok: false, reason: 'no server is set' });
});

// Rule: while the whole library is read again, the status counts the files listed, and drops the count when the read ends.
for (const [name, broken] of [['ends', false], ['fails', true]] as const) {
  test(`resync progress shows for the first read and for a changed index, and is gone when the read ${name}`, async (t) => {
    const { client } = await startServer(t, tempHoard(t));
    const writer = device(t, client.url);
    for (const n of [1, 2, 3, 4, 5]) await writer.write(`f${n}.html`, `${n}`);
    await writer.sync.tick();
    const real = createRemote({ url: client.url, device: 'b' });
    let epoch: string | null = null;
    let fail = false;
    let asked = 0;
    const b = device(t, null, {
      remote: {
        ...real,
        changes: async (since) => {
          asked += 1;
          if (fail && asked === 3) throw new SyncOffline('cut'); // the changed index, one page of the full read, then this
          const page = await real.changes(since, 2);
          return epoch === null ? page : { ...page, epoch };
        },
      },
    });
    const seen: (number | null)[] = [];
    b.sync.onChange(() => { const n = b.sync.status().resync?.checked ?? null; if (seen.at(-1) !== n) seen.push(n); });
    await b.sync.tick();
    assert.deepEqual(seen, [null, 0, 2, 4, 5, null]);
    seen.length = 0;
    await b.sync.tick();
    assert.deepEqual(seen.filter((n) => n !== null), [], 'an ordinary pull is no resync');
    seen.length = 0;
    epoch = 'another';
    fail = broken;
    asked = 0;
    await b.sync.tick();
    assert.deepEqual(seen.filter((n) => n !== null), broken ? [0, 2] : [0, 2, 4, 5]);
    assert.equal(b.sync.status().resync, null);
  });
}

// Rule: the server's history state is kept from /v1/state, with the time it first went wrong, until it is well again.
test('history keeps the first time it went wrong, survives being offline, and starts over after ok', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const real = createRemote({ url: client.url, device: 'a' });
  let said: { state: string; at: string | null; message: string } | undefined;
  let down = false;
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  const a = device(t, null);
  const logs: string[] = [];
  const sync = createSync({
    root: a.root, log: (s, d) => logs.push(`${s}: ${d instanceof Error ? d.message : d}`), now: () => clock,
    remote: {
      ...real,
      state: async () => { if (down) throw new SyncOffline('no state'); return { ...await real.state(), ...(said ? { history: { sync: said } } : {}) }; },
      changes: async (...args) => { if (down) throw new SyncOffline('gone'); return real.changes(...args); },
    },
  });
  t.after(() => sync.stop());
  const tick = async () => { await sync.tick(); clock += 60_000; return sync.status().history; };
  assert.equal(await tick(), null);
  said = { state: 'error', at: 'x', message: 'push failed' };
  assert.deepEqual(await tick(), { ...said, since: '2026-01-01T00:01:00.000Z' });
  said = { state: 'conflict', at: 'y', message: 'still' };
  assert.deepEqual(await tick(), { ...said, since: '2026-01-01T00:01:00.000Z' });
  down = true;
  assert.deepEqual(await tick(), { ...said, since: '2026-01-01T00:01:00.000Z' }, 'kept while offline');
  down = false;
  said = { state: 'ok', at: 'z', message: '' };
  assert.deepEqual(await tick(), { ...said, since: null });
  said = { state: 'error', at: 'w', message: 'again' };
  assert.deepEqual(await tick(), { ...said, since: '2026-01-01T00:05:00.000Z' });
});

test('a failed read of the state keeps the last history and logs why', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const real = createRemote({ url: client.url, device: 'a' });
  let broken = false;
  const a = device(t, null, {
    remote: {
      ...real,
      state: async () => { if (broken) throw new SyncOffline('no state today'); return { ...await real.state(), history: { sync: { state: 'error', at: null, message: 'm' } } }; },
    },
  });
  await a.sync.tick();
  const first = a.sync.status().history;
  broken = true;
  await a.sync.tick();
  assert.deepEqual([a.sync.status().history, a.sync.status().online], [first, true]);
  assert.ok(a.logs.some((l) => l.includes('no state today')));
});

test('state() passes on the history sync the server sends', async () => {
  const sync = { state: 'error', at: null, message: 'm' };
  const remote = answering(async () => new Response(JSON.stringify({ epoch: 'e', seq: 1, history: { lastCommit: null, sync } })));
  assert.deepEqual(await remote.state(), { epoch: 'e', seq: 1, history: { sync } });
  assert.deepEqual(await answering(async () => new Response('{"epoch":"e","seq":1,"history":{}}')).state(), { epoch: 'e', seq: 1 });
});

// Rule: a save the server merged with words left out is recorded, and one that kept every word is not.
for (const [name, theirs, records] of [['leaves words out', '<p>theirs</p>', 1], ['keeps every word', '<p>mine and theirs</p>', 0]] as const) {
  test(`a merged save that ${name} records ${records} merged clash`, async (t) => {
    const { client } = await startServer(t, tempHoard(t));
    const real = createRemote({ url: client.url, device: 'a' });
    const a = device(t, null, {
      remote: {
        ...real,
        put: async (p, _bytes, base, key) => { const out = await real.put(p, Buffer.from(theirs), base, key); return out.ok ? { ...out, merged: true } as typeof out : out; },
      },
    });
    let heard = 0;
    a.sync.onChange(() => { heard = a.sync.status().clashes; });
    await a.write('c.html', '<p>mine</p>');
    await a.sync.tick();
    assert.equal(a.read('c.html'), theirs);
    assert.deepEqual(a.sync.clashes().map((c) => [c.kind, c.path, c.kept]), records ? [['merged', 'c.html', undefined]] : []);
    assert.equal(heard, records);
  });
}
