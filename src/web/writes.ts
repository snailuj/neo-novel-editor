// Every write the page asks for: kept in the browser first, then sent. A save, a resend and a
// leaving page go the same way, one at a time for each file.
import { blobId } from '../store/sync/blob.ts';
import { createAside, letGo, listOf, type Aside } from './aside.ts';
import { Refusal, SyncOffline, type ServerFiles } from './files.ts';
import { sendJson, type JsonSent, type Live } from './send-json.ts';
import { chapterDiverged, decode, encode, hasWords } from './text.ts';
import type { Entry, Unsent } from './unsent.ts';

/**
 * `parked`: words of this browser are in `file`. `kept`: the server's words were, before ours went over them.
 * `chapter-gone`, `book-gone`: this browser's words are there because the place they were typed in was deleted;
 * for a book, `file` is how the names of its files begin. `undeleted`: the book named `file` is still on the
 * shelf; `half-deleted`: so it is, and part of it may have moved. `name`: the book's title.
 */
export interface Notice { kind: 'kept' | 'parked' | 'chapter-gone' | 'book-gone' | 'undeleted' | 'half-deleted'; path: string; file: string; name?: string }
/** Words the server will not take as they are. `name`: the title of their book. */
export interface Refused { kind: Entry['kind']; path: string; name: string; status: number; code: string; stored: boolean }
/** What the open page holds for a waiting file: `busy` while its own save is to come, `sending` the words a save of its own has set out with. */
export type PageState = (entry: Entry) => { busy: boolean; words?: string; sending?: string } | null | undefined;

export interface WriteOptions {
  files: ServerFiles;
  unsent: Unsent;
  notify(notice: Notice): void;
  page?: PageState;
  /** Whether the page is putting back a chapter it had let go of (page.ts). */
  putBack?(path: string): boolean;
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
  aside: Aside;
  look(path: string, attempt: number): Promise<{ bytes: Uint8Array; version: string } | null>;
  /** The server holds the words, wherever it was that they could go. */
  done(entry: Entry, there?: boolean): void;
  notify(notice: Notice): void;
  clock(): number;
}

export const MAX_TRIES = 5;
/** The attempt a send starts at: a live save looks first at what is held, a resend asks the server. */
export const HELD = 0;
export const SERVER = 1;

const GONE = '!gone';
const versionOf = (words: string) => blobId(encode(words));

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
  if (path.endsWith(GONE)) return 5; // once its list has let go of it, and nothing waits for it
  if (path.endsWith('/book.json')) return 1;
  if (path.endsWith('.json')) return 2;
  return path.includes('/chapters/') ? 4 : 3;
}

