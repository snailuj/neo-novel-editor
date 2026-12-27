import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createSync, type Sync } from '../../../src/store/sync/engine.ts';
import { createSyncView, type SyncViewState } from '../../../src/store/sync/view.ts';
import { createRemote, SyncOffline, type Remote } from '../../../src/store/sync/remote.ts';
import { startServer, tempHoard } from '../server/support.ts';
import { device, foldCase, ignoresCase, lister } from './sync-support.ts';

/** A remote whose every request meets `answer`. */
const answering = (answer: () => Promise<Response> | never): Remote => createRemote({ url: 'http://stub', device: 'a', fetch: (async () => answer()) as typeof fetch });
const unreachable = () => answering(() => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); });

// Rule: whatever waits to be sent is named in the status, with the time of the oldest of it.
test('an offline write shows as a pending path with its time', async (t) => {
  const a = device(t, null);
  assert.deepEqual([a.sync.status().pendingPaths, a.sync.status().oldestPendingAt], [[], null]);
  await a.write('b.html', 'one');
  await new Promise((resolve) => setTimeout(resolve, 5));
  await a.write('a.html', 'two');
  const s = a.sync.status();
  assert.deepEqual(s.pendingPaths, ['b.html', 'a.html']);
  const at = JSON.parse(fs.readFileSync(`${a.root}/.neo-sync/journal.jsonl`, 'utf8').split('\n')[0]).at;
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
  await a.remove('c.html');
  seen.length = 0;
  await a.sync.tick();
  assert.ok(seen.some(([pending, trying]) => pending === 0 && trying), 'heard the ack of a delete');
  off();
  seen.length = 0;
  await a.write('d.html', 'two');
  assert.deepEqual(seen, []);
});

