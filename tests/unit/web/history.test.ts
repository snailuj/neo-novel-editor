// Random histories of two browsers on one book: typing, saving, the connection dropping, answers
// lost after the server has acted, reloads, a full storage, and each other's changes. Whatever
// happens, every word either page was given to keep is on the server or the page said it was lost.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebStore } from '../../../src/web/store.ts';
import { load, memoryStorage, net, testServer, type TestServer } from './store-support.ts';

/** `NEO_HISTORY_SEED=<n>` plays that one history again. */
const ONLY = process.env.NEO_HISTORY_SEED;
const HISTORIES = 200;
const ACTIONS = 24;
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
interface Reached { conflicts: number; keptOnReload: number; lostAnswers: number; lostWords: number; parked: number }

const words = (text: string): string[] => text.match(/\[w\d+\]/g) ?? [];
/** A refusal the page shows or retries: the server out of reach. Anything else fails the history. */
const offline = (err: unknown) => {
  const { name, cause, message } = err as Error;
  if (name === 'SyncOffline' || (cause as Error | undefined)?.name === 'SyncOffline' || /\[store:unreadable\]/.test(message)) return;
  throw err;
};

/** One browser: its storage outlives each load of the page. */
function browser(server: TestServer, name: string, book: string, reached: Reached) {
  const storage = memoryStorage();
  let loads = 0;
  let network = net();
  let neo: ReturnType<typeof createWebStore>;
  let writes: ReturnType<typeof load>['writes'];
  let chapters = new Map<string, Chapter>();
  const loose: Promise<unknown>[] = [];
  /** Words the page was told are not kept. */
  const lost = new Set<string>();
  let twins = 0;

  const look = async (id: string) => {
    const text = await neo.readChapter(book, id);
    chapters.set(id, { text, known: text });
  };

  /** A reload only works with the server there, which is where the page comes from. */
  async function open(): Promise<void> {
    network = net();
    loads += 1;
    const page = load(server, { storage, network, session: `${name}${loads}` });
    writes = page.writes;
    neo = createWebStore({ files: page.files, writes, t: (s) => s, freshFor: 0, notify: (n) => page.notices.push(n) });
    chapters = new Map();
    await neo.readLibrary();
    const meta = await neo.readBookMeta(book);
    for (const id of meta!.chapterOrder as string[]) await look(id);
  }

  async function reload(): Promise<void> {
    network.down(); // what the old page still had in the air goes no further
    await Promise.allSettled(loose.splice(0));
    for (const [id, c] of chapters) {
      if (c.text === c.known) continue;
      const kept = neo.keepUnsaved!(book, id, c.text) as { saved?: true; file?: string; lost?: true };
      if (kept.lost) { reached.lostWords += 1; for (const w of words(c.text)) lost.add(w); }
      if (kept.file) reached.keptOnReload += 1;
    }
    await open();
  }

  /** As app/saving.js persistChapter: another device's words get a chapter of their own first. */
  async function save(id: string): Promise<void> {
    const c = chapters.get(id)!;
    const html = c.text;
    let answer = await neo.writeChapter(book, id, html, c.known) as true | { conflict: string };
    for (let tries = 0; answer !== true && tries < 3; tries++) {
      reached.conflicts += 1;
      const theirs = answer.conflict;
      c.known = theirs;
      if (words(theirs).some((w) => !html.includes(w))) await keepTheirs(id, theirs);
      answer = await neo.writeChapter(book, id, html, theirs) as true | { conflict: string };
    }
    if (answer === true) c.known = html;
  }

  async function keepTheirs(after: string, theirs: string): Promise<void> {
    const twin = `${after}-${name}${loads}t${++twins}`;
    chapters.set(twin, { text: theirs, known: undefined });
    await neo.writeChapter(book, twin, theirs);
    chapters.get(twin)!.known = theirs;
    const meta = (await neo.readBookMeta(book))!;
    meta.chapterOrder = [...meta.chapterOrder as string[], twin];
    await neo.writeBookMeta(book, meta, meta.chapterOrder as string[]);
  }

  const dirty = () => [...chapters].filter(([, c]) => c.text !== c.known).map(([id]) => id);

  return {
    storage,
    lost,
    open,
    reload,
    save,
    dirty,
    ids: () => [...chapters.keys()],
    type(id: string, word: string): void { const c = chapters.get(id)!; c.text += `<p>${word}</p>`; },
    look: async (id: string) => { const c = chapters.get(id)!; if (c.text === c.known) await look(id); },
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
      for (let round = 0; round < 3; round++) for (const id of dirty()) await save(id).catch(offline);
      await writes.resend();
      await reload();
      await writes.resend();
    },
  };
}

