// A Remote that fails on command: offline, one lost request or reply, a device crash just after
// a call, and a pause around a put so a local write can land while it is in flight.
import { SyncOffline, type Remote } from '../../../src/store/sync/remote.ts';

export class DeviceCrash extends Error {
  constructor() { super('harness: the device crashed'); this.name = 'DeviceCrash'; }
}

export type FaultKind = 'drop-before' | 'drop-after' | 'crash-after';

export interface Link {
  online: boolean;
  /** Strikes the call that comes `after` further calls, once. */
  fault: { kind: FaultKind; after: number } | null;
  /** Holds the next put, before the call is made or after the server has answered it. */
  pause: { phase: 'before' | 'after'; hit(path: string): Promise<void> } | null;
}

export interface Tally {
  merged: number; stale: number; dropBefore: number; dropAfter: number; crashAfter: number;
  /** Failures the server or network caused without being asked to. */
  realOffline: string[];
}

/** A pause taken up by one put. */
interface Held { phase: 'before' | 'after'; hit(): Promise<void> }

export const newLink = (): Link => ({ online: true, fault: null, pause: null });
export const newTally = (): Tally => ({ merged: 0, stale: 0, dropBefore: 0, dropAfter: 0, crashAfter: 0, realOffline: [] });

/** The fault that strikes this call, if any. */
function strike(link: Link): FaultKind | null {
  const fault = link.fault;
  if (!fault) return null;
  if (fault.after > 0) { fault.after -= 1; return null; }
  link.fault = null;
  return fault.kind;
}

function observe(tally: Tally, out: unknown): void {
  const reply = out as { ok?: boolean; merged?: boolean; code?: string };
  if (reply?.ok === true && reply.merged) tally.merged += 1;
  if (reply?.ok === false && reply.code === 'stale') tally.stale += 1;
}

export function faultyRemote(real: () => Remote, link: Link, tally: Tally): Remote {
  async function call<T>(run: (r: Remote) => Promise<T>, pause: Held | null = null): Promise<T> {
    if (!link.online) throw new SyncOffline('harness: offline');
    const fault = strike(link);
    if (fault === 'drop-before') { tally.dropBefore += 1; throw new SyncOffline('harness: the request was lost'); }
    if (pause?.phase === 'before') await pause.hit();
    let out: T;
    try {
      out = await run(real());
    } catch (err) {
      if (err instanceof SyncOffline) tally.realOffline.push(err.message);
      throw err;
    }
    observe(tally, out);
    if (pause?.phase === 'after') await pause.hit();
    if (fault === 'drop-after') { tally.dropAfter += 1; throw new SyncOffline('harness: the reply was lost'); }
    if (fault === 'crash-after') { tally.crashAfter += 1; throw new DeviceCrash(); }
    return out;
  }
  const takePause = (path: string): Held | null => {
    const pause = link.pause;
    link.pause = null;
    return pause && { phase: pause.phase, hit: () => pause.hit(path) };
  };
  return {
    get url() { return real().url; },
    state: () => call((r) => r.state()),
    changes: (since, limit) => call((r) => r.changes(since, limit)),
    get: (p) => call((r) => r.get(p)),
    put: (p, bytes, base) => call((r) => r.put(p, bytes, base), takePause(p)),
    remove: (p, base) => call((r) => r.remove(p, base)),
    op: (channel, payload) => call((r) => r.op(channel, payload)),
  };
}
