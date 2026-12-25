// Random histories of three tabs on one book, two of them in one browser: typing, saving, the
// connection dropping, answers lost after the server has acted, reloads, a full storage, chapters
// added, deleted and restored from a snapshot, the book deleted, and each other's changes. Whatever happens, every word a page
// was given to keep is on the server where the writer can see it, or the page said it was lost, or
// the writer deleted it with the word on the screen.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebStore } from '../../../src/web/store.ts';
import { load, memoryStorage, net, testServer, type TestServer } from './store-support.ts';

/** `NEO_HISTORY_SEED=<n>` plays that one history again. */
const ONLY = process.env.NEO_HISTORY_SEED;
/** `NEO_HISTORY_FROM=<n>` plays the ones from there on, for a longer search. */
const FROM = Number(process.env.NEO_HISTORY_FROM ?? 1);
const HISTORIES = Number(process.env.NEO_HISTORY_COUNT ?? 200);
const ACTIONS = 22;
const SERVERS = 8;

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What the window holds of one chapter: the text on the page, and what it last knew was saved. */
interface Chapter { text: string; known: string | undefined }

/** How often each history reached the cases it is there to reach. */
interface Reached { conflicts: number; keptOnClose: number; lostAnswers: number; lostWords: number; parked: number; chaptersDeleted: number; booksDeleted: number; savedAfterDelete: number; restored: number }

const words = (text: string): string[] => text.match(/\[w\d+\]/g) ?? [];
/** A refusal the page shows or retries: the server out of reach. Anything else fails the history. */
const offline = (err: unknown) => {
  const { name, cause, message } = err as Error;
  if (name === 'SyncOffline' || (cause as Error | undefined)?.name === 'SyncOffline' || /\[store:unreadable\]/.test(message)) return;
  throw err;
};
/** A chapter its list still names, whose file is gone: another tab is deleting it. */
const unreadable = (err: unknown) => { if ((err as { code?: string }).code !== 'not_found') throw err; };

/**
 * A storage too full for words, with room for the hundred letters that say a delete is not finished.
 * Without that room, a line that drops just as a delete is half done, on a page that then closes, can
 * leave another tab's new chapter in the folder of a deleted book: nothing covers that.
 */
function fullForWords() {
  const storage = memoryStorage();
  const { setItem } = storage;
  storage.setItem = (key, value) => setItem.call(key.includes('!gone#') ? { ...storage, full: false } : storage, key, value);
  return storage;
}

