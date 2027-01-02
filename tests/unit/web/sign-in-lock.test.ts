// Lock-Holds-Until-A-Check (src/web/sign-in-lock.ts): once the writer has locked the browser, nothing but a check
// passed after that opens it, whatever the server, another tab or a reload says.
import assert from 'node:assert/strict';
import test from 'node:test';
import { browser, count, HOUR, MINUTE, opened, settled, type Tab } from '../../support/sign-in-gate.ts';

type Browser = ReturnType<typeof browser>;
const OUT = 'POST /v1/sign-in/out';
const SECOND = 1000;
const MARK = 'neo-sign-in-lock';
/** Under a cover, and not about to open. */
const isCovered = ({ gate }: Tab) => assert.deepEqual([gate.now.at, gate.now.alone], ['covered', false]);

test('a press covers the page at once, its words stored first and a mark of the lock before them, and no wait for typing to end', async () => {
  const b = browser();
  const marks: boolean[] = [];
  const log: string[] = [];
  const { gate } = await opened(b, { leaving: () => { marks.push(b.held.has(MARK)); log.push('leaving'); }, changed: ({ at }) => { log.push(at); } });
  log.length = 0;
  gate.used(true);
  gate.lock();
  assert.deepEqual([gate.now, log, marks], [{ at: 'covered', problem: null, alone: false }, ['leaving', 'covered'], [true]]);
  gate.lock();
  await b.clock.pass(MINUTE);
  assert.deepEqual([log, count(b, OUT)], [['leaving', 'covered'], 1], 'and a press with nothing open does nothing');
});

test('a press while the cover waits for the typing to end does not wait either', async () => {
  const b = browser();
  const { gate } = await opened(b);
  gate.used(true);
  b.server.session = null;
  await Promise.race([gate.fetch('/v1/changes'), settled()]);
  assert.equal(gate.now.at, 'open', 'it waits');
  gate.lock();
  assert.equal(gate.now.at, 'covered');
});

test('the session is ended at the server when what waited has gone', async () => {
  const b = browser();
  let gone = () => {};
  const { gate } = await opened(b, { sending: () => new Promise<void>((resolve) => { gone = resolve; }) });
  gate.lock();
  await b.clock.pass(3 * SECOND);
  assert.deepEqual([b.server.alive(), count(b, OUT)], [true, 0]);
  gone();
  await settled();
  assert.deepEqual([b.server.alive(), count(b, OUT)], [false, 1]);
});

test('words that do not go in 5 seconds, or that cannot, keep no session alive', async () => {
  for (const sending of [() => new Promise<void>(() => {}), () => Promise.reject(new Error('no'))]) {
    const b = browser();
    const { gate } = await opened(b, { sending });
    gate.lock();
    await b.clock.pass(5 * SECOND);
    assert.deepEqual([b.server.alive(), count(b, OUT)], [false, 1]);
  }
});

test('a request the words need goes under the cover while they have their time, and after that waits for the check', async () => {
  const b = browser();
  const { gate } = await opened(b, { sending: () => new Promise<void>(() => {}) });
  gate.lock();
  assert.equal((await (await gate.fetch('/v1/ops/pages.write', { method: 'POST', body: '{}' })).json()).did, 'POST /v1/ops/pages.write');
  isCovered({ gate } as Tab);
  await b.clock.pass(5 * SECOND);
  const late = gate.fetch('/v1/ops/late', { method: 'POST', body: '{}' });
  await settled();
  assert.equal(count(b, 'POST /v1/ops/late'), 0);
  await gate.check();
  assert.equal((await late).status, 200);
});

test('a request turned away while the words have their time waits for the check, and is not sent over and over', async () => {
  const b = browser();
  const { gate } = await opened(b, { sending: () => new Promise<void>(() => {}) });
  gate.lock();
  b.server.session = null;
  const asked = gate.fetch('/v1/changes');
  await settled();
  assert.equal(count(b, 'GET /v1/changes'), 1);
  await gate.check();
  assert.equal((await asked).status, 200);
});

/** What may come to a locked page while the server still holds its session to be live. */
const COMES: Record<string, (b: Browser, me: Tab) => unknown> = {
  'a reload': async (b) => { const again = b.tab(); await again.gate.look(); return again; },
  'another tab opened': async (b) => { const other = b.tab({ alone: true }); await other.gate.look(); return other; },
  'coming back to the front': (_b, me) => { me.gate.woke(); },
  'a look of the page\'s own': (_b, me) => me.gate.look(),
  'another tab\'s word of a session': (b, me) => { b.held.set('neo-sign-in', JSON.stringify({ idle: b.clock.now() + HOUR, ends: b.clock.now() + HOUR, limit: HOUR })); me.gate.heard('neo-sign-in'); },
  'a check stopped': async (b, me) => { b.person.finger = 'stop'; await me.gate.check(); },
  'a check refused': async (b, me) => { b.server.refuses = true; await me.gate.check(); },
};

