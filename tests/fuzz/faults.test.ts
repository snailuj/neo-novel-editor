// The fault wrapper: what reaches the server, and what the device hears, under each fault.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SyncOffline, type Remote } from '../../src/store/sync/remote.ts';
import { DeviceCrash, faultyRemote, newLink, newTally, orCrash } from './lib/faults.ts';
import { isRepeated } from './lib/world.ts';

function fake(reply: unknown = { ok: true, version: 'v2', seq: 7 }) {
  const calls: string[] = [];
  const answer = async (name: string) => { calls.push(name); return reply as never; };
  const real: Remote = {
    url: 'http://fake', state: () => answer('state'), changes: () => answer('changes'), get: () => answer('get'),
    put: () => answer('put'), remove: () => answer('remove'), op: () => answer('op'),
  };
  return { calls, real };
}

function wrapped(reply?: unknown) {
  const { calls, real } = fake(reply);
  const link = newLink();
  const tally = newTally();
  return { calls, link, tally, remote: faultyRemote(() => real, link, tally) };
}

const put = (remote: Remote) => remote.put('a.md', new Uint8Array([9]), null);

test('offline, no call is made', async () => {
  const { calls, link, remote } = wrapped();
  link.online = false;
  await assert.rejects(put(remote), SyncOffline);
  assert.deepEqual(calls, []);
});

test('drop-before skips the armed call only, and counts it', async () => {
  const { calls, link, tally, remote } = wrapped();
  link.fault = { kind: 'drop-before', after: 1 };
  await remote.changes(0);
  await assert.rejects(put(remote), SyncOffline);
  await remote.get('a.md');
  assert.deepEqual(calls, ['changes', 'get']);
  assert.equal(tally.dropBefore, 1);
});

test('drop-after and crash-after make the call and then lose the reply', async () => {
  const lost = wrapped();
  lost.link.fault = { kind: 'drop-after', after: 0 };
  await assert.rejects(put(lost.remote), SyncOffline);
  assert.deepEqual([lost.calls, lost.tally.dropAfter, lost.tally.crashAfter], [['put'], 1, 0]);

  const dead = wrapped();
  dead.link.fault = { kind: 'crash-after', after: 0 };
  await assert.rejects(put(dead.remote), DeviceCrash);
  assert.deepEqual([dead.calls, dead.tally.dropAfter, dead.tally.crashAfter], [['put'], 0, 1]);
});

test('a merged reply and a stale reply are counted, even when the reply is then lost', async () => {
  const merged = wrapped({ ok: true, version: 'v3', seq: 8, merged: true });
  merged.link.fault = { kind: 'drop-after', after: 0 };
  await assert.rejects(put(merged.remote), SyncOffline);
  assert.deepEqual([merged.tally.merged, merged.tally.stale], [1, 0]);

  const stale = wrapped({ ok: false, status: 412, code: 'stale', version: 'v9' });
  await put(stale.remote);
  await stale.remote.remove('a.md', 'v1');
  assert.deepEqual([stale.tally.merged, stale.tally.stale], [0, 2]);
});

test('a merged reply the device never hears is counted apart, however it was lost', async () => {
  for (const kind of ['drop-after', 'slow', 'crash-after'] as const) {
    const merged = wrapped({ ok: true, version: 'v3', seq: 8, merged: true });
    await put(merged.remote);
    assert.equal(merged.tally.lostMerged, 0, 'one that arrives');
    merged.link.fault = { kind, after: 0 };
    await assert.rejects(put(merged.remote));
    assert.equal(merged.tally.lostMerged, 1, kind);
    const plain = wrapped();
    plain.link.fault = { kind, after: 0 };
    await assert.rejects(put(plain.remote));
    assert.equal(plain.tally.lostMerged, 0, `${kind}: a reply that was not merged`);
  }
});

test('a real network failure is noted apart from an injected one', async () => {
  const { link, tally } = wrapped();
  const down: Remote = { ...fake().real, state: async () => { throw new SyncOffline('GET /v1/state: 500'); } };
  await assert.rejects(faultyRemote(() => down, link, tally).state(), SyncOffline);
  assert.deepEqual(tally.realOffline, ['GET /v1/state: 500']);
});

