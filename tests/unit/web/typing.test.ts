import assert from 'node:assert/strict';
import test from 'node:test';
import { pageState, type AppHeld } from '../../../src/web/page.ts';
import { keepTyping } from '../../../src/web/typing.ts';
import { load, memoryStorage, testServer } from './store-support.ts';

/** An open book of two chapters, a clock moved by hand, and what was asked of the store. */
function desk() {
  const app = {
    book: { id: 'book-tide', chapterOrder: ['c1', 'c2'] },
    chapterHTML: { c1: 'one', c2: 'two' },
    savedHTML: { c1: 'one', c2: 'two' },
    writing: {},
    chapterUnloaded: () => false,
  } as unknown as AppHeld;
  let now = 0;
  let due: { at: number; act: () => void } | null = null;
  const asked: string[] = [];
  const typed = keepTyping({
    held: () => app,
    writes: { snapshot: (_, ch, html) => { asked.push(`${now} keep ${ch} ${html}`); }, unsnap: (_, ch, html) => { asked.push(`${now} drop ${ch} ${html}`); } },
    later: (act, ms) => { assert.equal(due, null, 'one at a time'); due = { at: now + ms, act }; },
  });
  return {
    app,
    asked,
    type(ch: string, html: string) { app.chapterHTML[ch] = html; typed(); },
    pass(ms: number) {
      const end = now + ms;
      while (due && due.at <= end) { const { at, act } = due; now = at; due = null; act(); }
      now = end;
    },
    get idle() { return due === null; },
  };
}

test('typing without a pause is kept every two seconds, whatever chapter it is in, and no oftener', () => {
  const page = desk();
  for (let i = 1; i <= 50; i++) { page.type(i < 40 ? 'c1' : 'c2', `words ${i}`); page.pass(100); }
  assert.deepEqual(page.asked, ['2000 keep c1 words 20', '4000 keep c1 words 39', '4000 keep c2 words 40']);
});

test('words are kept for as long as a save of the chapter is on its way, no more once it is done, and typing undone is taken back', () => {
  const page = desk();
  page.type('c1', 'one more');
  page.pass(2000);
  page.app.savedHTML.c1 = 'one more'; // asked for, and it may be behind a save that hangs, where only this page has the words
  page.app.writing.c1 = 2;
  page.pass(2000);
  page.app.writing.c1 = 1;
  page.pass(2000);
  page.app.writing.c1 = 0;
  page.pass(8000);
  assert.deepEqual(page.asked, ['2000 keep c1 one more', '4000 keep c1 one more', '6000 keep c1 one more', '8000 drop c1 one more']);
  assert.equal(page.idle, true);
  page.type('c1', 'one more, oops');
  page.pass(2000);
  page.app.chapterHTML.c1 = 'one more'; // an undo that no typing tells of
  page.pass(2000);
  assert.deepEqual(page.asked.slice(4), ['16000 keep c1 one more, oops', '18000 drop c1 one more']);
  assert.equal(page.idle, true);
});

/** The whole chain: a page as app/saving.js runs it, one save of a chapter behind another, over the server. */
async function writing(t: Parameters<typeof testServer>[0] & { mock: { method(o: object, m: string, f: () => void): unknown } }) {
  for (const level of ['warn', 'error', 'debug'] as const) t.mock.method(console, level, () => {});
  const server = await testServer(t);
  const file = 'book-tide/chapters/c1.html';
  await server.put(file, 'one');
  await server.put('book-tide/book.json', JSON.stringify({ id: 'book-tide', title: 'Tide', chapterOrder: ['c1'] }));
  const storage = memoryStorage();
  const app = { book: { id: 'book-tide', chapterOrder: ['c1'] }, chapterHTML: { c1: 'one' }, savedHTML: { c1: 'one' }, writing: { c1: 0 }, chapterUnloaded: () => false } as unknown as AppHeld;
  const page = load(server, { storage, page: pageState(() => app) });
  await page.files.refresh();
  page.writes.saw(file, 'one');
  let due: (() => void) | null = null;
  const typed = keepTyping({ held: () => app, writes: page.writes, later: (act) => { due = act; } });
  let known = 'one';
  let chain: Promise<unknown> = Promise.resolve();
  return {
    page,
    type(words: string) { app.chapterHTML.c1 = words; typed(); },
    /** An undo tells of no typing. */
    undo(words: string) { app.chapterHTML.c1 = words; },
    twoSeconds() { const act = due; due = null; act?.(); },
    save() {
      const words = app.savedHTML.c1 = app.chapterHTML.c1!;
      app.writing.c1! += 1;
      chain = chain.then(() => page.writes.chapter('book-tide', 'c1', words, known)).then(() => { known = words; }, () => { if (app.savedHTML.c1 === words) app.savedHTML.c1 = known; })
        .finally(() => { app.writing.c1! -= 1; });
      return chain;
    },
    /** Saves what is shown, and comes back while that request hangs: `go` lets it through. */
    async hangingSave(): Promise<{ go(): void; saved: Promise<unknown> }> {
      let go!: () => void;
      const gate = new Promise<void>((resolve) => { go = resolve; });
      const reached = new Promise<void>((resolve) => { page.net.before((method) => method === 'PUT', () => { resolve(); return gate; }); });
      const saved = this.save();
      await reached;
      return { go, saved };
    },
    /** The phone ends the page, and it is opened again: what the server then holds. */
    async killed(): Promise<string | null> {
      const next = load(server, { storage, session: 'two' });
      await next.writes.resend();
      assert.deepEqual([next.notices, next.unsent.list()], [[], []]);
      return server.text(file);
    },
  };
}