export function createWrites(options: WriteOptions) {
  const { files, unsent, notify, clock = Date.now, here = () => 'this browser' } = options;
  const lock = createLocks();
  const aside = createAside({ files, session: options.session, notify });
  /** Words the server refused, by file and page load: sent again only when they change, or by the next load. */
  const refused = new Map<string, { words: string; err: Refusal }>();
  const logged = new Set<string>();
  /**
   * Chapters whose save was answered with another device's words, and for how many more rounds of
   * `resend` they are left to the page, which gives those words a chapter and then saves again.
   */
  const answered = new Map<string, number>();
  /** The text the page was last given or gave, and the text the server was last seen to hold. */
  const known = new Map<string, string>();
  const confirmed = new Map<string, string>();
  /** Files whose confirmed text is not in them but in Unsaved. */
  const elsewhere = new Set<string>();
  /** Chapters this page is putting back and has saved or kept words for since. */
  const restored = new Set<string>();
  const changed = () => options.changed?.();

  function done(entry: Entry, there = true): void {
    confirmed.set(entry.path, entry.words);
    if (there) elsewhere.delete(entry.path); else elsewhere.add(entry.path);
    // another load's count says nothing about this one's revisions
    unsent.confirm(entry.path, entry.by === options.session ? entry.n : 0, entry.words);
    unsent.drop(entry);
  }

  const send: Send = {
    files,
    unsent,
    aside,
    look: (path, attempt) => (attempt === 0 ? files.read(path) : files.fetch(path)),
    done,
    notify,
    clock,
  };

  async function park(entry: Entry): Promise<void> {
    const file = await aside.park(entry.path, entry.at, entry.words);
    unsent.drop(entry);
    notify({ kind: 'parked', path: entry.path, file });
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
    if (!got.ok && got.status !== 412) throw new Refusal(entry.path, got);
    return got.ok;
  }

  /**
   * A file just written may have come after the last of its book was moved away, or after the list
   * let go of its chapter, where nobody would see it. Then the words are kept aside and it goes again.
   */
  async function strayed(entry: Entry, there: boolean, live: boolean): Promise<boolean> {
    if (there && !(live && files.missed)) return false;
    if (files.missed) await files.refresh();
    const fate = await aside.fate(entry, there, live);
    if (!fate) return false;
    await aside.setAside(entry, fate);
    const got = await files.remove(entry.path, blobId(encode(entry.words)));
    if (!got.ok) console.error('a file of a deleted book or chapter is left there', entry.path, got.status, got.code);
    return true;
  }

  /**
   * Sends a chapter or a page of notes. `diverged` says what happens to words on the server this
   * page has not seen: a value ends the send with it, undefined lets the write go over them.
   */
  async function sendText<T>(entry: Entry, from: number, diverged: (theirs: string) => Promise<T | undefined>): Promise<true | T> {
    const live = from === HELD;
    for (let attempt = from; attempt <= MAX_TRIES; attempt++) {
      const now = await send.look(entry.path, attempt);
      const verdict = judge(entry, now);
      // what is held decides nothing but a write, which the server checks
      if (attempt === HELD && verdict !== 'clear') continue;
      const fate = await aside.fate(entry, now !== null, live);
      if (fate) {
        // a file still there was missed by the delete, so what was saved in it before is in no deleted book
        await aside.setAside(now && fate === 'book' ? { ...entry, base: null } : entry, fate);
        done(entry, false);
        return true;
      }
      if (verdict === 'there') { done(entry); return true; }
      if (verdict === 'moved') {
        const ended = await diverged(decode(now!.bytes));
        if (ended !== undefined) return ended;
      }
      if (!await put(entry, now?.version ?? null)) continue;
      done(entry, !await strayed(entry, now !== null, live));
      return true;
    }
    throw new Error(`${entry.path}: keeps changing on the server`);
  }

  /** A chapter save the page is waiting on. `blind`: it named nothing it had seen, so it cannot be asked. */
  function saveChapter(entry: Entry, blind: boolean): Promise<true | { conflict: string }> {
    return sendText(entry, HELD, async (theirs) => {
      if (!blind) {
        known.set(entry.path, theirs);
        confirmed.set(entry.path, theirs);
        answered.set(entry.path, 2);
        return { conflict: theirs };
      }
      notify({ kind: 'kept', path: entry.path, file: await aside.park(entry.path, clock(), theirs) });
      return undefined;
    });
  }

  async function saveAux(entry: Entry): Promise<true | { kept: string }> {
    let kept = '';
    await sendText(entry, HELD, async (theirs) => {
      const path = await aside.createNew((n) => `${entry.path}.bak${n === 1 ? '' : n}`, theirs);
      kept = path.slice(path.lastIndexOf('/') + 1);
      return undefined;
    });
    return kept ? { kept } : true;
  }

  /**
   * The waiting entry, or the newer words the page shows in its place; null to leave it. Only this
   * page load's own words give way to what it shows: another load's may be nowhere else, and while
   * that load is there it sends them itself.
   */
  function current(entry: Entry): Entry | null {
    if (!unsent.list(entry.path).some((e) => e.by === entry.by && e.n === entry.n) || unsent.leftTo(entry)) return null;
    if (entry.by === options.session && answered.has(entry.path)) return null;
    const shown = options.page?.(entry);
    if (shown?.busy) return null;
    if (entry.by !== options.session || shown?.words === undefined || shown.words === entry.words) return entry;
    return unsent.add({ kind: entry.kind, path: entry.path, words: shown.words, base: entry.words }).entry;
  }

  /** Sends unless the server has refused these very words, and remembers a refusal. */
  async function unlessRefused<T>(entry: Entry, act: (entry: Entry) => Promise<T>): Promise<T> {
    const key = `${entry.path}#${entry.by}`;
    const was = refused.get(key);
    if (was?.words === entry.words) throw was.err;
    try {
      const sent = await act(entry);
      refused.delete(key);
      return sent;
    } catch (err) {
      if (err instanceof Refusal) refused.set(key, { words: entry.words, err });
      throw err;
    }
  }

  /**
   * A list names this chapter, and its file went in the same moment: the words go back unless others
   * are there by now, or wait here to.
   */
  async function makeAgain(path: string, words: string): Promise<void> {
    try {
      const got = await files.write(path, encode(words), null);
      if (!got.ok && got.status !== 412) throw new Refusal(path, got);
    } catch (err) {
      console.error('a chapter put back while it was deleted is still to be written', path, err);
      unsent.add({ kind: 'chapter', path, words, base: words });
    }
  }

  /**
   * Another device's delete of a chapter may have been on its way while this page put it back, and taken
   * the file just written. That device looks at the list after it deletes, and this page at the file
   * after the list has landed, so one of the two sees the other.
   */
  async function sendList(entry: Entry, live: Live | null): Promise<JsonSent> {
    const sent = await sendJson(send, entry, live);
    if (sent.done !== 'saved' || !entry.path.endsWith('/book.json')) return sent;
    // another tab may have found the chapter still listed, and forgotten the delete, while this list was in no storage it reads
    for (const chapter of letGo(entry.path, entry.words, entry.base)) if (!unsent.list(chapter + GONE).length) remember(chapter, []);
    for (const chapter of aside.landed(entry.path, entry.words)) {
      await lock(chapter, async () => {
        restored.delete(chapter);
        if (elsewhere.has(chapter) || own(chapter)) return; // its own save is still to come
        const words = confirmed.get(chapter);
        if (words !== undefined) await makeAgain(chapter, words);
      });
    }
    return sent;
  }

  async function sendWaiting(entry: Entry): Promise<void> {
    if (entry.adrift) {
      const now = await files.fetch(entry.path);
      if (now && decode(now.bytes) === entry.words) done(entry); else await park(entry);
    } else if (entry.kind === 'gone') await finishDelete(entry);
    else if (entry.kind === 'json') await sendList(entry, null);
    else await sendText(entry, SERVER, async () => { await park(entry); return true as const; });
  }

  async function resendOne(waiting: Entry): Promise<void> {
    const entry = current(waiting);
    if (entry) await unlessRefused(entry, sendWaiting);
  }

  /** Whether one file's failure is every file's: it said so itself, or the server gives no answer at all. */
  const away = async (err: unknown): Promise<boolean> => err instanceof SyncOffline && (err.whole || !await files.answers());

  /** `only`: a file, or with a closing slash every file of a book. */
  async function resend(only?: string): Promise<void> {
    if (only === undefined) for (const [path, rounds] of answered) if (rounds) answered.set(path, rounds - 1); else answered.delete(path);
    const wanted = (path: string) => only === undefined || path === only || (only.endsWith('/') && path.startsWith(only));
    for (const entry of unsent.list().filter((e) => wanted(e.path)).sort((a, b) => rank(a.path) - rank(b.path))) {
      try {
        await lock(entry.path, () => resendOne(entry));
      } catch (err) {
        if (await away(err)) { console.debug('not sent: the server does not answer', entry.path, err); break; }
        // tried again every few seconds: once is enough to say why
        const why = `${entry.path} ${(err as Error).message}`;
        console[logged.has(why) ? 'debug' : 'error']('waiting words were not sent', entry.path, err);
        logged.add(why);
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
    return lock(entry.path, () => unlessRefused(unsent.refreshed(entry), act)).finally(changed);
  }

  /** The page no longer means to delete this chapter, or it is deleted. `by`: only what that load remembers, and no text it still has to give back. */
  const settled = (path: string, by?: string) => {
    for (const entry of unsent.list(path + GONE)) if (by === undefined || (entry.by === by && entry.base === null)) unsent.drop(entry);
  };
  /**
   * A chapter's list lets go of it before its file goes, so a delete cut short between the two would
   * leave there, unseen, whatever another device had put in it. It is remembered until it is done.
   * `held`: what its file held when it went, while it is not known whether the list names it again.
   */
  const remember = (path: string, seen: string[], held: string | null = null) => {
    const before = unsent.list(path + GONE);
    const versions = new Set([...before.flatMap((entry) => JSON.parse(entry.words) as string[]), ...seen]);
    return unsent.add({ kind: 'gone', path: path + GONE, words: JSON.stringify([...versions]), base: held ?? before.find((entry) => entry.base !== null)?.base ?? null });
  };

  /** No version of this chapter's file is any longer one that a delete may take without a copy. */
  const unsee = (path: string) => {
    for (const entry of unsent.list(path + GONE)) {
      if (entry.words !== '[]') unsent.add({ kind: 'gone', path: entry.path, words: '[]', base: entry.base });
      if (entry.by !== options.session) unsent.drop(entry);
    }
  };

  /** Moves what is left of a deleted book after the rest of it (books.ts). */
  let sweep: (bookId: string, folder: string) => Promise<void> = async () => { throw new Error('nothing here moves books'); };
  /** Books this page is deleting now. */
  const leaving = new Set<string>();

  async function finishBook(entry: Entry, bookId: string): Promise<void> {
    if (leaving.has(bookId)) return;
    // with its list there the book is on the shelf: the delete never got so far, or was made again
    if (await files.fetch(`${bookId}/book.json`) === null) await sweep(bookId, JSON.parse(entry.words));
    unsent.drop(entry);
  }

  async function finishDelete(entry: Entry): Promise<void> {
    const path = entry.path.slice(0, -GONE.length);
    if (path.endsWith('/book.json')) return finishBook(entry, path.split('/')[0]!);
    if (aside.returning(path)) return; // what is left of it goes when the list names the chapter again
    const list = await files.fetch(listOf(path));
    const said = list && aside.listing(path, list);
    if (said === 'removed') await lock(path, () => discard(path, JSON.parse(entry.words)));
    else if (list && unsent.list(listOf(path)).length) return; // the list that lets go of it is still to be sent
    else if (said === 'listed' && entry.base !== null) await makeAgain(path, entry.base);
    unsent.drop(entry);
  }

  function relisted(path: string, words: string, base: string | null): void {
    const { out, named, back } = aside.relisted(path, words, base);
    for (const chapter of out) { const held = known.get(chapter); remember(chapter, held === undefined ? [] : [versionOf(held)]); }
    for (const chapter of named) settled(chapter, back.includes(chapter) ? undefined : options.session); // another tab may not have heard of the delete
  }

  /** The file is deleted, and held `words`. Another device may have put the chapter back just before: then it has them again. */
  async function unlessListed(path: string, words: string, seen: string[]): Promise<void> {
    let list;
    try { list = await files.fetch(listOf(path)); } catch (err) { remember(path, seen, words); throw err; }
    if (aside.listing(path, list) !== 'listed') return;
    if (unsent.list(listOf(path)).length) remember(path, seen, words); // it may be about to let go of the chapter
    else await makeAgain(path, words);
  }

  /** `seen`: the versions of the file that the page has shown, which are no loss. */
  async function discard(path: string, seen: string[]): Promise<true> {
    const unseen = (words: string) => hasWords(words) && !seen.includes(versionOf(words));
    const keep = async (kind: Notice['kind'], words: string, at: number) => {
      notify({ kind, path, file: await aside.park(path, at, words) });
    };
    confirmed.delete(path);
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
      if (got.ok) {
        await unlessListed(path, theirs!, seen);
        return true;
      }
      if (got.status !== 412) throw new Error(`${path}: the server refused the delete (${got.status} ${got.code})`);
    }
    throw new Error(`${path}: keeps changing on the server`);
  }

  /** This page's own words that wait for a file. */
  const own = (path: string) => unsent.list(path).find((entry) => entry.by === options.session);

  /** Keeps what a chapter shows in the browser without sending it; the entry it is under. */
  function hold(path: string, html: string): Entry {
    const mine = own(path);
    if (mine?.words === html) return mine;
    return unsent.add({ kind: 'chapter', path, words: html, base: mine?.words ?? known.get(path) ?? null }).entry;
  }

  /**
   * The page puts back a chapter it had let go of, by an undo or a restored snapshot. Until the list
   * names it a delete is still to be finished if this page dies, and then these words are not ones that
   * may go with the file. Words that waited before that are not what the chapter now goes on from.
   */
  function putBack(path: string, html: string): void {
    const back = aside.putsBack(path, !known.has(path) || Boolean(options.putBack?.(path))) || aside.returning(path); // the list may have gone first
    if (!back) { restored.delete(path); return; }
    const deleted = unsent.list(path + GONE).flatMap((entry) => JSON.parse(entry.words) as string[]);
    unsee(path);
    if (restored.has(path)) return;
    restored.add(path);
    const mine = own(path);
    if (mine && mine.words !== html && !deleted.includes(versionOf(mine.words))) unsent.leave(mine);
  }

  return {
    chapter(bookId: string, chId: string, html: string, expected?: string): Promise<true | { conflict: string }> {
      const path = chapterPath(bookId, chId);
      answered.delete(path);
      putBack(path, html);
      const base = expected ?? known.get(path) ?? null;
      const before = own(path);
      const saved = queue({ kind: 'chapter', path, words: html, base }, (entry) => saveChapter(entry, expected === undefined));
      // a save that waited its turn has just taken the place of what was kept since it was asked for
      const shown = before && options.page?.(before)?.words;
      if (shown !== undefined && shown !== html) hold(path, shown);
      return saved;
    },
    aux(bookId: string, name: string, html: string, expected?: string): Promise<true | { kept: string }> {
      const path = `${bookId}/${name}.html`;
      return queue({ kind: 'aux', path, words: html, base: expected ?? known.get(path) ?? null }, saveAux);
    },
    json(path: string, words: string, base: string | null, seen?: string[]): Promise<JsonSent> {
      if (path.endsWith('/book.json')) relisted(path, words, base);
      return queue({ kind: 'json', path, words, base }, (entry) => sendList(entry, { seen }));
    },
    /**
     * For a page that is closing or a book being left: keeps the words here unless the server has
     * them. `saved` also while the page's own save of them is on its way to a server that answers,
     * so nobody is told of a save that is only slow.
     */
    keep(bookId: string, chId: string, html: string): Kept {
      const path = chapterPath(bookId, chId);
      if (confirmed.get(path) === html && !own(path)) return { saved: true };
      const entry = hold(path, html);
      changed();
      if (!unsent.stored(entry)) return { lost: true };
      return files.online && options.page?.(entry)?.sending === html ? { saved: true } : { file: here() };
    },
    /** What a chapter shows while the writer types on: kept here, and sent only by a save or a later load. */
    snapshot(bookId: string, chId: string, html: string): void {
      const path = chapterPath(bookId, chId);
      putBack(path, html);
      // other words that wait would come back in place of these, though the server has these
      if (confirmed.get(path) !== html || own(path)) hold(path, html);
    },
    /** The chapter shows its saved words again, with no save to come: what was kept since is not to come back. */
    unsnap(bookId: string, chId: string, html: string): void {
      const path = chapterPath(bookId, chId);
      const mine = own(path);
      if (!mine) return;
      // where the server may have the undone words, or lacks the ones shown, those wait in their place for `resend`
      if (confirmed.get(path) === html && !mine.sent.includes(versionOf(mine.words))) unsent.drop(mine);
      else hold(path, html);
    },
    discardChapter(bookId: string, chId: string, seen: string[]): Promise<true> {
      const path = chapterPath(bookId, chId);
      const versions = seen.map(versionOf);
      aside.leaves(path);
      restored.delete(path);
      remember(path, versions);
      return lock(path, () => {
        known.delete(path); // made again by an undo, it starts from nothing
        return discard(path, versions);
      }).then((gone) => {
        // until the list is known to have let go of it, another device may still write there
        if (!unsent.list(listOf(path)).length) settled(path);
        return gone;
      }).finally(changed);
    },
    resend,
    sweeper(act: typeof sweep): void { sweep = act; },
    /**
     * Runs the end of a book's delete: its list is moved, then what came in too late to be in the
     * list. Cut short between the two, it is finished by a later resend, of this load or the next.
     */
    async leaveBook(bookId: string, folder: string, act: () => Promise<void>): Promise<void> {
      const path = `${bookId}/book.json`;
      unsent.add({ kind: 'gone', path: path + GONE, words: JSON.stringify(folder), base: null });
      leaving.add(bookId);
      try {
        await act();
        settled(path);
      } finally {
        leaving.delete(bookId);
      }
    },
    titled: aside.titled,
    /** The page was given or gave this book list. */
    showedList: (path: string, words: string): void => aside.showedList(path, words, !unsent.list(path).length),
    /** What there is to say of the words that wait: those that are to be sent, and those the server will not take. */
    waits(): { since: number | null; unstored: boolean; refused: Refused[] } {
      const list = unsent.list().filter((entry) => entry.kind !== 'gone');
      const errOf = ({ path, by }: Entry) => refused.get(`${path}#${by}`)?.err;
      const toSend = list.filter((entry) => !errOf(entry));
      return {
        // one from before the clock was put back has waited longest, though its time is the latest
        since: (toSend.find((entry) => entry.at > clock()) ?? toSend[0])?.at ?? null,
        unstored: toSend.some((entry) => !unsent.stored(entry)),
        refused: list.flatMap((entry) => {
          const err = errOf(entry);
          return err ? [{ kind: entry.kind, path: entry.path, name: aside.title(entry.path), status: err.status, code: err.code, stored: unsent.stored(entry) }] : [];
        }),
      };
    },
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
