// Words this page has not yet seen the server take, kept in the browser's storage. Each revision
// has a key of its own, so one tab can take away what it has sent and never another's newer words.

export type Kind = 'chapter' | 'aux' | 'json';

export interface Entry {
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
  /** The entry with every version sent for it since it was made. */
  refreshed(entry: Entry): Entry;
  /** Whether this revision is in the browser's storage, and so outlives the page. */
  stored(entry: Entry): boolean;
  hasUnstored(): boolean;
}

const PREFIX = 'neo-unsent:';
const SENT_KEPT = 8;

const keyOf = (entry: Entry) => `${PREFIX}${entry.path}#${entry.by}.${entry.n}`;
const sameRun = (a: Entry, b: Entry) => a.path === b.path && a.by === b.by;

export function createUnsent(storage: UnsentStorage | null, { session, clock = Date.now }: { session: string; clock?: () => number }): Unsent {
  /** Revisions the storage refused. */
  const held = new Map<string, Entry>();
  let n = 0;

  function all(): Map<string, Entry> {
    const found = new Map<string, Entry>();
    const keys = Array.from({ length: storage?.length ?? 0 }, (_, i) => storage!.key(i));
    for (const key of keys) {
      if (!key?.startsWith(PREFIX)) continue;
      try {
        const entry = JSON.parse(storage!.getItem(key)!) as Entry;
        if (typeof entry?.words === 'string' && typeof entry.path === 'string') found.set(key, entry);
      } catch (err) {
        console.error('unsent words that cannot be read are left in the browser', key, err);
      }
    }
    return new Map([...found, ...held]);
  }

  function put(entry: Entry): boolean {
    const key = keyOf(entry);
    try {
      if (!storage) throw new Error('this browser has no storage');
      storage.setItem(key, JSON.stringify(entry));
      held.delete(key);
      return true;
    } catch (err) {
      console.warn('the browser did not keep unsent words', key, err);
      held.set(key, entry);
      return false;
    }
  }

  function remove(key: string): void {
    held.delete(key);
    try {
      storage?.removeItem(key);
    } catch (err) {
      console.error('sent words could not be taken out of the browser', key, err);
    }
  }

  function removeWhere(fits: (entry: Entry) => boolean): void {
    for (const [key, entry] of all()) if (fits(entry)) remove(key);
  }

  const drop = (done: Entry) => removeWhere((entry) => sameRun(entry, done) && entry.n <= done.n);

  return {
    add({ kind, path, words, base }) {
      const replaced = [...all()].filter(([, old]) => old.path === path && (old.by === session || old.words === words || old.words === base));
      const sent = [...new Set(replaced.flatMap(([, old]) => old.sent))].slice(-SENT_KEPT);
      // built on words still waiting: the server never confirmed those, so their base stands
      const built = replaced.find(([, old]) => old.words === base);
      n += 1;
      const entry: Entry = { kind, path, words, base: built ? built[1].base : base, at: clock(), by: session, n, sent };
      const durable = put(entry);
      // what is stored already stays until the newer words are stored too
      if (durable) for (const [key] of replaced) remove(key);
      return { entry, durable };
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
      for (const later of all().values()) {
        if (sameRun(later, entry) && later.n >= entry.n) put({ ...later, sent: add(later.sent) });
      }
    },
    confirm(path, upto, words) {
      removeWhere((entry) => entry.path === path && entry.by === session && entry.n <= upto);
      for (const [, same] of all()) if (same.path === path && same.words === words) drop(same);
    },
    drop,
    // `note` reaches the stored copies, not an object a waiting save already holds
    refreshed(entry) {
      const later = [...all().values()].filter((e) => sameRun(e, entry) && e.n >= entry.n);
      return { ...entry, sent: [...new Set([...entry.sent, ...later.flatMap((e) => e.sent)])].slice(-SENT_KEPT) };
    },
    stored: (entry) => !held.has(keyOf(entry)),
    hasUnstored: () => held.size > 0,
  };
}
