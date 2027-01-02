// The two things an added phone may send without a session: a new quick note, so that a thought can
// be written down with no check, and a report of its page's errors.
import type { IncomingHttpHeaders } from 'node:http';
import { ApiError } from '../errors.ts';
import type { Reply } from '../http.ts';
import type { PutResult } from '../tree.ts';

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

/**
 * The answer to a quick note, made from what was sent alone. Of a save sent again it would name the
 * version the page has since come to, and of a name that is taken the file that has it.
 */
async function untelling(serve: () => Promise<Reply>): Promise<Reply> {
  try {
    const { sent, seq } = (await serve()).json as PutResult;
    return { status: 200, json: { version: sent, seq, sent }, headers: { ETag: `"${sent}"` } };
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    // the code is what the page acts on; the words and the rest can name a file
    throw new ApiError(e.code, e.status, 'the quick note was not saved; sign in to see why');
  }
}

/** Serves the request if it is one of the two, else null. */
export function addedOnly(method: string, pathname: string, headers: IncomingHttpHeaders, serve: () => Promise<Reply>): Promise<Reply> | null {
  if (method === 'POST' && pathname === '/v1/log') return serve();
  return isNewQuickNote(method, pathname, headers) ? untelling(serve) : null;
}