/** One tab: its browser's storage outlives each load of the page. */
function browser(server: TestServer, name: string, book: string, reached: Reached, storage = fullForWords()) {
  let loads = 0;
  let network = net();
  let neo: ReturnType<typeof createWebStore>;
  let writes: ReturnType<typeof load>['writes'];
  let online = () => true;
  let unsent: ReturnType<typeof load>['unsent'];
  let chapters = new Map<string, Chapter>();
  const loose: Promise<unknown>[] = [];
  /** Words the page was told are not kept. */
  const lost = new Set<string>();
  /** Words that were on this page in a chapter its writer deleted. */
  const dropped = new Set<string>();
  /** What went wrong in something nobody waited for. */
  const failures: unknown[] = [];
  /** The last text this browser's pages showed of each chapter, as its snapshots have it. */
  const snapshots = new Map<string, string>();
  /** Chapters the page had let go of and has again, until its list is saved (src/web/page.ts puttingBack). */
  const restoring = new Set<string>();
  /** Chapters this page deleted: its list leaves them out until the server's names one again, put back elsewhere. */
  const letGo = new Set<string>();
  /** Changes to the list on their way: the window has one list, which holds them all. */
  const changing: ((order: string[]) => string[])[] = [];
  let twins = 0;
  let removing = 0;
  /** Deletes of a chapter's file, by chapter. */
  const goingFiles = new Map<string, Promise<unknown>>();

  const look = async (id: string) => {
    const text = await neo.readChapter(book, id);
    chapters.set(id, { text, known: text });
    snapshots.set(id, text);
  };

  /** A reload only works with the server there, which is where the page comes from. */
  async function open(): Promise<void> {
    network = net();
    loads += 1;
    const page = load(server, { storage, network, session: `${name}${loads}`, putBack: (path) => restoring.has(path.slice(`${book}/chapters/`.length, -5)) });
    ({ writes, unsent } = page);
    online = () => page.files.online;
    unsent.beat();
    neo = createWebStore({ files: page.files, writes, t: (s) => s, freshFor: 0, notify: (n) => page.notices.push(n) });
    chapters = new Map();
    restoring.clear();
    letGo.clear();
    await neo.readLibrary();
    const meta = await neo.readBookMeta(book);
    // a book that is gone is off the shelf: there is nothing to open. A chapter that cannot be read is not shown
    for (const id of (meta?.chapterOrder ?? []) as string[]) await look(id).catch(unreadable);
  }

  /** As flushAllSaves and keepUnsavedWords: the list goes too, if it names a chapter it did not. */
  async function leave(): Promise<void> {
    for (const [id, c] of chapters) {
      if (c.text === c.known) continue;
      const kept = neo.keepUnsaved!(book, id, c.text) as { saved?: true; file?: string; lost?: true };
      if (kept.lost) { reached.lostWords += 1; for (const w of words(c.text)) lost.add(w); }
      if (kept.file) reached.keptOnClose += 1;
    }
    const back = [...restoring];
    restoring.clear();
    chapters = new Map(); // nothing is typed in a book that is being left
    if (back.length) await relist((order) => [...order, ...back]).catch(offline);
  }

  async function close(): Promise<void> {
    network.down(); // what the old page still had in the air goes no further
    await Promise.allSettled(loose.splice(0));
    await leave();
    unsent.rest();
  }

  async function reload(): Promise<void> {
    await close();
    await open();
  }

  /** As app/saving.js persistChapter: another device's words get a chapter of their own first. */
  async function save(id: string): Promise<void> {
    await goingFiles.get(id);
    const c = chapters.get(id);
    if (!c) return; // deleted, or the book left, while this waited
    const html = c.text;
    let answer = await neo.writeChapter(book, id, html, c.known) as true | { conflict: string };
    for (let tries = 0; answer !== true && tries < 3; tries++) {
      reached.conflicts += 1;
      const theirs = answer.conflict;
      c.known = theirs;
      if (words(theirs).some((w) => !html.includes(w))) await keepTheirs(id, theirs);
      answer = await neo.writeChapter(book, id, html, theirs) as true | { conflict: string };
    }
    if (answer === true) { c.known = html; snapshots.set(id, html); }
    if (answer === true && await server.text(`${book}/chapters/${id}.html`) === null) reached.savedAfterDelete += 1;
  }

  /** A restored chapter joins the list once its own save has landed. */
  async function saveAndName(id: string): Promise<void> {
    await save(id);
    if (!restoring.has(id)) return;
    await relist((order) => [...order, id]);
    restoring.delete(id);
  }

  async function keepTheirs(after: string, theirs: string): Promise<void> {
    const twin = `${after}-${name}${loads}t${++twins}`;
    chapters.set(twin, { text: theirs, known: undefined });
    await neo.writeChapter(book, twin, theirs);
    chapters.get(twin)!.known = theirs;
    await relist((order) => [...order, twin]);
  }

  /** As app/saving.js saveMeta: what the list lets go of is named in it. */
  async function relist(change: (order: string[]) => string[]): Promise<void> {
    changing.push(change);
    try { await saveList(); } finally { changing.splice(changing.indexOf(change), 1); }
  }

  async function saveList(): Promise<void> {
    for (let tries = 0; tries < 5; tries++) {
      const meta = await neo.readBookMeta(book);
      if (!meta) return; // the book is gone
      const was = meta.chapterOrder as string[];
      if (online()) for (const id of was) letGo.delete(id);
      const order = [...new Set(changing.reduce((ids, change) => change(ids), was))].filter((id) => !letGo.has(id)); // the list read again may be this page's own, waiting, with the change in it
      const removed = [...(meta.removedChapters ?? []) as string[], ...was].filter((id) => !order.includes(id));
      Object.assign(meta, { chapterOrder: order, removedChapters: [...new Set(removed)] });
      if (typeof await neo.writeBookMeta(book, meta, [...was, ...order]) === 'string') return;
    }
  }

  /** The app sends a new chapter and the list that names it in either order. */
  async function add(word: string, chapterFirst = false): Promise<void> {
    const id = `new-${name}${loads}t${++twins}`;
    const c: Chapter = { text: `<p>${word}</p>`, known: undefined };
    chapters.set(id, c);
    if (chapterFirst) await save(id);
    await relist((order) => [...order, id]);
    if (chapters.has(id)) await save(id); // it may be deleted again by now
  }

  /** As app/vim.js deleteChapterQuiet: the list lets go of the chapter before its file goes. */
  async function removeChapter(id: string): Promise<void> {
    const c = chapters.get(id)!;
    chapters.delete(id);
    snapshots.set(id, c.text);
    restoring.delete(id);
    letGo.add(id);
    for (const w of words(c.text + (c.known ?? ''))) dropped.add(w);
    reached.chaptersDeleted += 1;
    removing += 1;
    try {
      await relist((order) => order.filter((other) => other !== id));
      // as deleteChapterFile: one that is in the book again by now keeps its file, and its next save waits for this
      if (chapters.has(id)) return;
      const going = neo.deleteChapter(book, id, [c.known]);
      goingFiles.set(id, going.catch(() => {}));
      await going;
    } finally {
      removing -= 1;
    }
  }

  /**
   * As app/saving.js restoreSnapshot, of a chapter somebody has deleted: its file is written before the
   * list names it. A page that shows it with words unsaved never let go of it. Answers with its words.
   */
  async function restore(pick: <T>(list: T[]) => T): Promise<string[]> {
    const meta = await neo.readBookMeta(book);
    if (!meta) return [];
    const [order, removed] = [meta.chapterOrder, meta.removedChapters ?? []] as string[][];
    const could = removed!.filter((id) => !order!.includes(id) && snapshots.has(id) && chapters.get(id)?.text === chapters.get(id)?.known);
    if (!could.length) return [];
    const id = pick(could);
    const text = snapshots.get(id)!;
    restoring.add(id);
    letGo.delete(id);
    chapters.set(id, { text, known: chapters.get(id)?.known });
    await saveAndName(id);
    reached.restored += 1;
    return words(text);
  }

  /** From the shelf, so the book has been left first. */
  async function removeBook(): Promise<void> {
    await leave();
    if (await neo.deleteBook(book)) reached.booksDeleted += 1;
  }

  const dirty = () => [...chapters].filter(([, c]) => c.text !== c.known).map(([id]) => id);

  return {
    storage,
    lost,
    dropped,
    add,
    removeChapter,
    removeBook,
    restore,
    /** The writer, or another device, does not wait for it. */
    aside: (going: Promise<unknown>) => {
      loose.push(going.catch((err) => { try { offline(err); } catch (unexpected) { failures.push(unexpected); } }));
    },
    failures,
    open,
    reload,
    close,
    save: saveAndName,
    /** A delete made here has not reached the server, or not all of it. */
    deleting: () => removing > 0 || Object.keys(storage.dump()).some((key) => /(!gone|book\.json)#/.test(key)),
    dirty,
    ids: () => [...chapters.keys()],
    type(id: string, word: string): void { const c = chapters.get(id)!; c.text += `<p>${word}</p>`; },
    look: async (id: string) => { const c = chapters.get(id)!; if (c.text === c.known) await look(id).catch(unreadable); },
    down: () => network.down(),
    up: () => network.up(),
    loseNext: () => network.loseAnswer((method) => { if (method !== 'PUT') return false; reached.lostAnswers += 1; return true; }),
    resend: () => writes.resend(),
    /** The timer's resend, which goes on while the writer does. */
    resendAside: () => { loose.push(writes.resend()); },
    async settle(): Promise<void> {
      network.up();
      storage.full = false;
      await Promise.allSettled(loose.splice(0));
      // a lost answer still armed takes one round
      for (let round = 0; round < 3; round++) for (const id of dirty()) await saveAndName(id).catch(offline);
      await writes.resend();
      await reload();
      await writes.resend();
    },
  };
}

type Tab = ReturnType<typeof browser>;
interface Turn { pick<T>(list: T[]): T; tabs: Tab[]; all: Tab[]; type(): void; word(): string }

/** Each thing a writer or the phone can do, with its share of the turns. */
const ACTS: [share: number, act: (one: Tab, turn: Turn) => unknown][] = [
  [0.24, (_, turn) => turn.type()],
  [0.22, (one, turn) => (one.dirty().length ? one.save(turn.pick(one.dirty())) : undefined)],
  [0.07, (one) => one.down()],
  [0.08, (one) => one.up()],
  [0.06, (one) => one.loseNext()],
  [0.08, (one) => one.reload()],
  [0.04, (one) => one.resend()],
  [0.03, (one) => one.resendAside()],
  [0.02, (one) => { one.storage.full = !one.storage.full; }],
  // a tab closed for good: what it kept is for some other load of its browser to send
  [0.03, (one, { tabs }) => (tabs.length > 1 ? (tabs.splice(tabs.indexOf(one), 1), one.close()) : undefined)],
  [0.03, (one, turn) => (one.ids().length ? one.look(turn.pick(one.ids())) : undefined)],
  [0.02, (one, turn) => (one.ids().length ? one.add(turn.word()) : undefined)],
  [0.01, (one, turn) => (one.ids().length ? one.aside(one.add(turn.word())) : undefined)],
  [0.015, (one, turn) => (one.ids().length ? one.removeChapter(turn.pick(one.ids())) : undefined)],
  [0.005, (one, turn) => (one.ids().length ? one.aside(one.removeChapter(turn.pick(one.ids()))) : undefined)],
  [0.005, (one) => one.removeBook()],
  // and as another tab adds a chapter to it
  [0.015, (one, turn) => {
    one.aside(one.removeBook());
    for (const other of turn.tabs) if (other !== one && other.ids().length) other.aside(other.add(turn.word(), true));
  }],
  // often of a chapter that has only just been deleted, here or in another tab, its delete done or still going on
  [0.03, async (one, { all, tabs, pick }) => {
    const deleter = pick(tabs);
    const going = deleter.ids().length ? deleter.removeChapter(pick(deleter.ids())) : Promise.resolve();
    if (pick([true, false])) await going; else deleter.aside(going);
    const settled = !all.some((other) => other.deleting());
    const back = await one.restore(pick);
    // with no other delete on its way when it was put back, its words are the book's again
    if (settled) for (const other of all) for (const w of back) other.dropped.delete(w);
  }],
];

async function act(one: Tab, roll: number, turn: Turn): Promise<void> {
  let from = 0;
  for (const [share, run] of ACTS) {
    from += share;
    if (roll < from) { await run(one, turn); return; }
  }
}

/** The words the writer can find: in the book, in a deleted book, or kept aside. A chapter the list let go of is not looked at. */
async function seen(server: TestServer, book: string, reached: Reached): Promise<Set<string>> {
  const list = await server.json(`${book}/book.json`);
  const shown = (p: string) => {
    if (p.startsWith(`Unsaved/${book}-`) || p.startsWith(`Deleted Books/${book}/`) || p.startsWith(`Deleted Books/${book}-`)) return true;
    return p.startsWith(`${book}/chapters/`) && list !== null && !(list.removedChapters ?? []).includes(p.slice(`${book}/chapters/`.length, -5));
  };
  const paths = (await server.paths()).filter(shown);
  reached.parked += paths.filter((p) => p.startsWith('Unsaved/')).length;
  return new Set((await Promise.all(paths.map((p) => server.text(p)))).flatMap((text) => words(text ?? '')));
}

async function history(server: TestServer, seed: number, reached: Reached): Promise<void> {
  const next = random(seed);
  const pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)]!;
  const book = `book-h${seed}`;
  await server.put(`${book}/chapters/ch-1.html`, '<p>One.</p>');
  await server.put(`${book}/chapters/ch-2.html`, '<p>Two.</p>');
  await server.put(`${book}/book.json`, JSON.stringify({ id: book, title: 'Tide', author: 'A. Writer', chapterOrder: ['ch-1', 'ch-2'] }));
  const phone = fullForWords();
  const browsers = [browser(server, 'a', book, reached, phone), browser(server, 'b', book, reached, phone), browser(server, 'c', book, reached)];
  for (const one of browsers) await one.open();

  const tabs = [...browsers];
  const typed: string[] = [];
  for (let step = 0; step < ACTIONS; step++) {
    const one = pick(tabs);
    try {
      const word = () => { typed.push(`[w${seed * 100_000 + typed.length}]`); return typed.at(-1)!; };
      await act(one, next(), { pick, tabs, all: browsers, word, type: () => {
        const ids = one.ids().filter((id) => /^(ch|new)-\w+$/.test(id));
        if (ids.length) one.type(pick(ids), word());
      } });
    } catch (err) {
      offline(err);
    }
  }
  for (const one of tabs) await one.settle();
  // and the closed tabs' browsers are opened once more
  for (const gone of browsers.filter((one) => !tabs.includes(one))) {
    gone.storage.full = false;
    await gone.open();
    await gone.resend();
  }

  assert.deepEqual(browsers.flatMap((one) => one.failures), [], `seed ${seed}: a delete or a new chapter failed (NEO_HISTORY_SEED=${seed})`);
  const held = await seen(server, book, reached);
  const missing = typed.filter((w) => !held.has(w) && !browsers.some((one) => one.lost.has(w) || one.dropped.has(w)));
  assert.deepEqual(missing, [], `seed ${seed}: words neither on the server nor reported lost (NEO_HISTORY_SEED=${seed})`);
  const waiting = browsers.flatMap((one) => Array.from({ length: one.storage.length }, (_, i) => one.storage.key(i)!)).filter((k) => k.startsWith('neo-unsent:'));
  assert.deepEqual(waiting, [], `seed ${seed}: words still waiting after everything was sent (NEO_HISTORY_SEED=${seed})`);
}

