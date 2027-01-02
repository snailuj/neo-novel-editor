// Words this page has not yet seen the server take, kept in the browser's storage. Each revision
// has a key of its own, so one tab can take away what it has sent and never another's newer words.

/**
 * `gone`: no words, but a delete still to be finished. For a chapter `words` lists the versions of its
 * file that the page had shown, and `base` is what the file held if that may have to go back; for a
 * book `words` is the folder that the rest of its files go to.
 */
export type Kind = 'chapter' | 'aux' | 'json' | 'gone';

export interface Entry {
  /** The shape's number. An entry with none is from before there was one. */
  v?: 1;
  kind: Kind;
  path: string;
  words: string;
  /** What the page believed the server held when the words were written; null for no file. */
  base: string | null;
  at: number;
  /** The page load that wrote it, and that load's count. */
  by: string;
  n: number;
  /** Versions sent for this path since it was last confirmed: one of them there is this page's own. */
  sent: string[];
  /** To go in a file of their own: another text took their place, or an older build kept them and what they were built on is not known. */
  adrift?: true;
}

export type UnsentStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export interface Unsent {
  /** `durable` false: held by this page only, and gone with it. */
  add(words: Pick<Entry, 'kind' | 'path' | 'words' | 'base'>): { entry: Entry; durable: boolean };
  /** The newest revision each page load holds for each path, oldest first. */
  list(path?: string): Entry[];
  note(entry: Entry, version: string): void;
  /** The server holds `words`: this page's revisions up to `upto` go, and any copy of the words. */
  confirm(path: string, upto: number, words: string): void;
  /** This revision is dealt with, and the older ones from the same page load with it. */
  drop(entry: Entry): void;
  /** This revision is no longer this page load's to replace, nor what its file goes on from: it waits as one adrift does. */
  leave(entry: Entry): void;
  /** The entry with every version sent for it since it was made. */
  refreshed(entry: Entry): Entry;
  /** Whether this revision is in the browser's storage, and so outlives the page. */
  stored(entry: Entry): boolean;
  /** Whether there are words that would go with the page. */
  hasUnstored(): boolean;
  /** How many entries hold something this build cannot read. */
  unreadable(): number;
  /** This page load is open: said again every so often, so its words are left to it. */
  beat(): void;
  /** Looks at who else is there and what they hold: for the timer that beats, about four times a minute. */
  look(): void;
  /** This page load is closing. */
  rest(): void;
  /** Whether these are fresh words of another page load that is still there to send them itself. */
  leftTo(entry: Entry): boolean;
  /** Asks the other page loads to beat, waits, and takes those that did not for gone. */
  rollCall(wait: () => Promise<void>): Promise<void>;
  /** A change another page made to the storage. */
  heard(change: { key: string | null }): void;
}

const PREFIX = 'neo-unsent:';
const ALIVE = 'neo-alive:';
const ASK = 'neo-alive-ask';
/** Looks that find a page or its words unchanged before they are taken for left behind: about a minute's. */
const LOOKS = 4;
const SENT_KEPT = 8;

const keyOf = (entry: Entry) => `${PREFIX}${entry.path}#${entry.by}.${entry.n}`;
const sameRun = (a: Entry, b: Entry) => a.path === b.path && a.by === b.by;

/** An entry as this build writes it, an older one with what it lacks filled in, or null. */
export function shaped(key: string, value: any): Entry | null {
  if (typeof value?.words === 'string' && typeof value.path === 'string' && (value.v ?? 1) === 1) return { ...value, sent: value.sent ?? [] };
  if (typeof value?.html !== 'string') return null;
  const path = typeof value.bookId === 'string' && typeof value.chId === 'string' ? `${value.bookId}/chapters/${value.chId}.html` : key.slice(PREFIX.length).split('#')[0];
  return { kind: 'chapter', path, words: value.html, base: null, at: Number(value.at) || 0, by: key, n: 0, sent: [], adrift: true };
}

