// The waiting tray: what scribe has made of the recordings and photos, until the person
// keeps one as a note. The scribe store is read and never written.
import type { Reply } from './http.ts';
import { ApiError } from './errors.ts';
import type { Log } from './log.ts';
import { originalReply } from './waiting-original.ts';
import { transcriptOf } from './waiting-page.ts';
import { ID, readScribeStore, type Recorded, type ScribeStore } from './waiting-store.ts';

export interface WaitingOptions {
  /** Scribe's store. */
  store: string;
  /** The server's state folder. */
  state: string;
  log: Log;
  now?: () => number;
}

/** One request under `/v1/waiting`. */
export interface Asked { method: string; range?: string }

export interface Waiting {
  /** `rest` is the path after `/v1/waiting`. */
  handle(rest: string, asked: Asked): Promise<Reply>;
}

const ROUTE = /^\/([^/]*)\/(original)$/;

const noRoute = (method: string, rest: string) => new ApiError('not_found', 404, `no route ${method} /v1/waiting${rest}`);
const methodNotAllowed = () => new ApiError('method_not_allowed', 405, 'method not allowed for this route');

function shown(item: Recorded) {
  const { id, kind, name, modified, lengthMs, bytes, type } = item;
  const state = item.text !== null ? 'waiting' : item.state === 'failed' ? 'failed' : 'working';
  return {
    id, kind, name, date: new Date(modified).toISOString(), lengthMs, bytes, type, state,
    ...transcriptOf(item.text),
    reason: state === 'failed' ? item.reason : null,
    keptAs: null,
  };
}

async function list(store: ScribeStore): Promise<Reply> {
  const { items, unreadable } = await store.list();
  items.sort((a, b) => b.modified - a.modified || a.id.localeCompare(b.id));
  return { status: 200, json: { items: items.map(shown), unreadable } };
}

export async function openWaiting(options: WaitingOptions): Promise<Waiting> {
  const store = readScribeStore(options.store, options.log);

  return {
    async handle(rest, { method, range }) {
      if (rest === '') {
        if (method !== 'GET') throw methodNotAllowed();
        return list(store);
      }
      const [, id = ''] = ROUTE.exec(rest) ?? [];
      if (!ID.test(id)) throw noRoute(method, rest);
      if (method !== 'GET') throw methodNotAllowed();
      const item = await store.get(id);
      if (!item) throw new ApiError('not_found', 404, 'no such item');
      return originalReply(item, range);
    },
  };
}
