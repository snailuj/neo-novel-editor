// A Remote that fails on command: offline, one lost request or reply, an answer too slow for the
// client, a device crash just after a call, a refusal from something between the two, and a
// pause around a put so a local write can land while it is in flight.
import { createRemote, SyncOffline, type Remote } from '../../../src/store/sync/remote.ts';

export class DeviceCrash extends Error {
  /** The answer the device died before hearing was a refusal. */
  readonly refused: boolean;
  constructor(refused = false) { super('harness: the device crashed'); this.name = 'DeviceCrash'; this.refused = refused; }
}

export type FaultKind = 'drop-before' | 'drop-after' | 'slow' | 'crash-after' | 'proxy';
/** The calls a fault can be aimed at. */
export type CallName = 'state' | 'changes' | 'get' | 'put' | 'remove' | 'op';

/** An answer made between device and server: a proxy's own, so its body is not the API's. A 200 is a page of its own. */
export interface Answer { status: 200 | 401 | 403 | 408 | 412 | 413 | 429 | 500 | 502 | 503; body: string }

export const STATUSES = [401, 403, 408, 429] as const;
/** Bodies a proxy, a captive portal or a tunnel sends: a page, its own JSON, or nothing. */
export const BODIES = ['<html><body><h1>Refused</h1></body></html>', '{"message":"sign in again"}', '{"code":"proxy_denied","message":"by policy"}', ''] as const;

export interface Link {
  online: boolean;
  /** Strikes the call that comes `after` further calls, once; with `on` or `path`, only calls of that name or about that file count. */
  fault: { kind: FaultKind; after: number; on?: CallName; path?: string; answer?: Answer; cut?: true } | null;
  /** One file's call that fails time after time, however many ticks that takes: `left` more times. */
  again: { kind: 'drop-before' | 'drop-after'; on: CallName; path: string; left: number } | null;
  /** The files whose calls `again` has struck: the app says so once one has failed three times running. */
  repeated: Set<string>;
  /** The line went with the call a `cut` fault struck: no other call gets through until the tick is over. */
  cut: boolean;
  /**
   * Stands between device and server for one file, or for all of them (null): every put of it, or
   * every call of `on`, gets this answer until the wall is taken away. It lets a call through
   * whose answer is null.
   */
  wall: { path: string | null; on?: 'put' | 'get'; answer(base: string | null, bytes?: Uint8Array): Answer | null } | null;
  /**
   * Holds the next call of `on` (a put without one), before it is made or after the server has
   * answered it. `hit` hears the path, or an op's channel.
   */
  pause: { on?: CallName; phase: 'before' | 'after'; hit(what: string): Promise<void> } | null;
  /** Told of each put that was answered no, by whoever answered it. */
  refused: ((p: string, bytes: Uint8Array) => void) | null;
  /** Told of a crash; while nobody listens the crash is thrown at the engine instead. */
  died: ((crash: DeviceCrash) => void) | null;
}

/** `work`, ended by the device's crash if one strikes: a dead engine never settles its own promise. */
export function orCrash<T>(link: Link, work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    link.died = reject;
    work().then(resolve, reject);
  }).finally(() => { link.died = null; });
}

export interface Tally {
  merged: number;
  /** Of `merged`: the replies the device never heard. */
  lostMerged: number;
  stale: number; dropBefore: number; dropAfter: number; slow: number; crashAfter: number; proxied: number;
  /** Failures the server or network caused without being asked to. */
  realOffline: string[];
  /** Set while the server is meant to refuse with rebase_in_progress; such refusals are counted apart. */
  holding: boolean;
  refusedStuck: number;
  /** Server writes failed on purpose whose 500 is still to be heard. */
  serverFailed: number;
  /** Set while a fault has the server dead, so calls to it fail. */
  serverDown: boolean;
  /** Calls a wall answered. */
  walled: number;
  /** Calls the devices made, answered or not. */
  requests: number;
}

/** A pause taken up by one call. */
interface Held { phase: 'before' | 'after'; hit(): Promise<void> }

export const newLink = (): Link => ({ online: true, cut: false, fault: null, again: null, repeated: new Set(), wall: null, pause: null, refused: null, died: null });
export const newTally = (): Tally => ({ merged: 0, lostMerged: 0, stale: 0, dropBefore: 0, dropAfter: 0, slow: 0, crashAfter: 0, proxied: 0, realOffline: [], holding: false, refusedStuck: 0, serverFailed: 0, serverDown: false, walled: 0, requests: 0 });

/** Whether the call that goes on failing is this one. */
function strikeAgain(link: Link, name: CallName, what: string | undefined): NonNullable<Link['fault']> | null {
  const { again } = link;
  if (!again || again.on !== name || again.path !== what) return null;
  again.left -= 1;
  link.repeated.add(again.path);
  if (again.left === 0) link.again = null;
  return { kind: again.kind, after: 0 };
}
/** The fault that strikes this call, if any. */
function strike(link: Link, name: CallName, what: string | undefined): NonNullable<Link['fault']> | null {
  const again = strikeAgain(link, name, what);
  if (again) return again;
  const fault = link.fault;
  if (!fault || (fault.on ?? name) !== name || (fault.path !== undefined && fault.path !== what)) return null;
  if (fault.after > 0) { fault.after -= 1; return null; }
  link.fault = null;
  link.cut = fault.cut === true;
  return fault;
}

