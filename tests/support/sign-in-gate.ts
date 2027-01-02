// A browser and its library server as src/web/sign-in-gate.ts meets them: tabs that share a storage, a clock that moves
// when told to, and the server's side of the sign-in.
import assert from 'node:assert/strict';
import { createGate, type Gate, type GateOptions, type Passkeys } from '../../src/web/sign-in-gate.ts';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/** Time that moves when told to, with the timers of every tab in it. */
export function time() {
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
export const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => { setImmediate(resolve); }); };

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
      'POST /v1/sign-in/out': () => {
        server.session = null;
        return new Response(null, { status: 204 });
      },
    };
    if (routes[route]) return routes[route]();
    return server.alive() ? Response.json({ did: route }) : no(401, server.added ? 'sign_in' : 'not_added');
  }
  return server;
}

/** `asleep`: put away by the phone, so it hears nothing of the others. */
export interface Tab { gate: Gate; log: string[]; asleep: boolean }

/** A browser: what its tabs share. */
export function browser(clock = time()) {
  const server = fakeServer(clock);
  const held = new Map<string, string>();
  const tabs: Tab[] = [];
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
    const me: Tab = { log, gate: null as unknown as Gate, asleep: false };
    const tell = (key: string) => { for (const other of tabs) if (other !== me && !other.asleep) setImmediate(() => { other.gate.heard(key); }); };
    const storage = {
      getItem: (key: string) => held.get(key) ?? null,
      setItem(key: string, value: string) {
        held.set(key, value);
        tell(key);
      },
      removeItem(key: string) {
        if (held.delete(key)) tell(key);
      },
    };
    me.gate = createGate({
      fetch: (input, init) => server.fetch(input, init), passkeys, storage, alone: false, holds: () => true, clock: clock.now, later: clock.later,
      leaving: () => { log.push('leaving'); }, changed: ({ at, problem }) => { log.push(problem ? `${at} ${problem}` : at); }, opened: () => { log.push('opened'); }, ...more,
    });
    tabs.push(me);
    return me;
  }
  return { clock, server, person, tab, held };
}

/** A tab that is open, and nothing said of it yet. */
export async function opened(b: ReturnType<typeof browser>, more: Partial<GateOptions> = {}) {
  b.server.added = true;
  b.server.signIn();
  const me = b.tab(more);
  await me.gate.look();
  assert.equal(me.gate.now.at, 'open');
  me.log.length = b.server.seen.length = 0;
  return me;
}
export const count = (b: ReturnType<typeof browser>, route: string) => b.server.seen.filter((one) => one === route).length;
