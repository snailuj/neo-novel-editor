// Rules for the page's sign-in (the table in src/web/sign-in-gate.ts): what is covered comes back only by a passed
// check, a check falls due by the clock the server keeps, and a request turned away is sent again once and no more.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createGate, type Gate, type GateOptions, type Passkeys } from '../../../src/web/sign-in-gate.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Time that moves when told to, with the timers of every tab in it. */
function time() {
  let now = Date.UTC(2027, 0, 4, 9);
  let timers: { at: number; act(): void }[] = [];
  return {
    now: () => now,
    later(act: () => void, ms: number) {
      const timer = { at: now + ms, act };
      timers.push(timer);
      return () => { timers = timers.filter((one) => one !== timer); };
    },
    /** `asleep`: no timer runs, as on a phone with its screen off. */
    async pass(ms: number, { asleep = false } = {}) {
      const end = now + ms;
      for (;;) {
        const next = asleep ? undefined : timers.filter((one) => one.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((one) => one !== next);
        now = Math.max(now, next.at);
        next.act();
        await settled();
      }
      now = end;
      await settled();
    },
  };
}
const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => { setImmediate(resolve); }); };

/** The server's side of the contract, for one library and the browser that asks it. */
function fakeServer(clock: ReturnType<typeof time>) {
  const server = {
    code: 'ABCDE-FGHJK', down: false, added: false, session: null as { used: number; since: number } | null,
    seen: [] as string[], ceremonies: new Set<string>(), made: 0,
    /** What a check is answered with: null lets it in. */
    refuses: false,
    alive() {
      const { session } = server;
      if (session && (clock.now() >= session.used + 30 * MINUTE || clock.now() >= session.since + 12 * HOUR)) server.session = null;
      return server.session !== null;
    },
    signIn() { server.session = { used: clock.now(), since: clock.now() }; },
    fetch: (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const route = `${init.method ?? 'GET'} ${new URL(String(input), 'https://host.example.ts.net').pathname}`;
      init.signal?.throwIfAborted();
      server.seen.push(route);
      await new Promise((resolve) => { setImmediate(resolve); });
      if (server.down) throw new TypeError('fetch failed');
      return answer(route, init.body ? JSON.parse(String(init.body)) as Record<string, any> : {});
    }) as typeof fetch,
  };
  const standing = () => {
    const alive = server.alive();
    return Response.json({
      added: server.added, signedIn: alive, kind: 'passkey', idleLimitMs: 30 * MINUTE, ...(server.added ? { name: 'Phone' } : {}),
      ...(alive ? { idleMs: server.session!.used + 30 * MINUTE - clock.now(), leftMs: server.session!.since + 12 * HOUR - clock.now() } : {}),
    });
  };
  const ceremony = (options: object) => {
    const id = `c${++server.made}`;
    server.ceremonies.add(id);
    return Response.json({ ceremony: id, options });
  };
  const no = (status: number, code: string) => Response.json({ code, message: 'no' }, { status });
  function answer(route: string, body: Record<string, any>): Response {
    const routes: Record<string, () => Response> = {
      'GET /v1/sign-in': standing,
      'POST /v1/sign-in/add/options': () => (body.code === server.code ? ceremony({ user: { name: body.name } }) : no(403, 'bad_code')),
      'POST /v1/sign-in/add': () => {
        if (!server.ceremonies.delete(body.ceremony)) return no(403, 'bad_code');
        server.code = '';
        server.added = true;
        server.signIn();
        return standing();
      },
      'POST /v1/sign-in/check/options': () => (server.added ? ceremony({ challenge: 'c', allowCredentials: [{ id: 'key-1', type: 'public-key', transports: ['internal'] }] }) : no(401, 'not_added')),
      'POST /v1/sign-in/check': () => {
        if (!server.ceremonies.delete(body.ceremony) || server.refuses) return no(403, 'check_failed');
        server.signIn();
        return standing();
      },
      'POST /v1/sign-in/used': () => {
        if (!server.alive()) return no(401, 'sign_in');
        server.session!.used = clock.now();
        return new Response(null, { status: 204 });
      },
    };
    if (routes[route]) return routes[route]();
    return server.alive() ? Response.json({ did: route }) : no(401, server.added ? 'sign_in' : 'not_added');
  }
  return server;
}