async function history(server: TestServer, seed: number, reached: Reached): Promise<void> {
  const next = random(seed);
  const pick = <T>(list: T[]): T => list[Math.floor(next() * list.length)]!;
  const book = `book-h${seed}`;
  await server.put(`${book}/chapters/ch-1.html`, '<p>One.</p>');
  await server.put(`${book}/chapters/ch-2.html`, '<p>Two.</p>');
  await server.put(`${book}/book.json`, JSON.stringify({ id: book, title: 'Tide', author: 'A. Writer', chapterOrder: ['ch-1', 'ch-2'] }));
  const browsers = [browser(server, 'a', book, reached), browser(server, 'b', book, reached)];
  for (const one of browsers) await one.open();

  const typed: string[] = [];
  for (let step = 0; step < ACTIONS; step++) {
    const one = pick(browsers);
    const roll = next();
    try {
      if (roll < 0.28) {
        const word = `[w${seed * 1000 + step}]`;
        one.type(pick(one.ids().filter((id) => id === 'ch-1' || id === 'ch-2')), word);
        typed.push(word);
      } else if (roll < 0.55) { const due = one.dirty(); if (due.length) await one.save(pick(due)); }
      else if (roll < 0.62) one.down();
      else if (roll < 0.70) one.up();
      else if (roll < 0.76) one.loseNext();
      else if (roll < 0.85) await one.reload();
      else if (roll < 0.89) await one.resend();
      else if (roll < 0.92) one.resendAside();
      else if (roll < 0.94) one.storage.full = !one.storage.full;
      else await one.look(pick(one.ids()));
    } catch (err) {
      offline(err);
    }
  }
  for (const one of browsers) await one.settle();

  const paths = (await server.paths()).filter((p) => p.startsWith(`${book}/chapters/`) || p.startsWith(`Unsaved/${book}-`));
  reached.parked += paths.filter((p) => p.startsWith('Unsaved/')).length;
  const held = new Set((await Promise.all(paths.map((p) => server.text(p)))).flatMap((text) => words(text ?? '')));
  const missing = typed.filter((w) => !held.has(w) && !browsers.some((one) => one.lost.has(w)));
  assert.deepEqual(missing, [], `seed ${seed}: words neither on the server nor reported lost (NEO_HISTORY_SEED=${seed})`);
  const waiting = browsers.flatMap((one) => Array.from({ length: one.storage.length }, (_, i) => one.storage.key(i)!)).filter((k) => k.startsWith('neo-unsent:'));
  assert.deepEqual(waiting, [], `seed ${seed}: words still waiting after everything was sent (NEO_HISTORY_SEED=${seed})`);
}

test('however two browsers type, drop, reload and collide, no word is gone without the page saying so', { timeout: 120_000 }, async (t) => {
  for (const level of ['warn', 'error', 'debug'] as const) t.mock.method(console, level, () => {});
  const reached: Reached = { conflicts: 0, keptOnReload: 0, lostAnswers: 0, lostWords: 0, parked: 0 };
  const seeds = ONLY ? [Number(ONLY)] : Array.from({ length: HISTORIES }, (_, i) => i + 1);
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
  if (ONLY) return;
  // the histories are only worth their time if they reach the hard cases
  for (const [what, count] of Object.entries(reached)) assert.ok(count > 0, `no history reached: ${what}`);
});
