// Every write the page asks for: kept in the browser first, then sent. A save, a resend and a
// leaving page go the same way, one at a time for each file.
import { blobId } from '../store/sync/blob.ts';
import { SyncOffline, type ServerFiles } from './files.ts';
import { sendJson, type JsonSent } from './send-json.ts';
import { chapterDiverged, decode, encode, hasWords, stamp } from './text.ts';
import type { Entry, Unsent } from './unsent.ts';

/** `parked`: words of this browser are in `file`. `kept`: the server's words were, before ours went over them. `undeleted`: the book named `file` is still on the shelf. */
export interface Notice { kind: 'kept' | 'parked' | 'undeleted'; path: string; file: string }
/** What the open page holds for a waiting file: `busy` while its own save is to come, `sending` the words a save of its own has set out with. */
export type PageState = (entry: Entry) => { busy: boolean; words?: string; sending?: string } | null | undefined;

export interface WriteOptions {
  files: ServerFiles;
  unsent: Unsent;
  notify(notice: Notice): void;
  page?: PageState;
  /** What waits to be sent has changed. */
  changed?(): void;
  clock?: () => number;
  /** What a page is told its words are kept in. */
  here?: () => string;
  /** This page load, as `unsent` names it. */
  session: string;
}

export type Kept = { saved: true } | { file: string } | { lost: true };
export type Writes = ReturnType<typeof createWrites>;

/** What a sender of one kind of file works with. */
export interface Send {
  files: ServerFiles;
  unsent: Unsent;
  look(path: string, attempt: number): Promise<{ bytes: Uint8Array; version: string } | null>;
  /** Puts `text` under a new name in Unsaved/. */
  park(stem: string, ext: string, text: string): Promise<string>;
  notify(notice: Notice): void;
  clock(): number;
}

export const MAX_TRIES = 5;
/** The attempt a send starts at: a live save looks first at what is held, a resend asks the server. */
export const HELD = 0;
export const SERVER = 1;

const chapterPath = (bookId: string, chId: string) => `${bookId}/chapters/${chId}.html`;

function createLocks() {
  const tails = new Map<string, Promise<void>>();
  return <T>(path: string, act: () => Promise<T>): Promise<T> => {
    const run = (tails.get(path) ?? Promise.resolve()).then(act);
    // the next in line only waits: how this one ended is its caller's business
    const tail: Promise<void> = run.then(() => {}, () => {}).then(() => { if (tails.get(path) === tail) tails.delete(path); });
    tails.set(path, tail);
    return run;
  };
}

/** Lists go first, so a chapter waiting to be sent is looked for in the list it was added to. */
function rank(path: string): number {
  if (path === 'library.json') return 0;
  if (path.endsWith('/book.json')) return 1;
  if (path.endsWith('.json')) return 2;
  return path.includes('/chapters/') ? 4 : 3;
}