test('words typed while an earlier save hangs outlive the page', async (t) => {
  const one = await writing(t);
  one.type('one FIRST');
  const { go } = await one.hangingSave();
  one.type('one FIRST SECOND');
  one.save(); // behind the first, so the store has not been told of it
  one.twoSeconds();
  one.page.net.down();
  assert.equal(await one.killed(), 'one FIRST SECOND');
  go();
});

test('a save that comes to its turn does not take the place of newer words kept since it was asked for', async (t) => {
  const one = await writing(t);
  one.type('one a');
  const { go, saved } = await one.hangingSave();
  one.type('one a b');
  const second = one.hangingSave();
  one.type('one a b c');
  one.twoSeconds();
  go();
  await saved;
  const { go: goOn } = await second;
  one.page.net.down();
  assert.equal(await one.killed(), 'one a b c');
  goOn();
});

test('text undone before the page dies does not come back, whatever became of the save before it', async (t) => {
  const cases: Record<string, (one: Awaited<ReturnType<typeof writing>>) => Promise<string>> = {
    'never saved': async (one) => { one.type('one OOPS'); one.twoSeconds(); one.undo('one'); one.twoSeconds(); return 'one'; },
    'undone before the save under it lands': async (one) => {
      one.type('one a');
      const { go, saved } = await one.hangingSave();
      one.type('one a OOPS');
      one.twoSeconds();
      one.undo('one a');
      one.twoSeconds();
      go();
      await saved;
      return 'one a';
    },
    'undone, and the save under it lands before the next look': async (one) => {
      one.type('one a');
      const { go, saved } = await one.hangingSave();
      one.type('one a OOPS');
      one.twoSeconds();
      one.undo('one a');
      go();
      await saved;
      one.twoSeconds();
      return 'one a';
    },
    'undone past a save that is on its way': async (one) => {
      one.type('one a');
      const { go, saved } = await one.hangingSave();
      one.type('one a OOPS');
      one.twoSeconds();
      one.undo('one');
      one.twoSeconds();
      go();
      await saved;
      return 'one';
    },
    'undone to words that still wait': async (one) => {
      one.page.net.down();
      one.type('one a');
      await one.save();
      one.type('one a OOPS');
      one.twoSeconds();
      one.undo('one a');
      one.twoSeconds();
      return 'one a';
    },
  };
  for (const [name, run] of Object.entries(cases)) {
    const one = await writing(t);
    const shown = await run(one);
    assert.equal(await one.killed(), shown, name);
  }
});

test('words on the page as the server has them are not kept while nothing is typed', async (t) => {
  const one = await writing(t);
  one.type('one a');
  await one.save();
  one.twoSeconds();
  one.twoSeconds();
  assert.deepEqual(one.page.unsent.list(), []);
});

test('a chapter that could not be read, or a page with no book open, keeps nothing', () => {
  const page = desk();
  page.app.chapterUnloaded = () => true;
  page.type('c1', '');
  page.pass(5000);
  page.app.book = null;
  page.type('c1', 'x');
  page.pass(5000);
  assert.deepEqual(page.asked, []);
  assert.equal(page.idle, true);
});
