// The library's list, a book's list and the lists beside it are written whole, from what the page
// last read. Another device may have written since, so both sides are merged (merge-json.ts),
// and where both changed one value the page's wins with the server's whole copy kept aside.
import { StoreError, type Json } from '../store/types.ts';
import { blobId } from '../store/sync/blob.ts';
import { mergeBook } from '../store/sync/lists.ts';
import { mergeJson } from '../store/sync/merge-json.ts';
import { decode, encode, stamp } from './text.ts';
import type { Entry } from './unsent.ts';
import { HELD, MAX_TRIES, SERVER, type Send } from './writes.ts';

export type JsonSent = { done: 'saved' | 'parked' } | { done: 'unseen'; unseen: string[] };
/** A page waiting for the answer; `seen`, the chapters its book list was built from. */
export interface Live { seen?: string[] }

/** How NEO looks belongs to each device (app/core.js DEVICE_LOOK), so two devices differing there is no clash. */
export const DEVICE_LOOK = ['pageTheme', 'uiBright', 'uiBrightAside', 'uiZoom', 'editorFontSize', 'typewriter', 'nbspMarks', 'focus', 'posMode', 'outlineView', 'vimKeys', 'pagedView', 'twoPageView', 'pageWidth'];

const stem = (path: string) => path.replace(/\.json$/, '').replaceAll('/', '-');
/** The chapters in the server's book.json that the page has never heard of. */
function unheardOf(disk: Json, seen: string[] | undefined): string[] {
  const order = (disk as { chapterOrder?: unknown } | null)?.chapterOrder;
  return seen && Array.isArray(order) ? order.filter((c): c is string => typeof c === 'string' && !seen.includes(c)) : [];
}

function merge(path: string, base: string | null, ours: Json, disk: Json) {
  const from: Json = base === null ? (Array.isArray(ours) ? [] : {}) : JSON.parse(base);
  const { value, conflicts } = path.endsWith('/book.json') ? mergeBook(from, ours, disk) : mergeJson(from, ours, disk);
  return { value, conflicts: path === 'library.json' ? conflicts.filter((c) => !DEVICE_LOOK.includes(c)) : conflicts };
}

function parse(bytes: Uint8Array): { disk: Json } | { error: unknown } {
  try { return { disk: JSON.parse(decode(bytes)) }; } catch (error) { return { error }; }
}

async function park(send: Send, entry: Entry): Promise<JsonSent> {
  const file = await send.park(`${stem(entry.path)}-${stamp(entry.at)}`, '.json', JSON.stringify(JSON.parse(entry.words), null, 2));
  send.unsent.drop(entry);
  send.notify({ kind: 'parked', path: entry.path, file });
  return { done: 'parked' };
}

/** A file beside a book that was there, in a book that no longer is. */
async function bookGone(send: Send, entry: Entry): Promise<boolean> {
  if (entry.path === 'library.json' || entry.base === null) return false;
  return await send.files.fetch(`${entry.path.split('/')[0]}/book.json`) === null;
}

function done(send: Send, entry: Entry): JsonSent {
  send.unsent.confirm(entry.path, entry.n, entry.words);
  return { done: 'saved' };
}

const same = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);

/** Null when the file changed under the write, which is then merged again. */
async function put(send: Send, entry: Entry, value: Json, ours: Json, base: string | null): Promise<JsonSent | null> {
  const bytes = encode(JSON.stringify(value, null, 2));
  // only a payload that is this page's words alone is known to be its own if the answer is lost
  if (same(value, ours)) send.unsent.note(entry, blobId(bytes));
  const got = await send.files.write(entry.path, bytes, base);
  if (got.ok) return done(send, entry);
  if (got.status !== 412) throw new Error(`${entry.path}: the server refused it (${got.status} ${got.code})`);
  return null;
}

/** A file that cannot be read is never written over. */
function unreadable(send: Send, entry: Entry, live: Live | null, cause: unknown): Promise<JsonSent> {
  if (!live) return park(send, entry);
  throw new StoreError('unreadable', `${entry.path} on the server does not parse`, { cause });
}

/** One look at the server's copy, and what follows from it; null to look again. */
async function step(send: Send, entry: Entry, live: Live | null, attempt: number): Promise<JsonSent | null> {
  const ours = JSON.parse(entry.words) as Json;
  const now = await send.look(entry.path, attempt);
  if (!now) return !live && await bookGone(send, entry) ? park(send, entry) : put(send, entry, ours, ours, null);
  const read = parse(now.bytes);
  if ('error' in read) return unreadable(send, entry, live, read.error);
  const unseen = live ? unheardOf(read.disk, live.seen) : [];
  const merged = merge(entry.path, entry.sent.includes(now.version) ? JSON.stringify(read.disk) : entry.base, ours, read.disk);
  const nothing = same(merged.value, read.disk);
  // what is held decides nothing but a write, which the server checks
  if (attempt === HELD && (unseen.length || nothing)) return null;
  if (unseen.length) return { done: 'unseen', unseen };
  if (nothing) return done(send, entry);
  if (merged.conflicts.length) {
    const file = await send.park(`${stem(entry.path)}-${stamp(send.clock())}`, '.json', decode(now.bytes));
    send.notify({ kind: 'kept', path: entry.path, file });
  }
  return put(send, entry, merged.value, ours, now.version);
}

/** `live`: the page is waiting and can be answered; null for a resend. */
export async function sendJson(send: Send, entry: Entry, live: Live | null): Promise<JsonSent> {
  for (let attempt = live ? HELD : SERVER; attempt <= MAX_TRIES; attempt++) {
    const sent = await step(send, entry, live, attempt);
    if (sent) return sent;
  }
  throw new Error(`${entry.path}: keeps changing on the server`);
}
