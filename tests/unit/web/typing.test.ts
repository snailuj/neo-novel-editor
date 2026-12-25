import assert from 'node:assert/strict';
import test from 'node:test';
import type { AppHeld } from '../../../src/web/page.ts';
import { keepTyping } from '../../../src/web/typing.ts';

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

test('nothing more is kept once a save has taken the words, and typing undone is taken back', () => {
  const page = desk();
  page.type('c1', 'one more');
  page.pass(2000);
  page.app.savedHTML.c1 = 'one more'; // the save is on its way: the words are its own to keep
  page.app.writing.c1 = 1;
  page.pass(2000);
  page.app.writing.c1 = 0;
  page.pass(10_000);
  assert.deepEqual(page.asked, ['2000 keep c1 one more']);
  assert.equal(page.idle, true);
  page.type('c1', 'one more, oops');
  page.pass(2000);
  page.app.chapterHTML.c1 = 'one more'; // an undo that no typing tells of
  page.pass(2000);
  assert.deepEqual(page.asked.slice(1), ['16000 keep c1 one more, oops', '18000 drop c1 one more']);
  assert.equal(page.idle, true);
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