/** A browser: what its tabs share. */
function browser(clock = time()) {
  const server = fakeServer(clock);
  const held = new Map<string, string>();
  const tabs: { gate: Gate; log: string[] }[] = [];
  const person = { finger: 'yes' as 'yes' | 'stop' | 'unproven', asked: 0, alone: 0 };
  const press = async () => {
    person.asked++;
    await new Promise((resolve) => { setImmediate(resolve); });
    if (person.finger === 'stop') throw Object.assign(new Error('not allowed'), { name: 'NotAllowedError' });
    return { id: 'key-1' };
  };
  const passkeys: Passkeys = {
    missing: () => null,
    add: async () => ({ answer: await press(), key: { id: 'key-1', transports: ['internal'] } }),
    check: press,
    async alone() { person.alone++; await press(); person.asked--; return person.finger === 'yes'; },
  };
  function tab(more: Partial<GateOptions> = {}) {
    const log: string[] = [];
    const me: { gate: Gate; log: string[] } = { log, gate: null as unknown as Gate };
    const storage = {
      getItem: (key: string) => held.get(key) ?? null,
      setItem(key: string, value: string) {
        held.set(key, value);
        for (const other of tabs) if (other !== me) setImmediate(() => { other.gate.heard(key); });
      },
    };
    me.gate = createGate({
      fetch: server.fetch, passkeys, storage, alone: false, holds: () => true, clock: clock.now, later: clock.later,
      leaving: () => { log.push('leaving'); }, changed: ({ at, problem }) => { log.push(problem ? `${at} ${problem}` : at); }, opened: () => { log.push('opened'); }, ...more,
    });
    tabs.push(me);
    return me;
  }
  return { clock, server, person, tab, held };
}

/** A tab that is open, and nothing said of it yet. */
async function opened(b: ReturnType<typeof browser>, more: Partial<GateOptions> = {}) {
  b.server.added = true;
  b.server.signIn();
  const me = b.tab(more);
  await me.gate.look();
  assert.equal(me.gate.now.at, 'open');
  me.log.length = b.server.seen.length = 0;
  return me;
}
const count = (b: ReturnType<typeof browser>, route: string) => b.server.seen.filter((one) => one === route).length;

test('a device is added with its code and a fingerprint, and neither a wrong code nor a finger taken away spends anything', async () => {
  const b = browser();
  const { gate, log } = b.tab();
  await gate.look();
  assert.equal(gate.now.at, 'not-added');
  await gate.add('WRONG-CODES', 'Phone');
  assert.deepEqual([gate.now.at, gate.now.problem], ['not-added', 'bad-code']);
  b.person.finger = 'stop';
  await gate.add('ABCDE-FGHJK', 'Phone');
  assert.deepEqual([gate.now.at, gate.now.problem], ['not-added', 'stopped']);
  b.person.finger = 'yes';
  await gate.add('ABCDE-FGHJK', 'Phone');
  assert.deepEqual([gate.now.at, gate.now.problem], ['open', null]);
  assert.deepEqual(log, ['not-added', 'adding', 'not-added bad-code', 'adding', 'not-added stopped', 'adding', 'open', 'opened']);
});

test('the code goes as the computer shows it, however it was typed', async () => {
  for (const typed of ['abcde-fghjk', ' ABCDE FGHJK ', 'abcdefghjk']) {
    const b = browser();
    const { gate } = b.tab();
    await gate.look();
    await gate.add(typed, 'Phone');
    assert.equal(gate.now.at, 'open', typed);
  }
});

test('a check that is stopped, refused or not answered leaves the page covered with the same button, which then works', async () => {
  const b = browser();
  b.server.added = true;
  const { gate } = b.tab();
  await gate.look();
  assert.deepEqual(gate.now, { at: 'covered', problem: null, alone: false });
  const tries: [set: () => void, problem: string][] = [
    [() => { b.person.finger = 'stop'; }, 'stopped'], [() => { b.server.refuses = true; }, 'refused'], [() => { b.server.down = true; }, 'no-answer'],
  ];
  for (const [set, problem] of tries) {
    set();
    await gate.check();
    assert.deepEqual([gate.now.at, gate.now.problem], ['covered', problem]);
    Object.assign(b.person, { finger: 'yes' });
    Object.assign(b.server, { refuses: false, down: false });
  }
  await gate.check();
  assert.equal(gate.now.at, 'open');
});