test('a cycle that succeeds clears the error of the one before, on the same server', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  const real = createRemote({ url: client.url, device: 'a' });
  let down = true;
  const a = device(t, null, { remote: { ...real, changes: async (...args) => { if (down) throw new SyncOffline('down'); return real.changes(...args); } } });
  await a.sync.tick();
  assert.equal(a.sync.status().lastError?.message, 'down');
  down = false;
  await a.sync.tick();
  assert.equal(a.sync.status().lastError, null);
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
  await a.sync.tick(); // the first connect reads the list once more
  listed = 0;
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
    // a server whose index changed says so in its state as in its changes, or a pull takes it for one starting again
    const b = device(t, null, {
      remote: {
        ...real,
        state: async () => { const said = await real.state(); return epoch === null ? said : { ...said, epoch }; },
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

// A tick reads the state first for the server's list of folders, then again for the history. Failing
// from the first read, the server is out of reach; failing only the history read, it is still there.
for (const [name, from, online] of [['every read', 1, false], ['only the history read', 2, true]] as const) {
  test(`a failed read of the state keeps the last history and says why: ${name}`, async (t) => {
    const { client } = await startServer(t, tempHoard(t));
    const real = createRemote({ url: client.url, device: 'a' });
    let broken = false;
    let reads = 0;
    const a = device(t, null, {
      remote: {
        ...real,
        state: async () => {
          reads += 1;
          if (broken && reads >= from) throw new SyncOffline('no state today');
          return { ...await real.state(), history: { sync: { state: 'error', at: null, message: 'm' } } };
        },
      },
    });
    await a.sync.tick();
    const first = a.sync.status().history;
    assert.notEqual(first, null);
    broken = true;
    reads = 0;
    await a.sync.tick();
    assert.deepEqual([a.sync.status().history, a.sync.status().online], [first, online]);
    const why = [...a.logs, a.sync.status().lastError?.message ?? ''];
    assert.ok(why.some((l) => l.includes('no state today')));
  });
}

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

// Rule: in a merged list, an entry this side added and the server left out is words left out; one
// that was there before and the other side took out is not.
const entries = (...ids: string[]) => `${JSON.stringify(ids.map((id) => ({ id, text: `words of ${id}` })), null, 2)}\n`;
for (const [name, theirs, records] of [['leaves out the entry added here', entries('d1'), 1], ['takes out only an entry the other side took out', entries('a1', 'd1'), 0]] as const) {
  test(`a merged list that ${name} records ${records} merged clash`, async (t) => {
    const { client } = await startServer(t, tempHoard(t));
    const real = createRemote({ url: client.url, device: 'a' });
    let merging = false;
    const a = device(t, null, {
      remote: {
        ...real,
        put: async (p, bytes, base, key) => {
          if (!merging) return real.put(p, bytes, base, key);
          const out = await real.put(p, Buffer.from(theirs), base, key);
          return out.ok ? { ...out, merged: true } as typeof out : out;
        },
      },
    });
    const DARLINGS = 'book-a/darlings.json';
    await a.write(DARLINGS, entries('d1', 'd2'));
    await a.sync.tick();
    merging = true;
    await a.write(DARLINGS, entries('a1', 'd1', 'd2'));
    await a.sync.tick();
    assert.equal(a.read(DARLINGS), theirs);
    assert.deepEqual(a.sync.clashes().map((c) => [c.kind, c.path]), records ? [['merged', DARLINGS]] : []);
  });
}

const tmpOps = (count = 0, oldestAt: string | null = null) => {
  let listener = () => {};
  const q = { count, oldestAt };
  return { queued: () => ({ ...q }), onChange: (fn: () => void) => { listener = fn; return () => { listener = () => {}; }; }, set(c: number, at: string | null) { q.count = c; q.oldestAt = at; listener(); } };
};
function viewOf(t: { after(fn: () => void): void }, d: ReturnType<typeof device>, options: { ops?: ReturnType<typeof tmpOps>; now?: () => number; throttleMs?: number; sync?: Sync } = {}) {
  const logs: string[] = [];
  const view = createSyncView({ sync: options.sync ?? d.sync, ops: options.ops ?? tmpOps(), root: d.root, server: () => 'http://server', log: (s, x) => logs.push(`${s}: ${x instanceof Error ? x.message : x}`), now: options.now, throttleMs: options.throttleMs });
  t.after(() => view.close());
  return { view, logs };
}
const seenFile = (root: string) => path.join(root, '.neo-sync', 'seen.jsonl');
const seenLines = (root: string) => fs.readFileSync(seenFile(root), 'utf8').trim().split('\n');

// Rule: the snapshot counts waiting files and queued ops together, and dates the oldest of either.
test('the snapshot puts files and ops together', async (t) => {
  const a = device(t, null);
  const ops = tmpOps(2, '2000-01-01T00:00:00.000Z');
  const { view } = viewOf(t, a, { ops });
  await a.write('c.html', 'one');
  let s = view.snapshot();
  assert.deepEqual([s.server, s.pendingPaths, s.pendingCount, s.opsQueued, s.oldestPendingAt], ['http://server', ['c.html'], 3, 2, '2000-01-01T00:00:00.000Z']);
  ops.set(1, '2999-01-01T00:00:00.000Z');
  s = view.snapshot();
  assert.deepEqual([s.pendingCount, s.oldestPendingAt], [2, a.sync.status().oldestPendingAt]);
  assert.deepEqual([s.items, s.unseen, s.online, s.trying, s.resync, s.lastSync, s.lastError, s.history], [[], 0, null, false, null, null, null, null]);
});

// Rule: every clash record is one item with a steady id, newest first; every unseen one is listed, and seen ones fill up to 200.
test('clash records become items, newest first and capped', async (t) => {
  const a = device(t, null);
  const { view } = viewOf(t, a);
  await a.write('c.html', 'one');
  a.sync.keepAside('c.html', 'first', 'kept words');
  await new Promise((resolve) => setTimeout(resolve, 5));
  a.sync.keepAside('d.html', 'second', 'other');
  const [newer, older] = view.snapshot().items;
  assert.deepEqual([newer.path, newer.kind, newer.detail, older.path], ['d.html', 'stale', 'second', 'c.html']);
  assert.match(newer.id, /^[0-9a-f]{16}$/);
  assert.notEqual(newer.id, older.id);
  assert.equal(view.snapshot().items[0].id, newer.id);
  assert.equal(fs.readFileSync(path.join(a.root, older.keptPath!), 'utf8'), 'kept words');
  const lines = Array.from({ length: 205 }, (_, i) => JSON.stringify({ at: new Date(Date.UTC(2030, 0, 1, 0, 0, i)).toISOString(), path: `p${i}.html`, kind: 'refused', code: 'x' }));
  fs.appendFileSync(path.join(a.root, '.neo-sync', 'clashes.jsonl'), lines.join('\n') + '\n');
  let items = view.snapshot().items;
  assert.deepEqual([items.length, items[0].path, items[204].path, items[0].keptPath], [207, 'p204.html', 'p0.html', null], 'every unseen one, past 200');
  assert.equal(view.snapshot().unseen, 207);
  view.markSeen(items.map((i) => i.id));
  items = view.snapshot().items;
  assert.deepEqual([items.length, items[0].path, items[199].path, view.snapshot().unseen], [200, 'p204.html', 'p5.html', 0], 'seen ones only up to 200');
  const more = Array.from({ length: 3 }, (_, i) => JSON.stringify({ at: new Date(Date.UTC(2031, 0, 1, 0, 0, i)).toISOString(), path: `q${i}.html`, kind: 'refused', code: 'x' }));
  fs.appendFileSync(path.join(a.root, '.neo-sync', 'clashes.jsonl'), more.join('\n') + '\n');
  items = view.snapshot().items;
  assert.deepEqual([items.length, items[0].path, items[3].path, items[199].path, view.snapshot().unseen], [200, 'q2.html', 'p204.html', 'p8.html', 3], 'new unseen ones push out the oldest seen');
});

// Rule: files that stay here because the server does not serve their folder are one item, whose id follows the list, so a new file makes a new row.
test('files off the server\'s list are one not-served item, named by its list', async (t) => {
  const a = device(t, null);
  let list: string[] = [];
  const sync = { ...a.sync, status: () => ({ ...a.sync.status(), notServedPaths: list }) };
  const { view } = viewOf(t, a, { sync });
  assert.deepEqual(view.snapshot().items, []);
  list = ['diary/b.html', 'diary/a.html'];
  const [item] = view.snapshot().items;
  assert.deepEqual([item.kind, item.path, item.paths, item.keptPath, item.seen], ['not-served', '', ['diary/a.html', 'diary/b.html'], null, false]);
  assert.equal(view.snapshot().unseen, 1);
  list = ['diary/a.html', 'diary/b.html'];
  assert.equal(view.snapshot().items[0].id, item.id, 'the same files, the same row');
  assert.equal(view.snapshot().items[0].at, item.at, 'and the same time');
  view.markSeen([item.id]);
  assert.equal(view.snapshot().unseen, 0);
  list = ['diary/a.html', 'diary/b.html', 'diary/c.html'];
  const [next] = view.snapshot().items;
  assert.notEqual(next.id, item.id);
  assert.equal(view.snapshot().unseen, 1, 'a new file is a new row to look at');
});

// Rule: a seen mark is kept on disk, counts off unseen, can be taken back, and marking again writes nothing.
test('seen marks survive a restart, and repeats add nothing', async (t) => {
  const a = device(t, null);
  await a.write('c.html', 'one');
  a.sync.keepAside('c.html', 'first', 'w');
  a.sync.keepAside('d.html', 'second', 'w');
  const { view } = viewOf(t, a);
  const [x, y] = view.snapshot().items;
  view.markSeen([x.id]);
  view.markSeen([x.id]);
  assert.equal(seenLines(a.root).length, 1);
  assert.equal(view.snapshot().unseen, 1);
  view.markUnseen(y.id);
  assert.equal(seenLines(a.root).length, 1, 'it was never seen');
  const again = viewOf(t, a).view;
  assert.deepEqual([again.snapshot().unseen, again.snapshot().items.find((i) => i.id === x.id)!.seen], [1, true]);
  again.markUnseen(x.id);
  again.markUnseen(x.id);
  assert.equal(seenLines(a.root).length, 2);
  assert.equal(viewOf(t, a).view.snapshot().unseen, 2, 'the last line wins');
});

// Rule: the seen file is rewritten past 1,000 lines, without the ids of items that are gone.
test('a long seen file is compacted to the marks of items still listed', async (t) => {
  const a = device(t, null);
  await a.write('c.html', 'one');
  a.sync.keepAside('c.html', 'first', 'w');
  fs.writeFileSync(seenFile(a.root), Array.from({ length: 1000 }, (_, i) => JSON.stringify({ seen: `gone${i}`, at: 'x' })).join('\n') + '\n');
  const { view } = viewOf(t, a);
  const [item] = view.snapshot().items;
  view.markSeen([item.id]);
  assert.deepEqual(seenLines(a.root).map((l) => JSON.parse(l).seen), [item.id]);
  assert.equal(view.snapshot().unseen, 0);
});

// Rule: compaction keeps the seen mark of every item still on record, listed or not, so none comes back unseen.
test('compaction keeps the seen marks of items past the 200 listed', async (t) => {
  const a = device(t, null);
  await a.write('c.html', 'one');
  const lines = Array.from({ length: 230 }, (_, i) => JSON.stringify({ at: new Date(Date.UTC(2030, 0, 1, 0, 0, i)).toISOString(), path: `p${i}.html`, kind: 'refused', code: 'x' }));
  fs.mkdirSync(path.join(a.root, '.neo-sync'), { recursive: true });
  fs.appendFileSync(path.join(a.root, '.neo-sync', 'clashes.jsonl'), lines.join('\n') + '\n');
  const { view } = viewOf(t, a);
  view.markSeen(view.snapshot().items.map((i) => i.id));
  fs.appendFileSync(seenFile(a.root), Array.from({ length: 1000 }, (_, i) => JSON.stringify({ seen: `gone${i}`, at: 'x' })).join('\n') + '\n');
  const { view: again } = viewOf(t, a);
  again.markUnseen(again.snapshot().items[0].id);
  assert.equal(seenLines(a.root).length, 229, 'compacted, with every seen item but the one marked new');
  assert.equal(again.snapshot().unseen, 1);
});

// Rule: a backup that has been failing for more than an hour is an item, and a new episode is a new one.
test('the backup item appears only after an hour of trouble', async (t) => {
  const a = device(t, null);
  let clock = Date.parse('2026-01-01T00:00:00.000Z');
  let since: string | null = '2026-01-01T00:00:00.000Z';
  const sync: Sync = { ...a.sync, status: () => ({ ...a.sync.status(), history: since ? { state: 'error', at: null, message: 'push failed', since } : null }) };
  const { view } = viewOf(t, a, { sync, now: () => clock });
  clock += 3_600_000;
  assert.deepEqual(view.snapshot().items, [], 'an hour exactly is not more than an hour');
  clock += 1;
  const [item] = view.snapshot().items;
  assert.deepEqual([item.kind, item.at, item.detail, item.keptPath], ['backup', since, 'push failed', null]);
  view.markSeen([item.id]);
  assert.equal(view.snapshot().unseen, 0);
  since = '2026-01-01T00:00:00.001Z';
  clock += 1;
  assert.deepEqual([view.snapshot().items[0].id === item.id, view.snapshot().unseen], [false, 1]);
  since = null;
  assert.deepEqual(view.snapshot().items, []);
});

// Rule: subscribers hear a burst at most once per window, and always end on the final state.
test('a burst of changes is throttled and ends with the final state', async (t) => {
  const a = device(t, null);
  const ops = tmpOps();
  const { view, logs } = viewOf(t, a, { ops, throttleMs: 60 });
  const heard: { n: number; at: number }[] = [];
  view.subscribe(() => { throw new Error('boom'); });
  const off = view.subscribe((s) => heard.push({ n: s.opsQueued, at: Date.now() }));
  for (let i = 1; i <= 5; i += 1) ops.set(i, null);
  await new Promise((resolve) => setTimeout(resolve, 20));
  for (let i = 6; i <= 9; i += 1) ops.set(i, null);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(heard.map((h) => h.n), [5, 9]);
  assert.ok(heard[1].at - heard[0].at >= 55, `${heard[1].at - heard[0].at} ms apart`);
  assert.ok(logs.some((l) => l.includes('boom')));
  off();
  ops.set(10, null);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(heard.length, 2);
});

test('a write, a clash and a seen mark each reach subscribers within 500 ms', async (t) => {
  const a = device(t, null);
  const { view } = viewOf(t, a);
  const heard: SyncViewState[] = [];
  view.subscribe((s) => { heard.push(s); });
  const within = async (check: (s: SyncViewState) => boolean) => {
    const end = Date.now() + 600;
    while (!heard.length || !check(heard.at(-1)!)) { assert.ok(Date.now() < end, 'not heard in time'); await new Promise((resolve) => setTimeout(resolve, 10)); }
  };
  await a.write('c.html', 'one');
  await within((s) => s.pendingCount === 1);
  a.sync.keepAside('c.html', 'why', 'w');
  await within((s) => s.unseen === 1);
  view.markSeen([heard.at(-1)!.items[0].id]);
  await within((s) => s.unseen === 0);
  view.markUnseen(heard.at(-1)!.items[0].id);
  await within((s) => s.unseen === 1);
});

// Rule: the kept copy of an item is read from inside the local copy and nowhere else.
test('keptCopy reads the kept words and refuses a path outside the copy', async (t) => {
  const a = device(t, null);
  await a.write('c.html', 'one');
  a.sync.keepAside('c.html', 'why', 'kept words');
  const { view, logs } = viewOf(t, a);
  const [item] = view.snapshot().items;
  assert.deepEqual(await view.keptCopy(item.id), { path: item.keptPath, text: 'kept words' });
  assert.equal(await view.keptCopy('no such id'), null);
  const outside = path.join(a.root, '..', `${path.basename(a.root)}-secret.txt`);
  fs.writeFileSync(outside, 'secret');
  t.after(() => fs.rmSync(outside, { force: true }));
  fs.symlinkSync(outside, path.join(a.root, 'link.html'));
  const escapes = [`../${path.basename(outside)}`, outside, 'link.html'];
  fs.appendFileSync(path.join(a.root, '.neo-sync', 'clashes.jsonl'), escapes.map((kept, i) => JSON.stringify({ at: `203${i}`, path: 'e.html', kind: 'stale', kept })).join('\n') + '\n');
  for (const bad of view.snapshot().items.filter((i) => i.path === 'e.html')) assert.equal(await view.keptCopy(bad.id), null, bad.keptPath!);
  assert.equal(logs.length, 3);
  // seen, and past the 200 listed: a row drawn a moment ago can still show its copy
  const newer = Array.from({ length: 205 }, (_, i) => JSON.stringify({ at: new Date(Date.UTC(2040, 0, 1, 0, 0, i)).toISOString(), path: `p${i}.html`, kind: 'refused', code: 'x' }));
  fs.appendFileSync(path.join(a.root, '.neo-sync', 'clashes.jsonl'), newer.join('\n') + '\n');
  view.markSeen(view.snapshot().items.map((i) => i.id));
  assert.equal(view.snapshot().items.some((i) => i.id === item.id), false);
  assert.equal((await view.keptCopy(item.id))?.text, 'kept words');
  fs.rmSync(path.join(a.root, item.keptPath!));
  assert.equal(await view.keptCopy(item.id), null);
});

// Rule: what is only on this computer is one item, which is new again when the list changes, and is sent as that item lists it.
test('what stays here is an item with its counts and first names, and uploads as it was shown', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  for (const p of ['lore/Theirs.html', 'book-b/book.json']) assert.ok((await client.put(p, p.endsWith('.json') ? '{"id":"book-b"}' : 'theirs', { 'If-None-Match': '*' })).status < 300);
  const a = device(t, client.url);
  const { view } = viewOf(t, a);
  let heard = 0;
  view.subscribe(() => { heard += 1; });
  assert.deepEqual(view.snapshot().items, []);
  for (const p of ['book-a/book.json', 'book-a/chapters/c1.html', 'book-b/notes.html', 'lore/M1.html', 'lore/M2.html', 'lore/M3.html', 'lore/Theirs.html', '.neo/marks/lore/Theirs.html.json', '.neo/x.json', 'stray.txt']) await a.write(p, p.endsWith('.json') ? '{}' : p === 'lore/Theirs.html' ? 'theirs' : p);
  await a.sync.tick();
  const [item, ...others] = view.snapshot().items;
  assert.deepEqual([others, item.kind, item.path, item.at, item.seen, view.snapshot().unseen], [[], 'staying', '', '', false, 1]);
  assert.deepEqual(item.staying, {
    books: 1, notes: 3, files: 2, bookParts: 1, noteParts: 1,
    named: [{ path: 'book-a', part: false }, { path: 'book-b', part: true }, { path: 'lore/M1.html', part: false }, { path: 'lore/M2.html', part: false }, { path: 'lore/M3.html', part: false }], more: 3,
  });
  assert.deepEqual(view.staying(item.id)?.map((e) => e.path), ['book-a', 'book-b', 'lore/M1.html', 'lore/M2.html', 'lore/M3.html', 'lore/Theirs.html', 'stray.txt', '.neo'], 'every one can be read');
  view.markSeen([item.id]);
  assert.deepEqual([view.snapshot().unseen, view.snapshot().items[0].seen], [0, true]);
  // another list is another item, unseen, and the old one no longer sends anything
  await a.remove('lore/M3.html');
  const next = view.snapshot().items[0];
  assert.deepEqual([next.id === item.id, next.seen, next.staying?.notes], [false, false, 2]);
  assert.equal(await view.upload(item.id), false);
  assert.equal(view.staying(item.id), null);
  await a.sync.tick();
  assert.equal((await client.get('lore/M1.html')).status, 404);
  await new Promise((resolve) => setTimeout(resolve, 600));
  heard = 0;
  assert.equal(await view.upload(next.id), true);
  assert.deepEqual(view.snapshot().items, []);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.ok(heard > 0, 'subscribers hear it');
  await a.sync.tick();
  for (const p of ['lore/M1.html', 'book-a/chapters/c1.html', 'book-b/notes.html', '.neo/marks/lore/Theirs.html.json', 'stray.txt']) assert.equal((await client.get(p)).status, 200, p);
  assert.equal(await view.upload(next.id), false, 'a second press sends nothing');
});

test('a folder that cannot be read is why sync stopped, until the server is the reason', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  await client.put('lore/Theirs.html', 'theirs', { 'If-None-Match': '*' });
  const a = device(t, client.url);
  const { view } = viewOf(t, a);
  fs.mkdirSync(path.join(a.root, 'writing'));
  const list = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (...args: Parameters<typeof fs.readdirSync>) => { if (String(args[0]).endsWith('writing')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); return list(...args); });
  await a.sync.tick();
  assert.deepEqual([view.snapshot().online, view.snapshot().lastError?.kind, view.snapshot().waitsFor], [false, 'unreadable', 'writing']);
  t.mock.restoreAll();
  await a.sync.push();
  assert.deepEqual([view.snapshot().lastError?.kind, view.snapshot().waitsFor], ['unreadable', 'writing'], 'a send alone clears neither: the message keeps its folder');
  a.sync.setRemote(unreachable());
  await a.sync.tick();
  assert.equal(view.snapshot().lastError?.kind, 'network');
  t.mock.restoreAll();
  a.sync.setRemote(createRemote({ url: client.url, device: 'a' }));
  await a.sync.tick();
  assert.deepEqual([view.snapshot().online, view.snapshot().lastError, view.snapshot().waitsFor], [true, null, null]);
});

// Rule: an upload that says it failed has sent nothing, and the row is still there to ask again.
test('an upload whose start cannot be saved leaves what stays as it was', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  await client.put('lore/Theirs.html', 'theirs', { 'If-None-Match': '*' });
  const a = device(t, client.url);
  const { view } = viewOf(t, a);
  await a.write('lore/Mine.html', 'mine'); await a.sync.tick();
  const [{ id }] = view.snapshot().items;
  const move = fs.renameSync;
  t.mock.method(fs, 'renameSync', (...args: Parameters<typeof fs.renameSync>) => { if (String(args[1]).endsWith('state.json')) throw Object.assign(new Error('EBUSY: locked'), { code: 'EBUSY' }); return move(...args); });
  try { await assert.rejects(view.upload(id), /EBUSY/); } finally { t.mock.restoreAll(); }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a.root, '.neo-sync', 'stays.json'), 'utf8')), ['lore/Mine.html'], 'the second copy, for a state.json that is lost');
  await a.sync.tick();
  assert.deepEqual([view.snapshot().items[0]?.id, (await client.get('lore/Mine.html')).status], [id, 404]);
  assert.equal(await view.upload(id), true);
  await a.sync.tick();
  assert.equal((await client.get('lore/Mine.html')).status, 200);
});