test('a pause holds the next put, before or after the server sees it, once', async () => {
  for (const phase of ['before', 'after'] as const) {
    const { calls, link, remote } = wrapped();
    let release!: () => void;
    let entered!: () => void;
    const paused = new Promise<void>((resolve) => { entered = resolve; });
    const held: string[] = [];
    link.pause = { phase, hit: (path) => { held.push(path); entered(); return new Promise<void>((resolve) => { release = resolve; }); } };
    let done = false;
    const first = put(remote).then(() => { done = true; });
    await paused;
    assert.deepEqual([calls, done], [phase === 'before' ? [] : ['put'], false], phase);
    release();
    await first;
    await put(remote);
    assert.deepEqual([calls, held], [['put', 'put'], ['a.md']], phase);
  }
});

test('a slow answer is applied and then given up on, and is not a real failure', async () => {
  const { calls, link, tally, remote } = wrapped();
  link.fault = { kind: 'slow', after: 0 };
  await assert.rejects(remote.op('marks.add', {}), SyncOffline);
  assert.deepEqual([calls, tally.slow, tally.realOffline], [['op'], 1, []]);
});

test('a fault aimed at ops lets other calls by', async () => {
  const { calls, link, tally, remote } = wrapped();
  link.fault = { kind: 'drop-before', after: 0, on: 'op' };
  await put(remote);
  await remote.changes(0);
  await assert.rejects(remote.op('marks.add', {}), SyncOffline);
  await remote.op('marks.add', {});
  assert.deepEqual([calls, tally.dropBefore], [['put', 'changes', 'op'], 1]);
});

test('an op is passed on with every argument it was given', async () => {
  const seen: unknown[][] = [];
  const real = { ...fake().real, op: async (...args: unknown[]) => { seen.push(args); return { ok: true as const, result: null, seq: 1 }; } };
  const op = faultyRemote(() => real, newLink(), newTally()).op as (...args: unknown[]) => Promise<unknown>;
  await op('marks.add', { a: 2 }, 'key-7');
  assert.deepEqual(seen, [['marks.add', { a: 2 }, 'key-7']]);
});

// Rule: a crashed device does nothing more, however its engine treats a call that throws.
test('after a crash the engine hears no answer, on that call or any later one', async () => {
  const link = newLink();
  let calls = 0;
  const server = { get: async () => { calls += 1; return null; } } as unknown as Remote;
  const remote = faultyRemote(() => server, link, newTally());
  link.fault = { kind: 'crash-after', after: 0 };
  let went = 0;
  const swallowing = async () => { try { await remote.get('a'); } catch { /* as an engine that logs and goes on */ } went += 1; };
  await assert.rejects(orCrash(link, swallowing), DeviceCrash);
  assert.equal(remote.isDead(), true);
  const later = await Promise.race([remote.get('b').then(() => 'answered'), new Promise((resolve) => { setTimeout(() => resolve('silent'), 20); })]);
  assert.deepEqual([went, later, calls], [0, 'silent', 1]);
});

const HTML = '<html><h1>429 Too Many Requests</h1></html>';

test('a refusal from between device and server is read as the client reads it, and the server hears nothing', async () => {
  const { calls, link, tally, remote } = wrapped();
  const meet = <T>(status: 401 | 403 | 408 | 429, body: string, on: 'put' | 'remove' | 'op', call: () => Promise<T>) => {
    link.fault = { kind: 'proxy', after: 0, on, answer: { status, body } };
    return call();
  };
  assert.deepEqual(await meet(403, HTML, 'put', () => put(remote)), { ok: false, status: 403, code: 'unknown' });
  // told to wait: that is about every call, and no answer to this one
  await assert.rejects(meet(429, HTML, 'put', () => put(remote)), { name: 'SyncOffline', message: /429/ });
  assert.deepEqual(await meet(401, '{"message":"sign in"}', 'remove', () => remote.remove('a.md', 'v1')), { ok: false, status: 401, code: 'unknown', message: 'sign in' });
  // an op is refused only in the library server's own words, which no 403 is
  await assert.rejects(meet(403, '{"code":"denied","message":"by policy"}', 'op', () => remote.op('marks.add', {})), { name: 'SyncOffline', message: /403/ });
  for (const name of ['get', 'changes', 'state'] as const) {
    link.fault = { kind: 'proxy', after: 0, answer: { status: 408, body: '' } };
    await assert.rejects(name === 'get' ? remote.get('a.md') : name === 'changes' ? remote.changes(0) : remote.state(), { name: 'SyncOffline', message: /408/ });
  }
  assert.deepEqual([calls, tally.proxied, tally.realOffline, tally.stale], [[], 7, [], 0]);
  await put(remote);
  assert.deepEqual(calls, ['put'], 'once: the next call reaches the server');
});