test('the phone\'s prompt going away brings the page back to the front, and what went wrong is still there to read', async () => {
  for (const added of [true, false]) {
    const b = browser();
    b.server.added = added;
    b.person.finger = 'stop';
    const { gate } = b.tab();
    await gate.look();
    await (added ? gate.check() : gate.add(b.server.code, 'Phone'));
    gate.woke();
    await settled();
    assert.deepEqual([gate.now.at, gate.now.problem], [added ? 'covered' : 'not-added', 'stopped']);
  }
});

test('a second press while a fingerprint is asked for asks for no other', async () => {
  const b = browser();
  b.server.added = true;
  const { gate } = b.tab();
  await gate.look();
  await Promise.all([gate.check(), gate.check(), gate.check()]);
  assert.deepEqual([gate.now.at, b.person.asked, count(b, 'POST /v1/sign-in/check')], ['open', 1, 1]);
  await gate.check();
  assert.equal(b.person.asked, 1, 'and an open page asks for none');
});

test('left alone for 30 minutes the page is covered, its words saved first, and what it asks by itself does not count as use', async () => {
  const b = browser();
  const { gate, log } = await opened(b);
  for (let i = 0; i < 29; i++) { await b.clock.pass(MINUTE); await gate.fetch('/v1/changes'); }
  assert.deepEqual([gate.now.at, log], ['open', []]);
  await b.clock.pass(MINUTE);
  assert.deepEqual([gate.now, log], [{ at: 'covered', problem: null, alone: false }, ['leaving', 'covered']]);
  assert.equal(count(b, 'POST /v1/sign-in/used'), 0);
  assert.equal(b.server.alive(), false, 'a reload finds no session either');
});

test('use keeps it open, is told at most once a minute, and not past 12 hours', async () => {
  const b = browser();
  const { gate, log } = await opened(b);
  for (let i = 0; i < 40; i++) { gate.used(); await b.clock.pass(20_000); gate.used(); await b.clock.pass(10_000); }
  const told = count(b, 'POST /v1/sign-in/used');
  assert.ok(told >= 19 && told <= 20, `${told} in 20 minutes`);
  for (let i = 0; i < 12 * 6; i++) { gate.used(); await b.clock.pass(10 * MINUTE); }
  assert.deepEqual([gate.now.at, log.at(0)], ['covered', 'leaving']);
  assert.ok(b.clock.now() > 0 && !b.server.alive());
});

test('a touch after a sleep past the time covers the page and is no use of it', async () => {
  const b = browser();
  const { gate } = await opened(b);
  await b.clock.pass(31 * MINUTE, { asleep: true });
  assert.equal(gate.now.at, 'open', 'nothing has run yet');
  gate.used();
  assert.equal(gate.now.at, 'covered');
  await settled();
  assert.equal(count(b, 'POST /v1/sign-in/used'), 0);
  const other = browser();
  const woken = await opened(other);
  await other.clock.pass(31 * MINUTE, { asleep: true });
  woken.gate.woke();
  assert.equal(woken.gate.now.at, 'covered', 'and so does coming back to it');
});

/** A page typed in as its session ends, and what it has asked for that the server turned away. */
async function typedIn(b: ReturnType<typeof browser>, more: Partial<GateOptions> = {}) {
  const me = await opened(b, more);
  me.gate.used(true);
  b.server.session = null;
  const asked = me.gate.fetch('/v1/changes');
  await settled();
  return { ...me, asked };
}

test('a check that falls due while the writer types waits for a second with no key, however long that takes to come', async () => {
  for (const keys of [6, 200, 2000]) {
    const b = browser();
    const { gate, log, asked } = await typedIn(b);
    for (let key = 0; key < keys; key++) {
      await b.clock.pass(300);
      gate.used(true);
      assert.equal(gate.now.at, 'open', `after ${key + 1} keys`);
    }
    await b.clock.pass(900);
    assert.equal(gate.now.at, 'open');
    await b.clock.pass(100);
    assert.deepEqual([gate.now.at, log, count(b, 'GET /v1/changes')], ['covered', ['leaving', 'covered'], 1]);
    await gate.check();
    assert.equal((await asked).status, 200);
  }
});

test('put out of sight, a page whose check is due is covered at once, and one with none due is not', async () => {
  const b = browser();
  const { gate, log } = await typedIn(b);
  gate.left();
  assert.deepEqual([gate.now.at, log], ['covered', ['leaving', 'covered']]);
  await b.clock.pass(5_000);
  assert.deepEqual(log, ['leaving', 'covered'], 'and once');
  await gate.check();
  gate.used(true);
  gate.left();
  assert.equal(gate.now.at, 'open');
  b.server.session = null;
  await gate.look();
  assert.equal(gate.now.at, 'covered', 'nobody types in a page out of sight');
});