// Rule: a file only here is in one row: Only on this computer when the server lists its folder, and off its folders when not.
for (const ignores of [false, true]) {
  test(`a file only here is in one row, by whether the server lists its folder${ignores ? ', in either case' : ''}`, async (t) => {
    const { client } = await startServer(t, tempHoard(t));
    await client.put('lore/Theirs.html', 'theirs', { 'If-None-Match': '*' });
    const server = lister(client.url, ['.neo/', 'lore/']);
    const a = device(t, null, { remote: server.remote('a') });
    if (ignores) foldCase(t, a.root);
    if (!ignores && ignoresCase(a.root)) return t.skip('the disk here ignores case');
    const { view } = viewOf(t, a);
    const mine = ignores ? 'Lore/Mine.html' : 'lore/Mine.html';
    for (const p of [mine, 'diary/Mine.html']) {
      fs.mkdirSync(path.dirname(path.join(a.root, p)), { recursive: true });
      fs.writeFileSync(path.join(a.root, p), 'mine');
    }
    await a.sync.tick(); await a.sync.tick();
    const rows = () => Object.fromEntries(view.snapshot().items.map((i) => [i.kind, i.paths ?? i.staying?.named.map((n) => n.path)]));
    assert.deepEqual(rows(), { 'not-served': ['diary/Mine.html'], staying: [mine] });
    await server.restart(['.neo/', 'lore/', 'diary/']);
    await a.sync.tick();
    assert.deepEqual(rows(), { staying: [mine, 'diary/Mine.html'].sort() }, 'a folder the server lists later');
    await server.restart(['.neo/']);
    await a.sync.tick(); await a.sync.tick(); // the first hears the list after its scan
    assert.deepEqual(rows(), { 'not-served': [mine, 'diary/Mine.html'].sort() }, 'and one it lists no longer');
  });
}

// Rule: the row to upload from is there however many rows there are, also once it is seen.
test('what stays keeps its row among more than 200 others', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  await client.put('lore/Theirs.html', 'theirs', { 'If-None-Match': '*' });
  const a = device(t, client.url);
  const { view } = viewOf(t, a);
  await a.write('lore/Mine.html', 'mine'); await a.sync.tick();
  const lines = Array.from({ length: 205 }, (_, i) => JSON.stringify({ at: new Date(Date.UTC(2030, 0, 1, 0, 0, i)).toISOString(), path: `p${i}.html`, kind: 'refused', code: 'x' }));
  fs.appendFileSync(path.join(a.root, '.neo-sync', 'clashes.jsonl'), lines.join('\n') + '\n');
  view.markSeen(view.snapshot().items.map((i) => i.id));
  const { items, unseen } = view.snapshot();
  assert.deepEqual([items.length, items.at(-1)?.kind, items.at(-1)?.seen, unseen], [201, 'staying', true, 0]);
});