test('a fault aimed at puts lets other calls by', async () => {
  const { calls, link, tally, remote } = wrapped();
  link.fault = { kind: 'drop-after', after: 0, on: 'put' };
  await remote.changes(0);
  await remote.op('marks.add', {});
  await assert.rejects(put(remote), SyncOffline);
  assert.deepEqual([calls, tally.dropAfter], [['changes', 'op', 'put'], 1]);
});

test('a pause can be aimed at an op or a get, and then lets a put by', async () => {
  for (const on of ['op', 'get'] as const) {
    const { calls, link, remote } = wrapped();
    const held: string[] = [];
    link.pause = { on, phase: 'before', hit: async (label) => { held.push(label, ...calls); } };
    await put(remote);
    await remote.op('marks.add', {});
    await remote.get('b.md');
    assert.deepEqual(held, on === 'op' ? ['marks.add', 'put'] : ['b.md', 'put', 'op'], on);
    assert.equal(link.pause, null);
  }
});

test("one file's call fails as often as was asked, whatever else the device calls between, and then gets through", async () => {
  for (const [kind, reached] of [['drop-before', 0], ['drop-after', 3]] as const) {
    const { calls, link, remote } = wrapped();
    link.again = { kind, on: 'put', path: 'a.md', left: 3 };
    for (let n = 0; n < 3; n += 1) {
      await assert.rejects(put(remote), SyncOffline);
      await remote.get('a.md');
      await remote.put('b.md', new Uint8Array([9]), null);
    }
    assert.equal(calls.length - 6, reached, kind);
    assert.equal(link.again, null);
    await put(remote);
    assert.equal(calls.at(-1), 'put');
  }
});

test('a line about a lost call is looked for only from a file whose call was lost again and again', async () => {
  const { link, remote } = wrapped();
  const said = (p: string, why = 'the reply was lost') => `${p} could not be synced, so its edit waits for the next try: harness: ${why}`;
  assert.equal(isRepeated(link, said('a.md')), false, 'nothing has been struck');
  link.again = { kind: 'drop-after', on: 'put', path: 'a.md', left: 3 };
  await assert.rejects(put(remote), SyncOffline);
  assert.deepEqual([said('a.md'), said('b.md'), said('a.md', 'offline')].map((line) => isRepeated(link, line)), [true, false, false]);
});

// Rule: a file is refused when somebody answered no to it, and not when the call or its answer was lost, or the server asks for a newer send.
test('a put that is answered no is told of with its bytes, whoever answered, and no other is', async () => {
  const told = async (reply: unknown, arm: (link: ReturnType<typeof newLink>) => void = () => {}) => {
    const { link, remote } = wrapped(reply);
    const heard: string[] = [];
    link.refused = (p, bytes) => heard.push(`${p} ${bytes[0]}`);
    arm(link);
    await put(remote).catch((err) => assert.ok(err instanceof SyncOffline));
    return heard;
  };
  const refusal = { ok: false, status: 413, code: 'too_large' };
  const wall = (status: 503 | 413) => (link: ReturnType<typeof newLink>) => { link.wall = { path: 'a.md', answer: () => ({ status, body: HTML }) }; };
  for (const [reply, arm] of [[refusal, undefined], [undefined, wall(503)], [undefined, wall(413)]] as const) assert.deepEqual(await told(reply, arm), ['a.md 9']);
  const loses = (kind: 'drop-before' | 'drop-after') => (link: ReturnType<typeof newLink>) => { link.fault = { kind, after: 0 }; };
  for (const [reply, arm] of [[undefined, undefined], [{ ok: false, status: 412, code: 'stale', version: 'v9' }, undefined], [{ ok: false, status: 422, code: 'key_reused' }, undefined], [refusal, loses('drop-before')], [refusal, loses('drop-after')]] as const) assert.deepEqual(await told(reply, arm), []);
});