test('a check passed in another tab while the writer still types calls the cover off, and what waited goes', async () => {
  const b = browser();
  let late = () => {};
  const slow = new Promise<void>((resolve) => { late = resolve; });
  const { gate, log, asked } = await typedIn(b, {
    fetch: async (input, init) => {
      const res = await b.server.fetch(input, init);
      if (input === '/v1/changes' && res.status === 401) await slow;
      return res;
    },
  });
  await gate.look();
  const after = gate.fetch('/v1/notes');
  const other = b.tab();
  await other.gate.look();
  await other.gate.check();
  assert.equal(other.gate.now.at, 'open');
  await settled();
  for (let key = 0; key < 20; key++) { await b.clock.pass(300); gate.used(true); }
  late(); // the answer to what was asked before the check
  await b.clock.pass(5_000);
  assert.deepEqual([gate.now.at, log], ['open', []]);
  for (const one of [asked, after]) assert.equal((await Promise.race([one, settled()]))?.status, 200);

  b.server.session = null;
  await gate.look();
  assert.equal(gate.now.at, 'covered', 'and the next end covers it as ever');
});

test('a page nobody types in is covered the moment it is turned away', async () => {
  const b = browser();
  const { gate } = await opened(b);
  gate.used();
  b.server.session = null;
  await Promise.race([gate.fetch('/v1/changes'), settled()]);
  assert.equal(gate.now.at, 'covered');
});

test('a server back with the session it had opens the page with no fingerprint', async () => {
  const b = browser();
  Object.assign(b.server, { added: true, down: true });
  b.server.signIn();
  const { gate } = b.tab();
  await gate.look();
  b.server.down = false;
  await gate.check();
  assert.deepEqual([gate.now.at, b.person.asked], ['open', 0]);
});

test('a look at an open page that may stay open changes nothing, and one that may not covers it', async () => {
  const b = browser();
  const { gate, log } = await opened(b);
  await gate.look();
  assert.deepEqual([gate.now.at, log], ['open', []]);
  b.server.session = null;
  await gate.look();
  await settled();
  assert.deepEqual([gate.now.at, log], ['covered', ['leaving', 'covered']]);
});

test('requests turned away wait under the cover and go once after the check; those that are not to wait are answered', async () => {
  const b = browser();
  const { gate, log } = await opened(b, { holds: (method) => method !== 'PUT' });
  b.server.session = null; // the server was started again
  const asked = [gate.fetch('/v1/changes'), gate.fetch('/v1/ops/pages.read', { method: 'POST', body: '{}' })];
  const saved = await gate.fetch('/v1/files/a.html', { method: 'PUT', body: '{}' });
  assert.deepEqual([saved.status, await saved.json()], [401, { code: 'sign_in', message: 'no' }]);
  await settled();
  assert.deepEqual([gate.now.at, log], ['covered', ['leaving', 'covered']]);
  await gate.check();
  assert.deepEqual(await Promise.all(asked.map(async (one) => (await (await one).json()).did)), ['GET /v1/changes', 'POST /v1/ops/pages.read']);
  assert.deepEqual([count(b, 'GET /v1/changes'), count(b, 'POST /v1/ops/pages.read'), count(b, 'PUT /v1/files/a.html')], [2, 2, 1]);
});

test('an answer from before a check does not cover the page after it, and another\'s 401 never does', async () => {
  const b = browser();
  let late: ((res: Response) => void) | null = null;
  const { gate } = await opened(b, {
    fetch: ((input, init) => (String(input) === '/v1/late' && !late ? new Promise((resolve) => { late = resolve; }) : b.server.fetch(input, init))) as typeof fetch,
  });
  const asked = gate.fetch('/v1/late');
  await b.clock.pass(30 * MINUTE);
  await gate.check();
  late!(Response.json({ code: 'sign_in' }, { status: 401 }));
  assert.equal((await (await asked).json()).did, 'GET /v1/late');
  assert.equal(gate.now.at, 'open');
});

test('a 401 that is not this server\'s own is passed on, and covers nothing', async () => {
  const b = browser();
  const { gate } = await opened(b, {
    fetch: ((input, init) => (String(input) === '/v1/changes' ? Promise.resolve(new Response('<h1>Proxy</h1>', { status: 401 })) : b.server.fetch(input, init))) as typeof fetch,
  });
  const res = await gate.fetch('/v1/changes');
  assert.deepEqual([res.status, await res.text(), gate.now.at], [401, '<h1>Proxy</h1>', 'open']);
});

