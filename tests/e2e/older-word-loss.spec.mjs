import { test, expect } from '@playwright/test';
import { launchProfile } from '../support/electron-profile.mjs';
import {
  IDS, readChapterWords, onDisk, seed, merge, holdReplies, held, release,
} from '../support/undo-words.mjs';

// The writer's words get lost: each test here is one rule that holds whichever
// way the app is left, undone or refused while its saves are still going.

const withBook = (body) => async () => {
  const fixture = await launchProfile();
  try {
    const { page } = fixture;
    await body({ fixture, page, bookId: await seed(page) });
  } finally { await fixture.close(); }
};

// another book to go to
const otherBook = (page) => page.evaluate(async () => {
  const meta = await neo.createBook({ title: 'Other synthetic book', author: 'Test author' });
  meta.chapterOrder = ['ch-other'];
  await neo.writeBookMeta(meta.id, meta);
  await neo.writeChapter(meta.id, 'ch-other', '<p>Foxtrot line.</p>');
  return meta.id;
});

const toShelf = (page) => page.evaluate(() => backToShelf());
const stay = async () => {};

// Rule: a merged chapter's file is deleted only while its book is the open one
// and does not list it. A file left over is harmless; a missing one is not.
const WORDS_TWO = 'Charlie line. Delta line.';
for (const c of [
  { name: 'undone, then the writer goes back to the shelf', undo: true, leave: toShelf, file: WORDS_TWO },
  { name: 'undone, then another book opened', undo: true, leave: async (page, other) => { await toShelf(page); await page.evaluate((id) => openBook(id), other); }, file: WORDS_TWO },
  { name: 'undone with the book still open', undo: true, leave: stay, file: WORDS_TWO },
  { name: 'not undone, the writer back on the shelf', undo: false, leave: toShelf, file: WORDS_TWO },
  { name: 'not undone, the book still open', undo: false, leave: stay, file: 'NO FILE' },
]) {
  test(`a merge ${c.name} before book.json answers`, withBook(async ({ fixture, page, bookId }) => {
    const other = await otherBook(page);
    await holdReplies(fixture, 'book:writeMeta', true);
    await merge(page);
    await expect.poll(() => held(fixture), 'the merge waits on book.json').toBe(1);
    expect(await readChapterWords(fixture, bookId, 'ch-two'), 'not deleted yet').toBe(WORDS_TWO);
    if (c.undo) {
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(async () => (await onDisk(fixture, bookId)).order).toEqual(IDS);
    }
    await c.leave(page, other);
    await release(fixture);
    await page.waitForTimeout(500); // the merge goes on to its delete
    expect(await readChapterWords(fixture, bookId, 'ch-two')).toBe(c.file);
  }));
}
