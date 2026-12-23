import { test, expect } from '@playwright/test';
import { launchProfile } from '../support/electron-profile.mjs';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

// Rule: after Ctrl+Z on a structural action, whichever single save is refused or
// slow, the page shows exactly the chapters the book lists, and once the lock
// clears every word, those typed straight after the undo included, is on disk in
// a chapter book.json lists.

const SEED = {
  'ch-one': '<p>Alpha line.</p><p>Bravo line.</p>',
  'ch-two': '<p>Charlie line.</p><p>Delta line.</p>',
  'ch-three': '<p>Echo line.</p>',
};
const IDS = Object.keys(SEED);
const TYPED = ' Typed after.';

// What the listed files hold once everything has landed, written out by hand.
// Undoing the third Enter leaves the section break the second one made.
const AFTER_SPLIT = {
  'ch-one': 'Alpha line. *** Bravo line. Typed after.',
  'ch-two': 'Charlie line. Delta line.',
  'ch-three': 'Echo line.',
};
const AFTER_MERGE_DELTA = {
  'ch-one': 'Alpha line. Bravo line.',
  'ch-two': 'Charlie line. Delta line. Typed after.',
  'ch-three': 'Echo line.',
};
const AFTER_MERGE_BRAVO = {
  'ch-one': 'Alpha line. Bravo line. Typed after.',
  'ch-two': 'Charlie line. Delta line.',
  'ch-three': 'Echo line.',
};

const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const bookDir = (fixture, bookId) => path.join(fixture.profile, 'documents', 'NEO Library', bookId);
const readChapterWords = async (fixture, bookId, chId) =>
  words(await readFile(path.join(bookDir(fixture, bookId), 'chapters', chId + '.html'), 'utf8').catch(() => 'NO FILE'));

async function onDisk(fixture, bookId) {
  const meta = JSON.parse(await readFile(path.join(bookDir(fixture, bookId), 'book.json'), 'utf8'));
  const files = {};
  for (const chId of meta.chapterOrder) files[chId] = await readChapterWords(fixture, bookId, chId);
  return { order: meta.chapterOrder, files, titles: Object.values(meta.chapterTitles || {}) };
}

const seed = (page) => page.evaluate(async (chapters) => {
  const meta = await neo.createBook({ title: 'Synthetic book', author: 'Test author' });
  meta.chapterOrder = Object.keys(chapters);
  await neo.writeBookMeta(meta.id, meta);
  for (const [chId, html] of Object.entries(chapters)) await neo.writeChapter(meta.id, chId, html);
  await openBook(meta.id);
  return meta.id;
}, SEED);

const pageIds = (page) => page.evaluate(() => [...document.querySelectorAll('.chapter')].map((s) => s.dataset.id));
const listedIds = (page) => page.evaluate(() => [...book.chapterOrder]);

// every save the window owes, to the end
const flush = async (page) => {
  await page.evaluate(async () => {
    flushAllSaves();
    await Promise.all(Object.values(chapterChain));
  });
  await page.waitForFunction(() => Object.keys(chapterChain).length === 0 && metaSig(book) === savedMetaSig);
};

const paragraph = (page, text) => page.locator('.chapter-body p', { hasText: text });

async function split(page) {
  await paragraph(page, 'Alpha line.').click();
  await page.keyboard.press('End');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
  await expect.poll(() => listedIds(page)).toHaveLength(4);
}

async function merge(page) {
  await paragraph(page, 'Charlie line.').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expect.poll(() => listedIds(page)).toEqual(['ch-one', 'ch-three']);
}

// In the main process: every write to one file of the book is refused until
// unlock, as when another program holds it. Counts what it refused.
const lock = (fixture, file) => fixture.app.evaluate((_e, file) => {
  const fs = process.mainModule.require('fs');
  globalThis.__locked = true;
  globalThis.__refused = 0;
  const hit = (p) => globalThis.__locked && typeof p === 'string'
    && p.replace(/\\/g, '/').replace(/\.tmp$/, '').endsWith('/' + file);
  const refuse = () => {
    globalThis.__refused++;
    throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' });
  };
  const { openSync, renameSync, writeFileSync } = fs;
  fs.openSync = (p, flags, ...rest) => (hit(p) && flags !== 'r' ? refuse() : openSync(p, flags, ...rest));
  fs.writeFileSync = (p, ...rest) => (hit(p) ? refuse() : writeFileSync(p, ...rest));
  fs.renameSync = (from, to) => (hit(to) ? refuse() : renameSync(from, to));
}, file);
const refused = (fixture) => fixture.app.evaluate(() => globalThis.__refused);
const unlock = (fixture) => fixture.app.evaluate(() => { globalThis.__locked = false; });