test('however three tabs type, drop, reload and collide, no word is gone without the page saying so', { timeout: 120_000 }, async (t) => {
  for (const level of ['warn', 'error', 'debug'] as const) t.mock.method(console, level, () => {});
  const reached: Reached = { conflicts: 0, keptOnClose: 0, lostAnswers: 0, lostWords: 0, parked: 0, chaptersDeleted: 0, booksDeleted: 0, savedAfterDelete: 0, restored: 0 };
  const seeds = ONLY ? [Number(ONLY)] : Array.from({ length: HISTORIES }, (_, i) => FROM + i);
  const servers = await Promise.all(Array.from({ length: Math.min(SERVERS, seeds.length) }, () => testServer(t, { apart: true })));
  await Promise.all(servers.map(async (server, lane) => {
    for (let i = lane; i < seeds.length; i += servers.length) {
      try {
        await history(server, seeds[i]!, reached);
      } catch (err) {
        throw new Error(`seed ${seeds[i]} failed (NEO_HISTORY_SEED=${seeds[i]}): ${(err as Error).stack}`, { cause: err });
      }
    }
  }));
  if (process.env.NEO_HISTORY_COUNT) console.info(JSON.stringify(reached));
  if (ONLY) return;
  // the histories are only worth their time if they reach the hard cases
  for (const [what, count] of Object.entries(reached)) assert.ok(count > 0, `no history reached: ${what}`);
});