export function createWrites(options: WriteOptions) {
  const { files, unsent, notify, clock = Date.now, here = () => 'this browser' } = options;
  const lock = createLocks();
  /** The text the page was last given or gave, and the text the server was last seen to hold. */
  const known = new Map<string, string>();
  const confirmed = new Map<string, string>();
  const changed = () => options.changed?.();

  /** Writes `text` to the first of these names that is free, or already holds it. */
  async function createNew(name: (n: number) => string, text: string): Promise<string> {
    for (let n = 1; n < 1000; n++) {
      const path = name(n);
      const got = await files.write(path, encode(text), null);
      if (got.ok) return path;
      if (got.status !== 412 && got.status !== 409) throw new Error(`${path}: could not keep a copy (${got.status} ${got.code})`);
      const there = await files.fetch(path);
      if (there && decode(there.bytes) === text) return path;
    }
    throw new Error(`no free name for ${name(1)}`);
  }

  const send: Send = {
    files,
    unsent,
    look: (path, attempt) => (attempt === 0 ? files.read(path) : files.fetch(path)),
    park: (stem, ext, text) => createNew((n) => `Unsaved/${stem}${n === 1 ? '' : `-${n}`}${ext}`, text),
    notify,
    clock,
  };

  function done(entry: Entry): void {
    confirmed.set(entry.path, entry.words);
    unsent.confirm(entry.path, entry.n, entry.words);
  }

  async function park(entry: Entry): Promise<void> {
    const [bookId, , file = entry.path.split('/')[1]] = entry.path.split('/');
    const name = file.replace(/\.html$/, '');
    const kept = await send.park(`${bookId}-${name}-${stamp(entry.at)}`, '.html', entry.words);
    unsent.drop(entry);
    notify({ kind: 'parked', path: entry.path, file: kept });
  }

  /** Whether the book's list names the chapter: words in a file nobody lists are not seen. */
  async function listed(path: string): Promise<boolean> {
    const [bookId, , file] = path.split('/');
    const got = await files.fetch(`${bookId}/book.json`);
    if (!got) return false;
    try {
      return (JSON.parse(decode(got.bytes)).chapterOrder as unknown[]).includes(file.replace(/\.html$/, ''));
    } catch (err) {
      console.error('a book.json that cannot be read lists nothing', bookId, err);
      return false;
    }
  }

  /** What the server's copy says about sending these words. */
  function judge(entry: Entry, now: { bytes: Uint8Array; version: string } | null): 'there' | 'moved' | 'clear' {
    if (!now) return 'clear';
    const theirs = decode(now.bytes);
    if (theirs === entry.words) return 'there';
    return !entry.sent.includes(now.version) && chapterDiverged(theirs, entry.base ?? '', entry.words) ? 'moved' : 'clear';
  }

  /** False when the file changed under the write, which is then judged again. */
  async function put(entry: Entry, base: string | null): Promise<boolean> {
    const bytes = encode(entry.words);
    unsent.note(entry, blobId(bytes));
    const got = await files.write(entry.path, bytes, base);
    if (got.ok) done(entry);
    else if (got.status !== 412) throw new Error(`${entry.path}: the server refused it (${got.status} ${got.code})`);
    return got.ok;
  }

  /**
   * Sends a chapter or a page of notes. `diverged` says what happens to words on the server this
   * page has not seen: a value ends the send with it, undefined lets the write go over them.
   */
  async function sendText<T>(entry: Entry, from: number, diverged: (theirs: string) => Promise<T | undefined>): Promise<true | T> {
    for (let attempt = from; attempt <= MAX_TRIES; attempt++) {
      const now = await send.look(entry.path, attempt);
      const verdict = judge(entry, now);
      // what is held decides nothing but a write, which the server checks
      if (attempt === HELD && verdict !== 'clear') continue;
      if (verdict === 'there') { done(entry); return true; }
      if (verdict === 'moved') {
        const ended = await diverged(decode(now!.bytes));
        if (ended !== undefined) return ended;
      }
      if (await put(entry, now?.version ?? null)) return true;
    }
    throw new Error(`${entry.path}: keeps changing on the server`);
  }

  /** A chapter save the page is waiting on. `blind`: it named nothing it had seen, so it cannot be asked. */
  function saveChapter(entry: Entry, blind: boolean): Promise<true | { conflict: string }> {
    return sendText(entry, HELD, async (theirs) => {
      if (!blind) {
        known.set(entry.path, theirs);
        confirmed.set(entry.path, theirs);
        return { conflict: theirs };
      }
      const [bookId, , file] = entry.path.split('/');
      const kept = await send.park(`${bookId}-${file.replace(/\.html$/, '')}-${stamp(clock())}`, '.html', theirs);
      notify({ kind: 'kept', path: entry.path, file: kept });
      return undefined;
    });
  }

  async function saveAux(entry: Entry): Promise<true | { kept: string }> {
    let kept = '';
    await sendText(entry, HELD, async (theirs) => {
      const path = await createNew((n) => `${entry.path}.bak${n === 1 ? '' : n}`, theirs);
      kept = path.slice(path.lastIndexOf('/') + 1);
      return undefined;
    });
    return kept ? { kept } : true;
  }

  /** A waiting file whose book has gone, or whose chapter is no longer listed, has nowhere to go. */
  async function homeless(entry: Entry): Promise<boolean> {
    if (entry.kind === 'chapter') return !(await listed(entry.path));
    return await files.fetch(`${entry.path.split('/')[0]}/book.json`) === null;
  }

  /**
   * The waiting entry, or the newer words the page shows in its place; null to leave it. Only this
   * page load's own words give way to what it shows: another load's may be nowhere else.
   */
  function current(entry: Entry): Entry | null {
    if (!unsent.list(entry.path).some((e) => e.by === entry.by && e.n === entry.n)) return null;
    const shown = options.page?.(entry);
    if (shown?.busy) return null;
    if (entry.by !== options.session || shown?.words === undefined || shown.words === entry.words) return entry;
    return unsent.add({ kind: entry.kind, path: entry.path, words: shown.words, base: entry.words }).entry;
  }

  async function resendOne(waiting: Entry): Promise<void> {
    const entry = current(waiting);
    if (!entry) return;
    if (entry.kind === 'json') { await sendJson(send, entry, null); return; }
    if (await homeless(entry)) await park(entry);
    else await sendText(entry, SERVER, async () => { await park(entry); return true as const; });
  }

  /** `only`: a file, or with a closing slash every file of a book. */
  async function resend(only?: string): Promise<void> {
    const wanted = (path: string) => only === undefined || path === only || (only.endsWith('/') && path.startsWith(only));
    for (const entry of unsent.list().filter((e) => wanted(e.path)).sort((a, b) => rank(a.path) - rank(b.path))) {
      try {
        await lock(entry.path, () => resendOne(entry));
      } catch (err) {
        if (err instanceof SyncOffline) { console.debug('not sent: the server does not answer', entry.path, err); break; }
        console.error('waiting words were not sent', entry.path, err);
      }
    }
    changed();
  }

  /** Records, then sends in its turn. The record is made before this returns. */
  function queue<T>(words: Pick<Entry, 'kind' | 'path' | 'words' | 'base'>, act: (entry: Entry) => Promise<T>): Promise<T> {
    const { entry } = unsent.add(words);
    known.set(words.path, words.words);
    changed();
    // read again at its turn: the save before it may have sent what this one must know as its own
    return lock(entry.path, () => act(unsent.refreshed(entry))).finally(changed);
  }

  async function discard(path: string, stem: string, seen: string[]): Promise<true> {
    const unseen = (words: string) => hasWords(words) && !seen.includes(words);
    const keep = async (kind: Notice['kind'], words: string, at: number) => {
      notify({ kind, path, file: await send.park(`${stem}-${stamp(at)}`, '.html', words) });
    };
    for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
      const now = await files.fetch(path);
      const theirs = now && decode(now.bytes);
      if (theirs !== null && unseen(theirs)) await keep('kept', theirs, clock());
      for (const entry of unsent.list(path)) {
        if (entry.words !== theirs && unseen(entry.words)) await keep('parked', entry.words, entry.at);
        unsent.drop(entry);
      }
      if (!now) return true;
      const got = await files.remove(path, now.version);
      if (got.ok) return true;
      if (got.status !== 412) throw new Error(`${path}: the server refused the delete (${got.status} ${got.code})`);
    }
    throw new Error(`${path}: keeps changing on the server`);
  }

  return {
    chapter(bookId: string, chId: string, html: string, expected?: string): Promise<true | { conflict: string }> {
      const path = chapterPath(bookId, chId);
      const base = expected ?? known.get(path) ?? null;
      return queue({ kind: 'chapter', path, words: html, base }, (entry) => saveChapter(entry, expected === undefined));
    },
    aux(bookId: string, name: string, html: string, expected?: string): Promise<true | { kept: string }> {
      const path = `${bookId}/${name}.html`;
      return queue({ kind: 'aux', path, words: html, base: expected ?? known.get(path) ?? null }, saveAux);
    },
    json(path: string, words: string, base: string | null, seen?: string[]): Promise<JsonSent> {
      return queue({ kind: 'json', path, words, base }, (entry) => sendJson(send, entry, { seen }));
    },
    /**
     * For a page that is closing or a book being left: keeps the words here unless the server has
     * them. `saved` also while the page's own save of them is on its way to a server that answers,
     * so nobody is told of a save that is only slow.
     */
    keep(bookId: string, chId: string, html: string): Kept {
      const path = chapterPath(bookId, chId);
      const mine = unsent.list(path).filter((entry) => entry.by === options.session).at(-1);
      if (!mine && confirmed.get(path) === html) return { saved: true };
      let entry = mine;
      if (entry?.words !== html) {
        entry = unsent.add({ kind: 'chapter', path, words: html, base: mine?.words ?? known.get(path) ?? null }).entry;
        changed();
      }
      if (!unsent.stored(entry)) return { lost: true };
      return files.online && options.page?.(entry)?.sending === html ? { saved: true } : { file: here() };
    },
    discardChapter(bookId: string, chId: string, seen: string[]): Promise<true> {
      const path = chapterPath(bookId, chId);
      return lock(path, () => discard(path, `${bookId}-${chId}`, seen)).finally(changed);
    },
    resend,
    /** Whether the words waiting for a file are safe in this browser, not only in this page. */
    holds(path: string): boolean {
      const entry = unsent.list(path).at(-1);
      return entry !== undefined && unsent.stored(entry);
    },
    /** The newest words still waiting for a file. */
    waiting: (path: string): Entry | undefined => unsent.list(path).at(-1),
    /** The page was given these words, which the server holds. */
    saw(path: string, text: string): void {
      known.set(path, text);
      confirmed.set(path, text);
    },
    /** The page was given these words, which are still waiting. */
    showed: (path: string, text: string): void => { known.set(path, text); },
  };
}
