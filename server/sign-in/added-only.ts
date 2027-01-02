// The two things an added phone may send without a session: a new quick note, so that a thought can
// be written down with no check, and a report of its page's errors. Each is kept small, and a device
// gets so many of each in an hour.
import type { IncomingHttpHeaders } from 'node:http';
import { ApiError } from '../errors.ts';
import type { Reply } from '../http.ts';
import type { PutResult } from '../tree.ts';
import { openRate } from './rate.ts';
import { TurnedAway } from './refused.ts';

/** The longest body read without a session. A longer note goes once there is one. */
const MOST_BYTES = 1024 * 1024;
const FILES = '/v1/files/';
const IN_INBOX = /^inbox\/[^/\\]+\.html$/;

/** A PUT that can only make a page in inbox: never one that writes over, or into, what is there. */
function isNewQuickNote(method: string, pathname: string, headers: IncomingHttpHeaders): boolean {
  if (method !== 'PUT' || !pathname.startsWith(FILES)) return false;
  if (headers['if-none-match'] !== '*' || headers['if-match'] !== undefined) return false;
  try {
    // decoded as the route decodes it, so an encoded slash counts as one here too
    return IN_INBOX.test(decodeURIComponent(pathname.slice(FILES.length)));
  } catch {
    return false;
  }
}

/** Serves the request with its body kept to `mostBytes`. */
export type Serve = (mostBytes?: number) => Promise<Reply>;

/**
 * The answer to a quick note, made from what was sent alone. Of a save sent again it would name the
 * version the page has since come to, and of a name that is taken the file that has it. `seq` counts
 * the library's changes; it stays a number, which the page's client asks for (remote.ts), and 0 is
 * one that moves no index on or back.
 */
function untold(reply: Reply): Reply {
  const { sent } = reply.json as PutResult;
  return { status: 200, json: { version: sent, seq: 0, sent }, headers: { ETag: `"${sent}"` } };
}

/** Serves a device that has no session, if what it asks is one of the two, else gives null. */
export function openAddedOnly(now: () => number) {
  const rate = openRate(now);

  /** `key`: what is counted, and of which device. What is refused takes no place in the count. */
  async function counted(key: string, serve: Serve, refusal: string): Promise<Reply> {
    const giveBack = rate.take(key);
    try {
      return await serve(MOST_BYTES);
    } catch (e) {
      giveBack();
      if (!(e instanceof ApiError)) throw e;
      // the code is what the page acts on; the words and the rest can name a file
      throw new TurnedAway(e.code, e.status, refusal);
    }
  }

  return (deviceId: string, method: string, pathname: string, headers: IncomingHttpHeaders, serve: Serve): Promise<Reply> | null => {
    if (method === 'POST' && pathname === '/v1/log') return counted(`log ${deviceId}`, serve, 'the report was not taken');
    if (!isNewQuickNote(method, pathname, headers)) return null;
    return counted(`note ${deviceId}`, serve, 'the quick note was not saved; sign in to see why').then(untold);
  };
}