export function createUnsent(storage: UnsentStorage | null, { session, clock = Date.now }: { session: string; clock?: () => number }): Unsent {
  /** Revisions as they are where the storage refused them, or refused the last thing learned of them. */
  const held = new Map<string, Entry>();
  /** Those whose words are nowhere but in `held`. */
  const unkept = new Set<string>();
  const strange = new Set<string>();
  let n = 0;

  const keys = (prefix: string) => Array.from({ length: storage?.length ?? 0 }, (_, i) => storage!.key(i)).filter((key): key is string => Boolean(key?.startsWith(prefix)));

  function read(key: string): Entry | null {
    let entry: Entry | null = null;
    let cause: unknown;
    try { entry = shaped(key, JSON.parse(storage!.getItem(key)!)); } catch (err) { cause = err; }
    if (!entry && !strange.has(key)) {
      strange.add(key);
      console.error('unsent words that cannot be read are left in the browser', key, cause ?? 'not a shape this build knows');
    }
    return entry;
  }

  function all(): Map<string, Entry> {
    const found = new Map<string, Entry>();
    for (const key of keys(PREFIX)) {
      const entry = read(key);
      if (entry) found.set(key, entry);
    }
    return new Map([...found, ...held]);
  }

  /** False when the storage refuses it, and then this page holds it. */
  function put(key: string, entry: Entry): boolean {
    try {
      if (!storage) throw new Error('this browser has no storage');
      storage.setItem(key, JSON.stringify(entry));
      held.delete(key);
      unkept.delete(key);
      return true;
    } catch (err) {
      console.warn('the browser did not keep unsent words', key, err);
      held.set(key, entry);
      return false;
    }
  }

  function remove(key: string): void {
    held.delete(key);
    unkept.delete(key);
    try {
      storage?.removeItem(key);
    } catch (err) {
      console.error('sent words could not be taken out of the browser', key, err);
    }
  }

  /**
   * The newest words have first claim on the room, so they are written over ones they replace. That
   * write is all or nothing, where taking the older out first could lose both to a storage that takes nothing.
   * Answers with the name they are under.
   */
  function putOver(older: string[], key: string, entry: Entry): string | null {
    const text = JSON.stringify(entry);
    for (const old of older) {
      if (typeof storage?.getItem(old) !== 'string') continue;
      try { storage.setItem(old, text); } catch { continue; } // `put` has said that the browser is full
      storage.removeItem(old);
      if (put(key, entry)) return key;
      storage.setItem(old, text); // their own name is a letter too long: any will do, and this fitted a moment ago
      held.delete(key);
      return old;
    }
    return null;
  }

  function removeWhere(fits: (entry: Entry) => boolean): void {
    for (const [key, entry] of all()) if (fits(entry)) remove(key);
  }

  const drop = (done: Entry) => removeWhere((entry) => sameRun(entry, done) && entry.n <= done.n);

  // Whether a page is alive is told by its beat changing, never by the time: a phone's clock can be
  // put back or forward by hours while its pages are open, and stands still while it sleeps.
  const beatOf = (load: string) => storage?.getItem(ALIVE + load) ?? null;
  let beats = 0;
  function beat(): void {
    beats += 1;
    try { storage?.setItem(ALIVE + session, `${clock()}.${beats}`); } catch (err) { console.warn('other pages are not told this one is open', err); }
  }

  /** What each other page's beat and each of its entries was at the last look, and how many looks in a row since the first found it so. */
  let watched = new Map<string, { was: string; looks: number }>();
  function look(): void {
    const now = new Map<string, { was: string; looks: number }>();
    const see = (key: string, is: string) => {
      const before = watched.get(key);
      now.set(key, { was: is, looks: before?.was === is ? before.looks + 1 : 0 });
    };
    for (const key of keys(ALIVE)) see(key, storage!.getItem(key)!);
    for (const entry of all().values()) see(keyOf(entry), ''); // one may be stored under an older name
    watched = now;
  }
  const leftBehind = (key: string, is: string) => { const seen = watched.get(key); return seen !== undefined && seen.was === is && seen.looks >= LOOKS; };

  return {
    add({ kind, path, words, base }) {
      const replaced = [...all()].filter(([, old]) => old.path === path && !old.adrift && (old.by === session || old.words === words || old.words === base));
      const sent = [...new Set(replaced.flatMap(([, old]) => old.sent))].slice(-SENT_KEPT);
      // built on words still waiting: the server never confirmed those, so their base stands
      const built = replaced.find(([, old]) => old.words === base);
      n += 1;
      const entry: Entry = { v: 1, kind, path, words, base: built ? built[1].base : base, at: clock(), by: session, n, sent };
      const key = keyOf(entry);
      const older = replaced.map(([old]) => old);
      const under = put(key, entry) ? key : putOver(older, key, entry);
      if (!under) unkept.add(key);
      // what is stored already stays until the newer words are stored too
      for (const old of older) if (old !== under && (under || unkept.has(old))) remove(old);
      return { entry, durable: under !== null };
    },
    list(path) {
      const newest = new Map<string, Entry>();
      for (const entry of all().values()) {
        if (path !== undefined && entry.path !== path) continue;
        const run = `${entry.path}#${entry.by}`;
        if (!newest.has(run) || newest.get(run)!.n < entry.n) newest.set(run, entry);
      }
      return [...newest.values()].sort((a, b) => a.at - b.at);
    },
    note(entry, version) {
      const add = (sent: string[]) => [...sent.filter((v) => v !== version), version].slice(-SENT_KEPT);
      entry.sent = add(entry.sent);
      for (const [key, later] of all()) {
        if (sameRun(later, entry) && later.n >= entry.n) put(key, { ...later, sent: add(later.sent) });
      }
    },
    confirm(path, upto, words) {
      removeWhere((entry) => entry.path === path && entry.by === session && entry.n <= upto);
      for (const [, same] of all()) if (same.path === path && same.words === words) drop(same);
    },
    drop,
    leave(entry) {
      const left: Entry = { ...entry, by: `${entry.by}~${entry.n}`, adrift: true };
      const key = keyOf(left);
      const kept = put(key, left);
      drop(entry);
      if (!kept && !put(key, left)) unkept.add(key); // now that there is the room of the one it was
    },
    // `note` reaches the stored copies, not an object a waiting save already holds
    refreshed(entry) {
      const later = [...all().values()].filter((e) => sameRun(e, entry) && e.n >= entry.n);
      return { ...entry, sent: [...new Set([...entry.sent, ...later.flatMap((e) => e.sent)])].slice(-SENT_KEPT) };
    },
    stored: (entry) => !unkept.has(keyOf(entry)),
    hasUnstored: () => [...unkept].some((key) => held.get(key)?.kind !== 'gone'),
    unreadable: () => keys(PREFIX).filter((key) => !read(key)).length,
    beat,
    look,
    rest: () => storage?.removeItem(ALIVE + session),
    leftTo(entry) {
      const last = beatOf(entry.by);
      if (entry.by === session || last === null) return false;
      return !leftBehind(keyOf(entry), '') && !leftBehind(ALIVE + entry.by, last);
    },
    async rollCall(wait) {
      const others = () => keys(ALIVE).map((key) => key.slice(ALIVE.length)).filter((load) => load !== session);
      const before = new Map(others().map((load) => [load, beatOf(load)]));
      if (!before.size) return;
      try { storage!.setItem(ASK, `${clock()} ${session}`); } catch (err) { console.warn('the other pages could not be asked for', err); return; }
      await wait();
      for (const [load, last] of before) if (beatOf(load) === last) storage!.removeItem(ALIVE + load);
    },
    heard: ({ key }) => { if (key === ASK) beat(); },
  };
}
