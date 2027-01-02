// What sign-in holds in memory alone, so that a restart asks again: the open sessions, one to a
// device, and the ceremonies under way.
import { newToken, sameHash, sha256 } from './files.ts';

export interface Limits { idleMs: number; everyMs: number }
/** What is left of a session: before the idle end, and before the end it has whatever is done. */
export interface Left { idleMs: number; leftMs: number }

export function openSessions({ idleMs, everyMs }: Limits, now: () => number) {
  const open = new Map<string, { hash: string; checkedAt: number; usedAt: number }>();
  /** The device's session if `token` opens it and neither limit has passed. */
  function live(deviceId: string, token: string) {
    const session = open.get(deviceId);
    if (!session || !sameHash(session.hash, sha256(token))) return null;
    if (now() - session.usedAt < idleMs && now() - session.checkedAt < everyMs) return session;
    open.delete(deviceId);
    return null;
  }
  return {
    /** The token of a new session; the device's session before it is over. */
    start(deviceId: string): string {
      const token = newToken();
      open.set(deviceId, { hash: sha256(token), checkedAt: now(), usedAt: now() });
      return token;
    },
    left(deviceId: string, token: string): Left | null {
      const session = live(deviceId, token);
      return session && { idleMs: session.usedAt + idleMs - now(), leftMs: session.checkedAt + everyMs - now() };
    },
    /** The person is there: the idle time is counted from now. */
    used(deviceId: string, token: string): void {
      const session = live(deviceId, token);
      if (session) session.usedAt = now();
    },
    end(deviceId: string): void {
      open.delete(deviceId);
    },
  };
}

export type Sessions = ReturnType<typeof openSessions>;

export type Ceremony = { challenge: string } & (
  | { purpose: 'add'; codeHash: string; name: string }
  | { purpose: 'check'; deviceId: string }
  | { purpose: 'code'; deviceId: string }
  | { purpose: 'remove'; deviceId: string; target: string });

const CEREMONY_MS = 5 * 60_000;
/**
 * Checks under way are held apart for each device and purpose: an ordinary one may be asked for with no
 * finger and no session, and must push out neither another device's nor one for a change.
 */
const CHECKS_A_DEVICE = 2;
/** Adds are held apart from checks; each took a live code. */
const MOST_ADDS = 64;

/** What a ceremony shares its room with. */
const among = (c: Ceremony) => (c.purpose === 'add' ? c.purpose : `${c.purpose} ${c.deviceId}`);

export function openCeremonies(now: () => number) {
  const held = new Map<string, Ceremony & { until: number }>();
  return {
    open(ceremony: Ceremony): string {
      // a Map lists in the order of setting, so the first is the oldest
      const beside = [...held].filter(([, other]) => among(other) === among(ceremony));
      if (beside.length >= (ceremony.purpose === 'add' ? MOST_ADDS : CHECKS_A_DEVICE)) held.delete(beside[0]![0]);
      const id = newToken();
      held.set(id, { ...ceremony, until: now() + CEREMONY_MS });
      return id;
    },
    /** The ceremony of this id, which is then no more; null when it is over or never was. */
    take(id: unknown): Ceremony | null {
      const ceremony = typeof id === 'string' ? held.get(id) : undefined;
      if (!ceremony) return null;
      held.delete(id as string);
      return now() < ceremony.until ? ceremony : null;
    },
  };
}

export type Ceremonies = ReturnType<typeof openCeremonies>;