/** The client's own reading of `answer`: its transport returns it, and the server hears nothing. */
const behindProxy = (url: string, { status, body }: Answer): Remote =>
  createRemote({ url, device: 'proxy', fetch: async () => new Response(body, { status }) });

function observe(tally: Tally, out: unknown): void {
  const reply = out as { ok?: boolean; merged?: boolean; code?: string };
  if (reply?.ok === true && reply.merged) tally.merged += 1;
  if (reply?.ok === false && reply.code === 'stale') tally.stale += 1;
}

/** The client's words for an answer that is no: its status. A call that got none, or was lost on the way, has none. */
const ANSWERED = /^PUT \S+: [45]\d\d\b/;
/** The answers that ask for a newer send, and refuse nothing. */
const ASKS_AGAIN = new Set(['stale', 'key_reused']);
/** A put, and whether it was refused. */
async function refusable<T extends { ok: boolean }>(put: Promise<T>, refused: () => void): Promise<T> {
  let out: T;
  try { out = await put; } catch (err) {
    if (err instanceof SyncOffline && ANSWERED.test(err.message)) refused();
    throw err;
  }
  if (!out.ok && !ASKS_AGAIN.has((out as { code?: string }).code ?? '')) refused();
  return out;
}

/** `isDead` turns true once a crash struck it: from then on no call answers, so the engine can do nothing more. */
export function faultyRemote(real: () => Remote, link: Link, tally: Tally): Remote & { isDead(): boolean } {
  let dead = false;
  const never = () => new Promise<never>(() => {});
  function crash(refused: boolean): Promise<never> {
    tally.crashAfter += 1;
    const err = new DeviceCrash(refused);
    if (!link.died) throw err;
    dead = true;
    link.died(err);
    return never();
  }
  /** What becomes of an answer the server gave, under the fault that struck its call. */
  function lose(fault: FaultKind | null, out: unknown): void | Promise<never> {
    if (fault && (out as { merged?: boolean } | null)?.merged) tally.lostMerged += 1;
    if (fault === 'drop-after') { tally.dropAfter += 1; throw new SyncOffline('harness: the reply was lost'); }
    if (fault === 'slow') { tally.slow += 1; throw new SyncOffline('harness: the server answered after the client gave up'); }
    if (fault === 'crash-after') return crash((out as { ok?: boolean } | null)?.ok === false);
    return undefined;
  }
  /** A failure no fault asked for; a stuck server's own refusal is one it owes. */
  function unasked(message: string): void {
    if (tally.serverDown) return;
    if (tally.serverFailed > 0 && message.includes(': 500 ')) tally.serverFailed -= 1;
    else if (tally.holding && message.includes('rebase_in_progress')) tally.refusedStuck += 1;
    else tally.realOffline.push(message);
  }
  async function call<T>(name: CallName, run: (r: Remote) => Promise<T>, pause: Held | null = null, what?: string): Promise<T> {
    if (dead) return never();
    tally.requests += 1;
    if (!link.online || link.cut) throw new SyncOffline('harness: offline');
    const struck = strike(link, name, what);
    const fault = struck?.kind ?? null;
    if (fault === 'drop-before') { tally.dropBefore += 1; throw new SyncOffline('harness: the request was lost'); }
    if (fault === 'proxy') { tally.proxied += 1; return run(behindProxy(real().url, struck!.answer!)); }
    if (pause?.phase === 'before') await pause.hit();
    let out: T;
    try {
      out = await run(real());
    } catch (err) {
      if (err instanceof SyncOffline) unasked(err.message);
      throw err;
    }
    observe(tally, out);
    if (pause?.phase === 'after') await pause.hit();
    await lose(fault, out);
    return out;
  }
  /** The wall's own answer to this call; null when it goes on to the server. */
  function atWall(on: 'put' | 'get', p: string, base: string | null = null, bytes?: Uint8Array): Remote | null {
    const { wall } = link;
    if (dead || !link.online || link.cut || !wall || (wall.on ?? 'put') !== on || (wall.path ?? p) !== p) return null;
    const answer = wall.answer(base, bytes);
    if (!answer) return null;
    tally.walled += 1;
    tally.requests += 1;
    return behindProxy(real().url, answer);
  }
  const takePause = (name: CallName, what: string): Held | null => {
    const pause = link.pause;
    if (!pause || (pause.on ?? 'put') !== name) return null;
    link.pause = null;
    return { phase: pause.phase, hit: () => pause.hit(what) };
  };
  return {
    isDead: () => dead,
    get url() { return real().url; },
    state: () => call('state', (r) => r.state()),
    changes: (since, limit) => call('changes', (r) => r.changes(since, limit)),
    get: (p) => atWall('get', p)?.get(p) ?? call('get', (r) => r.get(p), takePause('get', p), p),
    // the rest too: a save carries its id
    put: (p, bytes, base, ...rest) => refusable(atWall('put', p, base, bytes)?.put(p, bytes, base, ...rest)
      ?? call('put', (r) => r.put(p, bytes, base, ...rest), takePause('put', p), p), () => link.refused?.(p, bytes)),
    remove: (p, base) => call('remove', (r) => r.remove(p, base), takePause('remove', p), p),
    // whatever else a client comes to send with an op is passed on
    op: (...args) => call('op', (r) => r.op(...args), takePause('op', args[0])),
  };
}
