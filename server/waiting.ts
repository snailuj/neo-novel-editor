// The waiting tray: what scribe has made of the recordings and photos, until the person
// keeps one as a note. The scribe store is read and never written.
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { shortId } from '../src/scribe/store.ts';
import { numbered } from '../src/web/capture-page.ts';
import type { WriteDurable } from './durable.ts';
import { ApiError } from './errors.ts';
import type { Reply } from './http.ts';
import type { Log } from './log.ts';
import { KEY_PATTERN } from './op-keys.ts';
import { openMarks, type Attempt, type Mark, type Marks } from './waiting-marks.ts';
import { originalReply } from './waiting-original.ts';
import { knownProvenance, madeAt, pageFor, transcriptOf, wordsKey } from './waiting-page.ts';
import { ID, readScribeStore, type Recorded, type ScribeStore } from './waiting-store.ts';

export interface WaitingOptions {
  /** Scribe's store. */
  store: string;
  /** The server's state folder. */
  state: string;
  log: Log;
  now?: () => number;
  /** How the marks are written; a test stops one. */
  writeFile?: WriteDurable;
}

/** What of the library Keep uses. */
export interface TrayLibrary {
  /** Whether `p` is on the server's list of folders, so that a device may be given it. */
  lists(p: string): boolean;
  /** The bytes of a library file, or null when there is none. */
  read(p: string): Promise<Buffer | null>;
  /** Makes a page as the phone's quick note does: only where no file is, and once however often the same save id asks. */
  create(p: string, bytes: Buffer, saveId: string): Promise<void>;
}

/** One request under `/v1/waiting`. */
export interface Asked {
  method: string;
  range?: string;
  /** The Idempotency-Key header. */
  key?: string;
  json: () => Promise<unknown>;
  library: TrayLibrary;
}

export interface Waiting {
  /** `rest` is the path after `/v1/waiting`. */
  handle(rest: string, asked: Asked): Promise<Reply>;
}

interface Tray { store: ScribeStore; marks: Marks; log: Log; now: () => number }

/** How long a kept item stays in the list. */
const KEPT_FOR = 30 * 24 * 60 * 60_000;
/** More pages of one name than this, and something other than the name is in the way. */
const LAST = 1000;
const NAME_TAKEN = new Set(['stale', 'case_clash', 'path_conflict']);
const ROUTE = /^\/([^/]*)\/(original|keep|set-aside|put-back)$/;

const noRoute = (method: string, rest: string) => new ApiError('not_found', 404, `no route ${method} /v1/waiting${rest}`);
const methodNotAllowed = () => new ApiError('method_not_allowed', 405, 'method not allowed for this route');

function stateOf({ text, state }: Recorded, { aside, kept }: Mark) {
  if (kept) return 'kept';
  if (aside) return 'set-aside';
  // once there is a text the reading is over, whatever scribe still owes the drop folder
  if (text !== null) return 'waiting';
  return state === 'failed' ? 'failed' : 'working';
}

function shown(item: Recorded, mark: Mark) {
  const { id, kind, name, modified, lengthMs, bytes, type } = item;
  const state = stateOf(item, mark);
  return {
    id, kind, name, date: new Date(modified).toISOString(), lengthMs, bytes, type, state,
    ...transcriptOf(item.text),
    reason: state === 'failed' ? item.reason : null,
    keptAs: mark.kept?.path ?? null,
  };
}

async function list({ store, marks, now }: Tray): Promise<Reply> {
  const found = await store.list();
  let { unreadable } = found;
  found.items.sort((a, b) => b.modified - a.modified || a.id.localeCompare(b.id));
  const items = [];
  for (const item of found.items) {
    try {
      const mark = await marks.get(item.id);
      if (!mark.kept || now() - mark.kept.at <= KEPT_FOR) items.push(shown(item, mark));
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      unreadable += 1;
    }
  }
  return { status: 200, json: { items, unreadable } };
}

/** Whether the page at `p` is the one kept from `id`, edited or not. */
const holds = async (library: TrayLibrary, p: string, id: string) => (await library.read(p))?.includes(`<!-- capture ${id} -->`) ?? false;

async function markKept({ marks, log, now }: Tray, id: string, p: string, { words }: Attempt): Promise<Mark> {
  const mark: Mark = { aside: false, keeping: null, kept: { path: p, at: now(), words } };
  await marks.set(id, mark);
  log('info', 'waiting.kept', { id: shortId(id) });
  return mark;
}

/** Writes the attempt's page under the first free number from its own, and marks the item kept. */
async function finish(tray: Tray, id: string, mark: Mark, begun: Attempt, library: TrayLibrary): Promise<string> {
  for (let { n } = begun; n <= LAST; n += 1) {
    const at = numbered(begun.name, n);
    await tray.marks.set(id, { ...mark, keeping: { ...begun, n } });
    try {
      await library.create(at, Buffer.from(begun.html), `waiting-${createHash('sha256').update(begun.html).digest('hex')}`);
    } catch (e) {
      // anything else may have come after the page was written, so the attempt stands
      if (!(e instanceof ApiError)) throw e;
      if (!NAME_TAKEN.has(e.code)) {
        // a refusal wrote nothing; an attempt from before this request may have, and stands
        if (mark.keeping === null) await tray.marks.set(id, mark);
        throw e;
      }
      if (!await holds(library, at, id)) continue;
    }
    await markKept(tray, id, at, begun);
    return at;
  }
  // nothing was written under any of them, so another title may be tried
  await tray.marks.set(id, mark);
  throw new ApiError('no_free_name', 409, `no free name for the page after ${LAST} tries`);
}

