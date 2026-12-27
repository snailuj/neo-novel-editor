// Scribe's store as the server sees it, perhaps over a read-only share: it is only ever
// read. Scribe's own `Store` is not used here, since opening or loading through it writes.
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { PHOTO_SUFFIXES } from '../src/scribe/photo.ts';
import { shortId, type Item } from '../src/scribe/store.ts';
import { ApiError } from './errors.ts';
import type { Log } from './log.ts';

/** An item's id is the sha256 of its contents. Nothing else is ever made into a path. */
export const ID = /^[0-9a-f]{64}$/;

export interface Recorded {
  id: string;
  kind: 'recording' | 'photo';
  name: string;
  /** When the file was last changed, in ms. */
  modified: number;
  lengthMs: number | null;
  bytes: number;
  type: string;
  state: Item['state'];
  reason: string | null;
  /** The whole of text.txt, or null while there is none. */
  text: string | null;
  /** The kept copy. */
  original: string;
}

const TYPES: Record<string, string> = {
  m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac', amr: 'audio/amr', '3gp': 'audio/3gpp',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif',
};

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

/** The text of a file, or null when it is not there. */
const textOf = (file: string): Promise<string | null> => readFile(file, 'utf8').catch((e: unknown) => {
  if (codeOf(e) === 'ENOENT') return null;
  throw e;
});

/** Whether a parsed record has what the tray shows of it. */
function isRecord(value: unknown, id: string): value is Item {
  const v = value as Partial<Record<keyof Item, unknown>> | null;
  if (typeof v !== 'object' || v === null) return false;
  return [
    v.sha256 === id,
    typeof v.ext === 'string' && /^[a-z0-9]+$/.test(v.ext),
    Array.isArray(v.names) && v.names.every((name) => typeof name === 'string'),
    typeof v.size === 'number' && typeof v.modified === 'number' && !Number.isNaN(new Date(v.modified).getTime()),
    (v.duration === null || typeof v.duration === 'number') && (v.reason === null || typeof v.reason === 'string'),
    ['waiting', 'done', 'failed'].includes(v.state as string),
  ].every(Boolean);
}

function recorded(item: Item, dir: string, text: string | null): Recorded {
  const photo = PHOTO_SUFFIXES.includes(item.ext);
  return {
    id: item.sha256,
    kind: photo ? 'photo' : 'recording',
    name: item.names[0] ?? `${photo ? 'photo' : 'recording'} ${shortId(item.sha256)}.${item.ext}`,
    modified: item.modified,
    lengthMs: item.duration,
    bytes: item.size,
    type: TYPES[item.ext] ?? 'application/octet-stream',
    state: item.state,
    reason: item.reason,
    text,
    original: path.join(dir, `original.${item.ext}`),
  };
}

export interface ScribeStore {
  /** Null when the store holds no readable record of `id`, which must be a sha256. */
  get(id: string): Promise<Recorded | null>;
  /** Every readable item, in no order; `unreadable` counts those left out. */
  list(): Promise<{ items: Recorded[]; unreadable: number }>;
}

export function readScribeStore(root: string, log: Log): ScribeStore {
  const items = path.join(root, 'items');

  const unreachable = (code: string | undefined) => {
    log('error', 'waiting.store_unreachable', { code });
    return new ApiError('store_unreachable', 503, 'the scribe store cannot be read just now');
  };

  /** Throws when the store is not there at all, as when its share is not mounted. */
  const reachable = () => stat(root).then(() => {}, (e: unknown) => { throw unreachable(codeOf(e)); });

  /** Null when there is no record; throws on one that cannot be read, after logging it. */
  async function record(id: string): Promise<Recorded | null> {
    const dir = path.join(items, id);
    let code = 'not a record';
    try {
      const json = await textOf(path.join(dir, 'record.json'));
      if (json === null) return null;
      const item: unknown = JSON.parse(json);
      if (isRecord(item, id)) return recorded(item, dir, await textOf(path.join(dir, 'text.txt')));
    } catch (e) {
      // only the code: a parser's message quotes what it read, words and all
      code = codeOf(e) ?? 'not JSON';
    }
    log('error', 'waiting.record_unreadable', { id: shortId(id), code });
    throw new ApiError('unreadable', 422, 'the record of this item cannot be read');
  }

  /** Without a record, a kept original tells an item whose record was lost or set aside from one still being copied in. */
  const hasOriginal = async (id: string) => (await readdir(path.join(items, id)).catch((e: unknown) => {
    log('warn', 'waiting.item_unreadable', { id: shortId(id), code: codeOf(e) });
    return [];
  })).some((name) => /^original\.[a-z0-9]+$/.test(name));

  return {
    async get(id) {
      const found = await record(id);
      if (found === null) await reachable();
      return found;
    },

    async list() {
      let names: string[] = [];
      try {
        names = await readdir(items);
      } catch (e) {
        if (codeOf(e) !== 'ENOENT') throw unreachable(codeOf(e));
        await reachable();
      }
      const found: Recorded[] = [];
      let unreadable = 0;
      // one at a time: the store may be on a share
      for (const id of names.filter((name) => ID.test(name))) {
        try {
          const item = await record(id);
          if (item) found.push(item);
          else if (await hasOriginal(id)) {
            log('error', 'waiting.record_unreadable', { id: shortId(id), code: 'no record' });
            unreadable += 1;
          }
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          unreadable += 1;
        }
      }
      return { items: found, unreadable };
    },
  };
}
