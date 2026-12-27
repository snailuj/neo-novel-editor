// Shared by the specs about words lost around undo and refused saves: a
// synthetic three-chapter book, what its files hold, and the trouble a disk
// or a slow reply can make.
import { expect } from '@playwright/test';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

export const SEED = {
  'ch-one': '<p>Alpha line.</p><p>Bravo line.</p>',
  'ch-two': '<p>Charlie line.</p><p>Delta line.</p>',
  'ch-three': '<p>Echo line.</p>',
};
export const IDS = Object.keys(SEED);
export const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
export const bookDir = (fixture, bookId) => path.join(fixture.profile, 'documents', 'NEO Library', bookId);
export const readChapterWords = async (fixture, bookId, chId) =>
  words(await readFile(path.join(bookDir(fixture, bookId), 'chapters', chId + '.html'), 'utf8').catch(() => 'NO FILE'));

export async function onDisk(fixture, bookId) {
  const meta = JSON.parse(await readFile(path.join(bookDir(fixture, bookId), 'book.json'), 'utf8'));
  const files = {};
  for (const chId of meta.chapterOrder) files[chId] = await readChapterWords(fixture, bookId, chId);
  return { order: meta.chapterOrder, files, titles: Object.values(meta.chapterTitles || {}) };
}

export const seed = (page) => page.evaluate(async (chapters) => {
  const meta = await neo.createBook({ title: 'Synthetic book', author: 'Test author' });
  meta.chapterOrder = Object.keys(chapters);
  await neo.writeBookMeta(meta.id, meta);
  for (const [chId, html] of Object.entries(chapters)) await neo.writeChapter(meta.id, chId, html);
  await openBook(meta.id);
  return meta.id;
}, SEED);

export const errorLog = (fixture) =>
  readFile(path.join(fixture.profile, 'documents', 'NEO Library', 'neo-errors.log'), 'utf8').catch(() => '');

export const pageIds = (page) => page.evaluate(() => [...document.querySelectorAll('.chapter')].map((s) => s.dataset.id));
export const listedIds = (page) => page.evaluate(() => [...book.chapterOrder]);

// every save the window owes, to the end
export const flush = async (page) => {
  await page.evaluate(async () => {
    await undoTurn; // an undo asked for looks at the disk before it saves
    flushAllSaves();
    await Promise.all(Object.values(chapterChain));
  });
  await page.waitForFunction(() => Object.keys(chapterChain).length === 0 && metaSig(book) === savedMetaSig);
};

export const paragraph = (page, text) => page.locator('.chapter-body p', { hasText: text });

export async function split(page) {
  await paragraph(page, 'Alpha line.').click();
  await page.keyboard.press('End');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
  await expect.poll(() => listedIds(page)).toHaveLength(4);
}

export async function merge(page) {
  await paragraph(page, 'Charlie line.').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Backspace');
  await expect.poll(() => listedIds(page)).toEqual(['ch-one', 'ch-three']);
}

export async function remove(page) {
  await page.evaluate(() => deleteChapterToDarlings('ch-two'));
  await expect.poll(() => listedIds(page)).toEqual(['ch-one', 'ch-three']);
}

// a chapter added after a snapshot, which restoring the whole book takes out
export async function restore(page) {
  await page.evaluate(async () => {
    const { snap } = await takeSnapshot('k');
    book.chapterOrder.push('ch-added');
    chapterHTML['ch-added'] = '<p>Foxtrot line.</p>';
    await persistChapter('ch-added');
    await saveMeta();
    renderChapters();
    switchTab('darlings'); // where snapshots are shown
    await showSnapshot(snap.name);
    await restoreSnapshot(null);
  });
  await expect.poll(() => listedIds(page)).toEqual(IDS);
}

// In the main process: every write to one file of the book (to every file in a
// folder of it, when `file` ends in a slash) is refused until unlock, as when
// another program holds it. Counts what it refused.
export const lock = (fixture, file) => fixture.app.evaluate((_e, file) => {
  const fs = process.mainModule.require('fs');
  globalThis.__locked = true;
  globalThis.__refused = 0;
  const hit = (p) => globalThis.__locked && typeof p === 'string'
    && (p.replace(/\\/g, '/').replace(/\.tmp$/, '') + '\n').includes('/' + file + (file.endsWith('/') ? '' : '\n'));
  const refuse = () => {
    globalThis.__refused++;
    throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' });
  };
  const { openSync, renameSync, writeFileSync } = fs;
  fs.openSync = (p, flags, ...rest) => (hit(p) && flags !== 'r' ? refuse() : openSync(p, flags, ...rest));
  fs.writeFileSync = (p, ...rest) => (hit(p) ? refuse() : writeFileSync(p, ...rest));
  fs.renameSync = (from, to) => (hit(to) ? refuse() : renameSync(from, to));
}, file);
export const refused = (fixture) => fixture.app.evaluate(() => globalThis.__refused);
export const unlock = (fixture) => fixture.app.evaluate(() => { globalThis.__locked = false; });

// In the main process: the call is carried out at once, and its answer waits
// for release(). With `first`, only the next call's answer waits; with `gone` as well, the next
// save of book.json that no longer lists that chapter, as the window saves the caret's place too.
export const holdReplies = (fixture, channel, first, gone = null) => fixture.app.evaluate(({ ipcMain }, { channel, first, gone }) => {
  const original = ipcMain._invokeHandlers.get(channel);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.__release = release;
  globalThis.__held = 0;
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (...args) => {
    const hold = !first || (globalThis.__held === 0 && !(gone && args[2].chapterOrder.includes(gone)));
    if (hold) globalThis.__held++;
    const out = await original(...args);
    if (hold) await gate;
    return out;
  });
}, { channel, first, gone });
export const held = (fixture) => fixture.app.evaluate(() => globalThis.__held);
export const release = (fixture) => fixture.app.evaluate(() => globalThis.__release());