/** What a Keep is sent. `made`: the item's date by the device's clock, for the note's date and for the name of one with no title. */
interface Sent { title: string; text: string; made?: string }

/** What a Keep answers: the page, and whether it was made from the words in this very request. */
interface Kept { path: string; yours: boolean }

/** A Keep once begun is finished with its own words, so one item makes one page, whichever device asks and whatever it sends. */
async function keep(tray: Tray, item: Recorded, { title, text, made }: Sent, library: TrayLibrary): Promise<Kept> {
  const date = madeAt(item, made);
  if (date === null) throw new ApiError('bad_json', 400, 'made must be the item\'s date by the device\'s clock, as 2026-12-24T22:07');
  const words = wordsKey(title, text);
  const mark = await tray.marks.get(item.id);
  if (mark.kept) return { path: mark.kept.path, yours: mark.kept.words === words };
  let attempt = mark.keeping;
  if (!attempt) {
    if (item.text === null) throw new ApiError('not_ready', 409, 'this item has no text yet');
    attempt = { ...pageFor(item, date, title, text, await knownProvenance(library.read, tray.log)), n: 1, words };
  }
  // asked before anything is marked or written: the tree's own refusal comes after it has made the folder
  if (!library.lists(numbered(attempt.name, attempt.n))) {
    throw new ApiError('not_served', 403, 'a kept note goes in inbox, which this server does not serve: add inbox to --folders (NEO_SERVER_FOLDERS) and start it again');
  }
  return { path: await finish(tray, item.id, mark, attempt, library), yours: attempt.words === words };
}

async function setAside(tray: Tray, item: Recorded, aside: boolean, library: TrayLibrary): Promise<Reply> {
  let mark = await tray.marks.get(item.id);
  // a Keep that was cut off after its page was written has kept the item
  if (mark.keeping && await holds(library, numbered(mark.keeping.name, mark.keeping.n), item.id)) {
    mark = await markKept(tray, item.id, numbered(mark.keeping.name, mark.keeping.n), mark.keeping);
  }
  if (mark.kept) throw new ApiError('already_kept', 409, 'this item is a note already');
  const next = { ...mark, aside };
  await tray.marks.set(item.id, next);
  tray.log('info', aside ? 'waiting.set_aside' : 'waiting.put_back', { id: shortId(item.id) });
  return { status: 200, json: { state: stateOf(item, next) } };
}

function wordsIn(body: unknown): Sent {
  const { title, text, made } = (body ?? {}) as Partial<Record<keyof Sent, unknown>>;
  if (typeof title !== 'string' || typeof text !== 'string') throw new ApiError('bad_json', 400, 'the body must be { "title": string, "text": string }, and may have "made"');
  if (made !== undefined && typeof made !== 'string') throw new ApiError('bad_json', 400, 'made must be a string');
  if (title.trim() === '' && text.trim() === '') throw new ApiError('empty', 400, 'there are no words to keep');
  return { title, text, made };
}

async function itemOf({ store }: Tray, id: string): Promise<Recorded> {
  const item = await store.get(id);
  if (!item) throw new ApiError('not_found', 404, 'no such item');
  return item;
}

type Change = (item: Recorded) => Promise<Reply>;

/**
 * What a POST asks to be done with an item, its body read and checked.
 * keep { title, text, made? } answers { path, yours }; set-aside and put-back answer { state }.
 */
async function changeOf(tray: Tray, action: string, { key, json, library }: Asked): Promise<Change> {
  if (action !== 'keep') return (item) => setAside(tray, item, action === 'set-aside', library);
  if (key === undefined || !KEY_PATTERN.test(key)) {
    throw new ApiError('bad_header', 400, 'Idempotency-Key must be 1 to 128 characters of A-Z, a-z, 0-9, dot, underscore, colon and dash');
  }
  const sent = wordsIn(await json());
  return async (item) => ({ status: 200, json: await keep(tray, item, sent, library) });
}

export async function openWaiting({ store, state, log, now = Date.now, writeFile }: WaitingOptions): Promise<Waiting> {
  // a share may be mounted later, so a store that is not there yet does not stop the server
  if (await stat(store).then((found) => found.isDirectory(), () => false)) log('info', 'waiting.open', { store });
  else log('warn', 'waiting.store_unreachable', { store });
  const tray: Tray = { store: readScribeStore(store, log), marks: openMarks(state, log, writeFile), log, now };
  /** Changes run one at a time, so that two Keeps of one item cannot each make a page. */
  let lane: Promise<unknown> = Promise.resolve();
  const inLane = <T>(job: () => Promise<T>): Promise<T> => {
    const next = lane.then(job);
    lane = next.catch(() => {});
    return next;
  };

  return {
    async handle(rest, asked) {
      const { method } = asked;
      if (rest === '') {
        if (method !== 'GET') throw methodNotAllowed();
        return list(tray);
      }
      const [, id = '', action = ''] = ROUTE.exec(rest) ?? [];
      if (!ID.test(id)) throw noRoute(method, rest);
      if (method !== (action === 'original' ? 'GET' : 'POST')) throw methodNotAllowed();
      if (action === 'original') return originalReply(await itemOf(tray, id), asked.range);
      const change = await changeOf(tray, action, asked);
      return inLane(async () => change(await itemOf(tray, id)));
    },
  };
}