test('what waited longer than it gives an answer still goes, and what its caller called off does not', async () => {
  const b = browser();
  const { gate } = await opened(b);
  b.server.session = null;
  const callOff = new AbortController();
  const kept = gate.fetch('/v1/changes', { signal: AbortSignal.timeout(20) });
  const dropped = gate.fetch('/v1/other', { signal: callOff.signal }).catch((err: Error) => err.name);
  await settled();
  await new Promise((resolve) => { setTimeout(resolve, 40); });
  callOff.abort();
  await gate.check();
  assert.equal((await kept).status, 200);
  assert.equal(await dropped, 'AbortError');
  assert.equal(count(b, 'GET /v1/other'), 1);
});

test('two tabs are one browser: use in one keeps the other, and a check or an end in one is the other\'s', async () => {
  const b = browser();
  const one = await opened(b);
  const two = await opened(b);
  for (let i = 0; i < 4; i++) { one.gate.used(); await b.clock.pass(10 * MINUTE); }
  assert.deepEqual([one.gate.now.at, two.gate.now.at], ['open', 'open']);
  b.server.session = null;
  await Promise.race([one.gate.fetch('/v1/changes'), settled()]);
  assert.deepEqual([one.gate.now.at, two.gate.now.at, two.log], ['covered', 'covered', ['leaving', 'covered']]);
  await two.gate.check();
  await settled();
  assert.deepEqual([one.gate.now.at, two.gate.now.at, b.person.asked], ['open', 'open', 1]);
});

test('with no answer the page stays covered and says so, and the server\'s return opens it only where a check was passed', async () => {
  const b = browser();
  Object.assign(b.server, { added: true, down: true });
  const { gate } = b.tab();
  await gate.look();
  assert.deepEqual([gate.now.at, gate.now.problem], ['covered', 'no-answer']);
  b.server.down = false;
  gate.woke();
  await settled();
  assert.deepEqual([gate.now.at, gate.now.problem], ['covered', null]);
  b.server.signIn(); // in another tab of an older page, which tells nobody
  gate.woke();
  await settled();
  assert.equal(gate.now.at, 'open');
});

test('offline, kept copies open on the phone\'s own word, and a server that answers again asks for its own', async () => {
  const b = browser();
  const first = await opened(b, { alone: true, holds: () => false });
  await b.clock.pass(30 * MINUTE);
  await first.gate.check(); // it learns which key is this device's
  await b.clock.pass(HOUR);
  b.server.down = true;
  const { gate, log } = b.tab({ alone: true, holds: () => false });
  await gate.look();
  assert.deepEqual(gate.now, { at: 'covered', problem: null, alone: true });
  b.person.finger = 'stop';
  await gate.check();
  assert.deepEqual([gate.now.at, gate.now.problem, b.person.alone], ['covered', 'stopped', 1]);
  b.person.finger = 'unproven';
  await gate.check();
  assert.deepEqual([gate.now.at, gate.now.problem], ['covered', 'refused'], 'a passkey that did not ask for the person');
  b.person.finger = 'yes';
  await gate.check();
  assert.deepEqual([gate.now.at, gate.now.alone, log.at(-1)], ['open', true, 'opened']);
  gate.used();
  await b.clock.pass(20 * MINUTE);
  gate.used();
  await b.clock.pass(20 * MINUTE);
  assert.equal(gate.now.at, 'open', 'use counts here too');
  b.server.down = false;
  assert.equal((await gate.fetch('/v1/changes')).status, 401);
  await settled();
  assert.deepEqual([gate.now.at, gate.now.problem], ['covered', 'back']);
  await gate.check();
  assert.deepEqual(gate.now, { at: 'open', problem: null, alone: false });
});

test('a page the phone alone opened asks the server as soon as it can: with a session there it goes on, and without one it is covered', async () => {
  for (const session of [true, false]) {
    const b = browser();
    const first = await opened(b, { alone: true });
    await b.clock.pass(30 * MINUTE);
    await first.gate.check();
    b.server.down = true;
    const { gate, log } = b.tab({ alone: true });
    await gate.look();
    await gate.check();
    b.server.down = false;
    if (!session) b.server.session = null;
    log.length = 0;
    gate.woke();
    await settled();
    assert.deepEqual([gate.now, log], session ? [{ at: 'open', problem: null, alone: false }, ['open']] : [{ at: 'covered', problem: 'back', alone: false }, ['leaving', 'covered back']]);
  }
});

