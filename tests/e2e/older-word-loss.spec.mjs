import { test, expect } from '@playwright/test';
import { launchProfile } from '../support/electron-profile.mjs';
import {
  IDS, words, bookDir, readChapterWords, onDisk, seed, flush, listedIds, merge, holdReplies, held, release,
} from '../support/undo-words.mjs';
import path from 'node:path';
import { readdir } from 'node:fs/promises';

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

// Rule: a whole-book restore that is undone, or whose book is closed, while its
// saves are going does nothing more, and it never writes or deletes a chapter
// that has left the window since it began.

// a chapter added after a snapshot (restoring takes it out), that snapshot on
// the page, and what the writer is told from here on
const addedSinceSnapshot = (page) => page.evaluate(async () => {
  const { snap } = await takeSnapshot('k');
  book.chapterOrder.push('ch-added');
  chapterHTML['ch-added'] = '<p>Foxtrot line.</p>';
  await persistChapter('ch-added');
  await saveMeta();
  renderChapters();
  switchTab('darlings'); // where snapshots are shown
  await showSnapshot(snap.name);
  window.__told = [];
  const hint = document.querySelector('#hint');
  new MutationObserver(() => window.__told.push(hint.textContent)).observe(hint, { childList: true });
});
const beginRestore = (page) => page.evaluate(() => {
  window.__restore = restoreSnapshot(null).then(() => 'done', (err) => String(err));
});
const restored = (page) => page.evaluate(() => window.__restore);
const toldRestored = (page) => page.evaluate(() => window.__told.filter((m) => m.includes('restored')).length);
const chapterFiles = async (fixture, bookId) => (await readdir(path.join(bookDir(fixture, bookId), 'chapters'))).sort();

// the chapter saves that reach the main process from now on
const countSaves = (fixture) => fixture.app.evaluate(({ ipcMain }) => {
  const original = ipcMain._invokeHandlers.get('chapter:write');
  globalThis.__saves = [];
  ipcMain.removeHandler('chapter:write');
  ipcMain.handle('chapter:write', (e, bookId, chId, ...rest) => {
    globalThis.__saves.push(chId);
    return original(e, bookId, chId, ...rest);
  });
});
const savesSince = (fixture) => fixture.app.evaluate(() => [...globalThis.__saves].sort());

// Ctrl+Z, and what stands after it, whichever of the restore's saves it met
const undone = {
  meanwhile: async (fixture) => {
    await fixture.page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => listedIds(fixture.page)).toContain('ch-added');
  },
  after: async (fixture, bookId) => {
    const { page } = fixture;
    await flush(page);
    expect(await page.evaluate(() => chapterHTML['ch-added']), 'its words are in the window').toBe('<p>Foxtrot line.</p>');
    expect(words(await page.locator('.chapter[data-id="ch-added"] .chapter-body').innerHTML())).toBe('Foxtrot line.');
    expect(await readChapterWords(fixture, bookId, 'ch-added')).toBe('Foxtrot line.');
    expect(await toldRestored(page), 'nothing says it was restored').toBe(0);
    expect(await page.evaluate(() => currentTab)).toBe('darlings');
  },
};

for (const c of [
  {
    name: 'undone while its first save is unanswered', ...undone,
    meanwhile: async (fixture) => {
      await countSaves(fixture);
      await undone.meanwhile(fixture);
    },
    after: async (fixture, bookId) => {
      await undone.after(fixture, bookId);
      expect(await savesSince(fixture), "only the undo's own saves follow it").toEqual(['ch-added', 'ch-one', 'ch-three', 'ch-two']);
    },
  },
  { name: "undone while book.json's save is unanswered", hold: 'book:writeMeta', ...undone },
  { name: "undone while a chapter file's delete is unanswered", hold: 'chapter:delete', ...undone },
  {
    name: 'left for another book while its first save is unanswered', meanwhile: async (fixture, other) => {
      await toShelf(fixture.page);
      await fixture.page.evaluate((id) => openBook(id), other);
    },
    after: async (fixture, bookId, other) => {
      await flush(fixture.page);
      expect(await chapterFiles(fixture, other)).toEqual(['ch-other.html']);
      expect((await onDisk(fixture, other)).files).toEqual({ 'ch-other': 'Foxtrot line.' });
      expect(await readChapterWords(fixture, bookId, 'ch-added'), 'no file deleted').toBe('Foxtrot line.');
      expect(await toldRestored(fixture.page)).toBe(0);
    },
  },
  {
    name: 'left for the shelf while its first save is unanswered', meanwhile: (fixture) => toShelf(fixture.page),
    after: async (fixture, bookId) => {
      expect(await readChapterWords(fixture, bookId, 'ch-added'), 'no file deleted').toBe('Foxtrot line.');
      expect(await toldRestored(fixture.page)).toBe(0);
    },
  },
  {
    name: 'with a chapter deleted while its first save is unanswered', meanwhile: async (fixture) => {
      await fixture.page.evaluate(() => deleteChapterToDarlings('ch-two'));
    },
    after: async (fixture, bookId) => {
      await flush(fixture.page);
      expect(await chapterFiles(fixture, bookId), 'no empty file comes back for it').toEqual(['ch-one.html', 'ch-three.html']);
      expect(await toldRestored(fixture.page)).toBe(1);
    },
  },
  {
    name: 'left to finish while its first save is unanswered', meanwhile: async () => {},
    after: async (fixture, bookId) => {
      await flush(fixture.page);
      expect((await onDisk(fixture, bookId)).order).toEqual(IDS);
      expect(await readChapterWords(fixture, bookId, 'ch-added')).toBe('NO FILE');
      expect(await toldRestored(fixture.page)).toBe(1);
      expect(await fixture.page.evaluate(() => currentTab)).toBe('manuscript');
    },
  },
]) {
  test(`a whole-book restore ${c.name}`, withBook(async ({ fixture, page, bookId }) => {
    const other = await otherBook(page);
    await addedSinceSnapshot(page);
    await holdReplies(fixture, c.hold || 'chapter:write', true);
    await beginRestore(page);
    await expect.poll(() => held(fixture), 'the restore waits on that save').toBe(1);
    await c.meanwhile(fixture, other);
    await release(fixture);
    expect(await restored(page), 'the restore ends without an error').toBe('done');
    await c.after(fixture, bookId, other);
  }));
}