test('Lock-Holds-Until-A-Check: a server that still has the session opens no page of a locked browser, and a passed check opens them all', async () => {
  for (const [name, come] of Object.entries(COMES)) {
    for (const online of [true, false]) {
      const b = browser();
      const me = await opened(b);
      if (online) b.server.fetch = outless(b.server.fetch); else b.server.down = true;
      me.gate.lock();
      await settled();
      b.server.down = false;
      assert.equal(b.server.alive(), true, 'the case is one: the session lives');
      const tab = (await come(b, me) as Tab | undefined) ?? me;
      await settled();
      assert.equal(tab.gate.now.at, 'covered', `${name}, ${online ? 'online' : 'locked offline'}`);
      assert.equal(me.gate.now.at, 'covered');

      Object.assign(b.person, { finger: 'yes' });
      b.server.refuses = false;
      await tab.gate.check();
      await settled();
      assert.deepEqual([tab.gate.now.at, me.gate.now.at, b.held.has(MARK)], ['open', 'open', false], `the twin of ${name}`);
      const next = b.tab();
      await next.gate.look();
      assert.equal(next.gate.now.at, 'open', 'and a reload after it opens as ever');
    }
  }
});

/** A server that hears of no end, as where the page was closed before it could be asked for. */
const outless = (ask: typeof fetch) => (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input) === '/v1/sign-in/out') throw new TypeError('fetch failed');
  return ask(input, init);
}) as typeof fetch;

test('an answer to a look sent before the press does not uncover the page', async () => {
  const b = browser();
  const me = await opened(b);
  const looked = me.gate.look();
  me.gate.lock();
  await looked;
  isCovered(me);
});

test('a check begun before the press, in another page, does not open the browser locked since', async () => {
  const b = browser();
  const me = await opened(b);
  const other = b.tab();
  b.server.session = null;
  await other.gate.look();
  const checked = other.gate.check();
  b.server.signIn();
  me.gate.lock();
  await checked;
  await settled();
  isCovered(other);
  isCovered(me);
  await other.gate.check();
  await settled();
  assert.deepEqual([other.gate.now.at, me.gate.now.at], ['open', 'open'], 'the twin: one begun after it');
});

test('the other tabs are covered too, one asleep as soon as it wakes, and each stores what was typed in it', async () => {
  const b = browser();
  const me = await opened(b);
  const others = [await opened(b), await opened(b, { alone: true })];
  const asleep = await opened(b);
  asleep.asleep = true;
  for (const { gate } of others) gate.used(true);
  me.gate.lock();
  await settled();
  for (const { gate, log } of others) assert.deepEqual([gate.now.at, log], ['covered', ['leaving', 'covered']]);
  assert.equal(asleep.gate.now.at, 'open', 'it has not heard');
  asleep.gate.woke();
  assert.deepEqual([asleep.gate.now.at, asleep.log], ['covered', ['leaving', 'covered']]);
});

test('whichever page next finds the mark and a live session ends it, in its words\' time and no sooner', async () => {
  const b = browser();
  const me = await opened(b);
  b.server.down = true;
  me.gate.lock();
  await settled();
  b.server.down = false;
  b.server.seen.length = 0;
  await b.clock.pass(2 * SECOND);
  const next = b.tab();
  await next.gate.look();
  await settled();
  assert.deepEqual([b.server.alive(), count(b, OUT)], [true, 0], 'the words of the page that was locked may still be on their way');
  await b.clock.pass(3 * SECOND);
  assert.deepEqual([b.server.alive(), next.gate.now.at], [false, 'covered']);
});

test('locked with no connection, the page ends the session by itself once there is one', async () => {
  const b = browser();
  const me = await opened(b);
  b.server.down = true;
  me.gate.lock();
  await b.clock.pass(10 * SECOND);
  b.server.down = false;
  b.server.signIn();
  await b.clock.pass(MINUTE);
  assert.deepEqual([b.server.alive(), me.gate.now.at], [false, 'covered']);
});

test('unlocked while its words still have their time, the browser keeps its new session', async () => {
  for (const elsewhere of [false, true]) {
    const b = browser();
    const me = await opened(b, { sending: () => new Promise<void>(() => {}) });
    const other = await opened(b);
    me.gate.lock();
    await b.clock.pass(2 * SECOND);
    await (elsewhere ? other : me).gate.check();
    await b.clock.pass(20 * SECOND);
    assert.deepEqual([me.gate.now.at, other.gate.now.at, b.server.alive(), count(b, OUT)], ['open', 'open', true, 0]);
  }
});

test('a check pressed while the session is being ended waits for that, so that its own is not ended', async () => {
  const b = browser();
  let pass = () => {};
  const slow = new Promise<void>((resolve) => { pass = resolve; });
  const ask = b.server.fetch;
  b.server.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/v1/sign-in/out') await slow;
    return ask(input, init);
  }) as typeof fetch;
  const me = await opened(b);
  me.gate.lock();
  await settled();
  const checked = me.gate.check();
  await settled();
  assert.deepEqual([me.gate.now.at, b.person.asked], ['checking', 0]);
  pass();
  await checked;
  assert.deepEqual([me.gate.now.at, b.server.alive()], ['open', true]);
});