test('offline with no key known, or on a page that keeps nothing here, the phone\'s own word is not asked for', async () => {
  for (const alone of [true, false]) {
    const b = browser();
    if (!alone) b.held.set('neo-sign-in-key', JSON.stringify({ id: 'key-1' }));
    Object.assign(b.server, { added: true, down: true });
    const { gate } = b.tab({ alone });
    await gate.look();
    await gate.check();
    assert.deepEqual([gate.now.at, gate.now.problem, b.person.alone], ['covered', 'no-answer', 0]);
  }
});

test('where there can be no passkey the page says which it is, the address or the browser', async () => {
  for (const why of ['address', 'browser'] as const) {
    const b = browser();
    const { gate } = b.tab({ passkeys: { missing: () => why, add: () => assert.fail(), check: () => assert.fail(), alone: () => assert.fail() } });
    await gate.look();
    assert.deepEqual([gate.now.at, gate.now.problem], ['no-passkeys', why]);
    b.server.added = true;
    await gate.look();
    await gate.check();
    assert.equal(b.person.asked, 0);
  }
});

test('a computer\'s own key needs no passkey and no check, however long the page is open', async () => {
  const { server, tab, clock, person } = browser();
  const answer = server.fetch;
  server.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/v1/sign-in') return Response.json({ added: true, signedIn: true, kind: 'app', name: 'Desk', idleLimitMs: 30 * MINUTE });
    if (String(input) === '/v1/sign-in/used') return new Response(null, { status: 204 });
    return answer(input, init);
  }) as typeof fetch;
  for (const missing of [null, 'address'] as const) {
    const { gate } = tab({ passkeys: { missing: () => missing } as unknown as Passkeys });
    await gate.look();
    assert.equal(gate.now.at, 'open');
    gate.used();
    await clock.pass(60 * 24 * HOUR);
    gate.woke();
    await settled();
    assert.equal(gate.now.at, 'open');
  }
  assert.equal(person.asked, 0);
});

test('a limit longer than a timer can count is kept, not taken for none', async () => {
  const { server, tab, clock } = browser();
  const answer = server.fetch;
  const DAYS = 24 * HOUR;
  server.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (
    String(input) === '/v1/sign-in' ? Response.json({ added: true, signedIn: true, kind: 'passkey', idleMs: 40 * DAYS, leftMs: 50 * DAYS, idleLimitMs: 40 * DAYS }) : answer(input, init)
  )) as typeof fetch;
  const waits: number[] = [];
  const { gate } = tab({ later: (act, ms) => { waits.push(ms); return clock.later(act, ms); } });
  await gate.look();
  await clock.pass(39 * DAYS);
  assert.equal(gate.now.at, 'open');
  await clock.pass(2 * DAYS);
  assert.equal(gate.now.at, 'covered');
  assert.ok(Math.max(...waits) < 2 ** 31, 'a browser runs a longer one at once');
});

test('a press with still no answer says so again, also where there could be no passkey, and the next answer is heard', async () => {
  const b = browser();
  b.server.down = true;
  const { gate } = b.tab({ passkeys: { missing: () => 'address' } as unknown as Passkeys });
  await gate.look();
  assert.deepEqual([gate.now.at, gate.now.problem], ['covered', 'no-answer']);
  b.server.seen.length = 0;
  await gate.check();
  assert.deepEqual([gate.now.at, gate.now.problem, b.server.seen], ['covered', 'no-answer', ['GET /v1/sign-in']]);
  b.server.down = false;
  await gate.check();
  assert.deepEqual([gate.now.at, gate.now.problem], ['no-passkeys', 'address']);
});

test('a device taken off the list is asked for a code, on its next request or its next check', async () => {
  const asks: ((gate: Gate, b: ReturnType<typeof browser>) => Promise<unknown>)[] = [
    (gate) => Promise.race([gate.fetch('/v1/changes'), settled()]),
    async (gate, b) => { await b.clock.pass(30 * MINUTE); await gate.check(); },
  ];
  for (const ask of asks) {
    const b = browser();
    const { gate } = await opened(b);
    Object.assign(b.server, { added: false, session: null });
    await ask(gate, b);
    await settled();
    assert.equal(gate.now.at, 'not-added');
    assert.equal(b.held.get('neo-sign-in-key'), 'null', 'and the phone\'s own word opens nothing any more');
  }
});
