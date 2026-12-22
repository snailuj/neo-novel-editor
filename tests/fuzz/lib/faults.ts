// A Remote that fails on command: offline, one lost request or reply, an answer too slow for the
// client, a device crash just after a call, and a pause around a put so a local write can land
// while it is in flight.
import { SyncOffline, type Remote } from '../../../src/store/sync/remote.ts';

export class DeviceCrash extends Error {
  /** The answer the device died before hearing was a refusal. */
  readonly refused: boolean;
  constructor(refused = false) { super('harness: the device crashed'); this.name = 'DeviceCrash'; this.refused = refused; }
}

export type FaultKind = 'drop-before' | 'drop-after' | 'slow' | 'crash-after';

export interface Link {
  online: boolean;
  /** Strikes the call that comes `after` further calls, once; with `on`, only op calls count. */
  fault: { kind: FaultKind; after: number; on?: 'op' } | null;
  /** Holds the next put, before the call is made or after the server has answered it. */
  pause: { phase: 'before' | 'after'; hit(path: string): Promise<void> } | null;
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
  merged: number; stale: number; dropBefore: number; dropAfter: number; slow: number; crashAfter: number;
  /** Failures the server or network caused without being asked to. */
  realOffline: string[];
  /** Set while the server is meant to refuse with rebase_in_progress; such refusals are counted apart. */
  holding: boolean;
  refusedStuck: number;
}

/** A pause taken up by one put. */
interface Held { phase: 'before' | 'after'; hit(): Promise<void> }

export const newLink = (): Link => ({ online: true, fault: null, pause: null, died: null });
export const newTally = (): Tally => ({ merged: 0, stale: 0, dropBefore: 0, dropAfter: 0, slow: 0, crashAfter: 0, realOffline: [], holding: false, refusedStuck: 0 });

/** The fault that strikes this call, if any. */
function strike(link: Link, isOp: boolean): FaultKind | null {
  const fault = link.fault;
  if (!fault || (fault.on === 'op' && !isOp)) return null;
  if (fault.after > 0) { fault.after -= 1; return null; }
  link.fault = null;
  return fault.kind;
}

function observe(tally: Tally, out: unknown): void {
  const reply = out as { ok?: boolean; merged?: boolean; code?: string };
  if (reply?.ok === true && reply.merged) tally.merged += 1;
  if (reply?.ok === false && reply.code === 'stale') tally.stale += 1;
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
    if (fault === 'drop-after') { tally.dropAfter += 1; throw new SyncOffline('harness: the reply was lost'); }
    if (fault === 'slow') { tally.slow += 1; throw new SyncOffline('harness: the server answered after the client gave up'); }
    if (fault === 'crash-after') return crash((out as { ok?: boolean } | null)?.ok === false);
    return undefined;
  }
  /** A failure no fault asked for; a stuck server's own refusal is one it owes. */
  function unasked(message: string): void {
    if (tally.holding && message.includes('rebase_in_progress')) tally.refusedStuck += 1;
    else tally.realOffline.push(message);
  }
  async function call<T>(run: (r: Remote) => Promise<T>, pause: Held | null = null, isOp = false): Promise<T> {
    if (dead) return never();
    if (!link.online) throw new SyncOffline('harness: offline');
    const fault = strike(link, isOp);
    if (fault === 'drop-before') { tally.dropBefore += 1; throw new SyncOffline('harness: the request was lost'); }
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
  const takePause = (path: string): Held | null => {
    const pause = link.pause;
    link.pause = null;
    return pause && { phase: pause.phase, hit: () => pause.hit(path) };
  };
  return {
    isDead: () => dead,
    get url() { return real().url; },
    state: () => call((r) => r.state()),
    changes: (since, limit) => call((r) => r.changes(since, limit)),
    get: (p) => call((r) => r.get(p)),
    put: (p, bytes, base) => call((r) => r.put(p, bytes, base), takePause(p)),
    remove: (p, base) => call((r) => r.remove(p, base)),
    // whatever else a client comes to send with an op is passed on
    op: (...args) => call((r) => r.op(...args), null, true),
  };
}
