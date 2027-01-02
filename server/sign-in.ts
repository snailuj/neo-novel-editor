// Who may ask anything under `/v1`, past what the guard (guard.ts) lets through. A device is added
// with a one-time code from the computer. A desktop app then sends its token. A phone also passes a
// passkey check to open a session, which ends after a while unused, and after some hours whatever is
// done. It is one rule with refusal as the default, so a route added later is closed.
import type { Reply } from './http.ts';
import type { Log } from './log.ts';
import { openAddedOnly, type Serve } from './sign-in/added-only.ts';
import { openCodes } from './sign-in/codes.ts';
import { DEVICE_ROUTES } from './sign-in/devices-routes.ts';
import { openFiles } from './sign-in/files.ts';
import { openCeremonies, openSessions } from './sign-in/memory.ts';
import { ROUTES, notSignedIn, type Asked, type Context } from './sign-in/routes.ts';
import { identifier } from './sign-in/who.ts';

export type { Asked } from './sign-in/routes.ts';
export { TurnedAway } from './sign-in/refused.ts';

export interface SignInOptions {
  /** The server's state folder; what is kept goes in `sign-in/` inside it. */
  state: string;
  log: Log;
  /** A session ends this long after the last reported use, */
  checkAfterMinutes: number;
  /** and this long after the check, whatever is done. */
  checkEveryHours: number;
  /** The names of --allow-host: where a new device is told to go when a code is made over localhost. */
  allowHosts?: readonly string[];
  now?: () => number;
}

export interface SignIn {
  /** Answers a sign-in route itself; serves any other request under `/v1` or throws the 401. It reads no body of one it refuses. */
  handle(asked: Asked, serve: Serve): Promise<Reply>;
}

export async function openSignIn({ state, log, checkAfterMinutes, checkEveryHours, allowHosts = [], now = Date.now }: SignInOptions): Promise<SignIn> {
  const files = await openFiles(state, log);
  const limits = { idleMs: checkAfterMinutes * 60_000, everyMs: checkEveryHours * 60 * 60_000 };
  const sessions = openSessions(limits, now);
  const addedOnly = openAddedOnly(now);
  const context: Context = {
    files, sessions, log, now, allowHosts, codes: openCodes(files, now), ceremonies: openCeremonies(now),
    identify: identifier(files, sessions, log), idleLimitMs: limits.idleMs,
  };
  const all = { ...ROUTES, ...DEVICE_ROUTES };
  return {
    async handle(asked, serve) {
      const route = all[`${asked.method} ${asked.pathname}`];
      if (route) return route(context, asked);
      const { device, session } = await context.identify(asked.headers);
      if (session) return serve();
      const letBy = device && addedOnly(device.id, asked.method, asked.pathname, asked.headers, serve);
      if (letBy) return letBy;
      throw notSignedIn(device !== null);
    },
  };
}