// In the main process: the call is carried out at once, and its answer waits
// for release(). With `first`, only the next call's answer waits.
const holdReplies = (fixture, channel, first) => fixture.app.evaluate(({ ipcMain }, { channel, first }) => {
  const original = ipcMain._invokeHandlers.get(channel);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.__release = release;
  globalThis.__held = 0;
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (...args) => {
    const hold = !first || globalThis.__held === 0;
    if (hold) globalThis.__held++;
    const out = await original(...args);
    if (hold) await gate;
    return out;
  });
}, { channel, first });
const held = (fixture) => fixture.app.evaluate(() => globalThis.__held);
const release = (fixture) => fixture.app.evaluate(() => globalThis.__release());

const CASES = [
  { name: "a split undone with the first chapter's file locked", act: split, lock: 'chapters/ch-one.html', at: 'Bravo line.', files: AFTER_SPLIT, reopen: true },
  { name: 'a split undone with book.json locked', act: split, lock: 'book.json', at: 'Bravo line.', files: AFTER_SPLIT },
  { name: "a merge undone with the put-back chapter's file locked", act: merge, lock: 'chapters/ch-two.html', at: 'Delta line.', files: AFTER_MERGE_DELTA },
  { name: "a merge undone with the chapter above's file locked", act: merge, lock: 'chapters/ch-one.html', at: 'Bravo line.', files: AFTER_MERGE_BRAVO },
  { name: 'a split undone while chapter saves are slow', act: split, slow: 'chapter:write', at: 'Bravo line.', files: AFTER_SPLIT },
  // the merge waits on book.json's answer, so its delete of ch-two comes after the undo
  { name: "a merge undone before the merge's own delete has run", act: merge, lateDelete: true, at: 'Delta line.', files: AFTER_MERGE_DELTA },
  { name: 'a split undone with nothing locked', act: split, at: 'Bravo line.', files: AFTER_SPLIT },
  { name: 'a merge undone with nothing locked', act: merge, at: 'Delta line.', files: AFTER_MERGE_DELTA },
];

for (const c of CASES) {
  test(c.name, async () => {
    let fixture = await launchProfile();
    try {
      const { page } = fixture;
      const bookId = await seed(page);
      if (c.lateDelete) await holdReplies(fixture, 'book:writeMeta', true);
      await c.act(page);
      if (c.lateDelete) await expect.poll(() => held(fixture)).toBe(1);
      else await flush(page);
      if (c.lock) await lock(fixture, c.lock);
      if (c.slow) await holdReplies(fixture, c.slow, false);

      await page.keyboard.press('ControlOrMeta+z');
      // wait for the trouble to have happened, so no case passes without it
      if (c.lock) await expect.poll(() => refused(fixture)).toBeGreaterThan(0);
      if (c.slow) await expect.poll(() => held(fixture)).toBeGreaterThan(0);
      if (c.lateDelete) {
        await expect.poll(async () => (await onDisk(fixture, bookId)).order).toEqual(IDS);
        await expect.poll(() => pageIds(page)).toEqual(IDS);
      }
      await paragraph(page, c.at).click();
      await page.keyboard.press('End');
      await page.keyboard.type(TYPED);

      expect.soft(await listedIds(page), 'chapters the book lists').toEqual(IDS);
      expect.soft(await pageIds(page), 'chapters on the page').toEqual(IDS);

      if (c.lock) {
        await page.waitForTimeout(1000); // the typing's own save is refused too
        await unlock(fixture);
      }
      if (c.slow) await release(fixture);
      if (c.lateDelete) {
        const chId = c.at === 'Delta line.' ? 'ch-two' : 'ch-one';
        await expect.poll(() => readChapterWords(fixture, bookId, chId)).toContain(TYPED.trim());
        await release(fixture);
        await page.waitForTimeout(500); // the merge goes on to its delete
      }
      await flush(page);
      expect(await onDisk(fixture, bookId)).toEqual({ order: IDS, files: c.files, titles: [] });

      if (c.reopen) {
        const { profile } = fixture;
        await fixture.close({ remove: false });
        fixture = await launchProfile(profile);
        await fixture.page.evaluate((id) => openBook(id), bookId);
        const bodies = await fixture.page.evaluate(() => [...document.querySelectorAll('.chapter')]
          .map((s) => [s.dataset.id, s.querySelector('.chapter-body').innerHTML]));
        expect(Object.fromEntries(bodies.map(([id, html]) => [id, words(html)]))).toEqual(c.files);
      }
    } finally { await fixture.close(); }
  });
}