test('offline, the phone\'s own word opens the page it was given to and no other, and a server back asks for its own', async () => {
  const b = browser();
  b.held.set('neo-sign-in-key', JSON.stringify({ id: 'key-1' }));
  const me = await opened(b);
  const notes = await opened(b, { alone: true, holds: () => false });
  b.server.down = true;
  me.gate.lock();
  await settled();
  await notes.gate.look();
  await notes.gate.check();
  assert.deepEqual(notes.gate.now, { at: 'open', problem: null, alone: true });
  await me.gate.check();
  isCovered(me);
  notes.gate.woke();
  assert.equal(notes.gate.now.at, 'open', 'it was given after the lock');
  b.server.down = false;
  await b.clock.pass(MINUTE);
  notes.gate.woke();
  await b.clock.pass(10 * SECOND);
  assert.deepEqual([notes.gate.now, b.server.alive()], [{ at: 'covered', problem: 'back', alone: false }, false]);
  isCovered(me);
});

test('a second lock covers the page that the phone\'s word opened under the first', async () => {
  const b = browser();
  b.held.set('neo-sign-in-key', JSON.stringify({ id: 'key-1' }));
  const me = await opened(b);
  const notes = await opened(b, { alone: true });
  b.server.down = true;
  me.gate.lock();
  await settled();
  await notes.gate.look();
  await notes.gate.check();
  assert.equal(notes.gate.now.at, 'open');
  b.server.down = false;
  await b.clock.pass(SECOND);
  await me.gate.check();
  assert.equal(me.gate.now.at, 'open');
  notes.asleep = true;
  me.gate.lock();
  await settled();
  notes.gate.woke();
  assert.equal(notes.gate.now.at, 'covered');
});

test('a computer\'s own key has no check to pass, so no mark keeps it out', async () => {
  const b = browser();
  const ask = b.server.fetch;
  b.held.set(MARK, String(b.clock.now()));
  for (const kind of ['app', 'passkey']) {
    b.server.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (
      String(input) === '/v1/sign-in' ? Response.json({ added: true, signedIn: true, kind, idleLimitMs: 30 * MINUTE }) : ask(input, init)
    )) as typeof fetch;
    const { gate } = b.tab();
    await gate.look();
    assert.deepEqual([gate.now.at, gate.kind], [kind === 'app' ? 'open' : 'covered', kind]);
    gate.lock();
    assert.equal(gate.now.at, kind === 'app' ? 'open' : 'covered', 'nor does a press');
  }
});

test('a device taken off while its browser is locked is asked for a code, and adding it opens the browser', async () => {
  const b = browser();
  const me = await opened(b);
  me.gate.lock();
  await settled();
  Object.assign(b.server, { added: false, session: null });
  await me.gate.check();
  assert.equal(me.gate.now.at, 'not-added');
  await me.gate.add(b.server.code, 'Phone');
  assert.deepEqual([me.gate.now.at, b.held.has(MARK)], ['open', false]);
});

test('a browser full of kept words makes room for the mark, so a reload finds it', async () => {
  const b = browser();
  const store = {
    getItem: (key: string) => b.held.get(key) ?? null,
    setItem(key: string, value: string) {
      const size = [...b.held].reduce((sum, [name, was]) => (name === key ? sum : sum + name.length + was.length), key.length + value.length);
      if (size > 120) throw new DOMException('full', 'QuotaExceededError');
      b.held.set(key, value);
    },
    removeItem: (key: string) => { b.held.delete(key); },
  };
  const me = await opened(b, { storage: store });
  b.held.set('words', 'w'.repeat(115 - [...b.held].join('').replaceAll(',', '').length));
  b.server.fetch = outless(b.server.fetch);
  assert.throws(() => store.setItem(MARK, String(b.clock.now())), 'the case is one: there is no room');
  me.gate.lock();
  await settled();
  const next = b.tab({ storage: store });
  await next.gate.look();
  assert.deepEqual([next.gate.now.at, b.server.alive()], ['covered', true]);
});

test('a browser that keeps nothing still locks the page, and its session goes', async () => {
  const b = browser();
  const nothing = { getItem: () => null, setItem: () => { throw new Error('full'); }, removeItem: () => {} };
  const me = await opened(b, { storage: nothing });
  me.gate.lock();
  await me.gate.look();
  await settled();
  assert.deepEqual([me.gate.now.at, b.server.alive()], ['covered', false]);
  await me.gate.check();
  assert.equal(me.gate.now.at, 'open');
  await me.gate.look();
  assert.equal(me.gate.now.at, 'open', 'and is over after the check');
});
