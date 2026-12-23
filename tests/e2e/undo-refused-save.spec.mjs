import { test, expect } from '@playwright/test';
import { launchProfile } from '../support/electron-profile.mjs';
import path from 'node:path';
import { readFile, readdir } from 'node:fs/promises';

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

// typed away from the chapter put back: typing in it would make it unsaved by
// itself, and hide a refused write that was booked as saved
const AFTER_MERGE_ECHO = {
  'ch-one': 'Alpha line. Bravo line.',
  'ch-two': 'Charlie line. Delta line.',
  'ch-three': 'Echo line. Typed after.',
};
const AFTER_RESTORE = { ...AFTER_MERGE_ECHO, 'ch-added': 'Foxtrot line.' };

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

const errorLog = (fixture) =>
  readFile(path.join(fixture.profile, 'documents', 'NEO Library', 'neo-errors.log'), 'utf8').catch(() => '');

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

async function remove(page) {
  await page.evaluate(() => deleteChapterToDarlings('ch-two'));
  await expect.poll(() => listedIds(page)).toEqual(['ch-one', 'ch-three']);
}

// a chapter added after a snapshot, which restoring the whole book takes out
async function restore(page) {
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

// What goes wrong in a case. `before` runs ahead of the action, `settle` waits
// for the action, `arm` starts the trouble, `happened` waits until it has
// struck, `clear` ends it, and `after` checks what else it left behind.
const nothing = {
  before: async () => {},
  settle: ({ page }) => flush(page),
  arm: async () => {},
  happened: async () => {},
  clear: async () => {},
  after: async () => {},
};
const locked = (file) => ({
  ...nothing,
  arm: (fixture) => lock(fixture, file),
  happened: (fixture) => expect.poll(() => refused(fixture)).toBeGreaterThan(0),
  clear: async (fixture) => {
    await fixture.page.waitForTimeout(1000); // the typing's own save is refused too
    await unlock(fixture);
  },
  after: async (fixture) => expect(await errorLog(fixture), 'the refusal is logged').toContain('[renderer] undo: '),
});
const slowSaves = {
  ...nothing,
  arm: (fixture) => holdReplies(fixture, 'chapter:write', false),
  happened: (fixture) => expect.poll(() => held(fixture)).toBeGreaterThan(0),
  clear: release,
};
// the merge waits on book.json's answer, so its delete of ch-two comes after the undo
const lateDelete = {
  ...nothing,
  before: (fixture) => holdReplies(fixture, 'book:writeMeta', true),
  settle: (fixture) => expect.poll(() => held(fixture)).toBe(1),
  happened: async (fixture, bookId) => {
    await expect.poll(async () => (await onDisk(fixture, bookId)).order).toEqual(IDS);
    await expect.poll(() => pageIds(fixture.page)).toEqual(IDS);
  },
  clear: async (fixture, bookId) => {
    await expect.poll(() => readChapterWords(fixture, bookId, 'ch-two')).toContain(TYPED.trim());
    await release(fixture);
    await fixture.page.waitForTimeout(500); // the merge goes on to its delete
  },
};

// every seeded line is still in a chapter book.json lists
async function everyLineListed(fixture, bookId) {
  await fixture.page.waitForTimeout(300); // the rest of the undo's saves
  const listed = Object.values((await onDisk(fixture, bookId)).files).join(' ');
  for (const line of Object.values(SEED).join('').match(/[A-Z]\w+ line\./g)) expect.soft(listed).toContain(line);
}

// Darlings still holds the words an undo took back out of it
async function stillInDarlings(fixture, bookId, line) {
  await fixture.page.waitForTimeout(300); // the rest of the undo's saves
  expect.soft(await readFile(path.join(bookDir(fixture, bookId), 'darlings.json'), 'utf8')).toContain(line);
}

// the book as a second launch of the same profile opens it
async function reopened(fixture, bookId) {
  const { profile } = fixture;
  await fixture.close({ remove: false });
  const again = await launchProfile(profile);
  await again.page.evaluate((id) => openBook(id), bookId);
  const bodies = await again.page.evaluate(() => [...document.querySelectorAll('.chapter')]
    .map((s) => [s.dataset.id, s.querySelector('.chapter-body').innerHTML]));
  return { again, files: Object.fromEntries(bodies.map(([id, html]) => [id, words(html)])) };
}

// `takes`: the chapter whose file the action deletes. `whole`: every seeded line
// stays in a listed chapter on disk for as long as the lock holds. `darling`:
// a line that stays in Darlings on disk for as long, its chapter having no file.
const CASES = [
  { name: "a split undone with the first chapter's file locked", act: split, trouble: locked('chapters/ch-one.html'), at: 'Bravo line.', files: AFTER_SPLIT, reopen: true, whole: true },
  { name: 'a split undone with book.json locked', act: split, trouble: locked('book.json'), at: 'Bravo line.', files: AFTER_SPLIT },
  { name: "a merge undone with the put-back chapter's file locked", act: merge, takes: 'ch-two', trouble: locked('chapters/ch-two.html'), at: 'Echo line.', files: AFTER_MERGE_ECHO },
  { name: "a merge undone with the chapter above's file locked", act: merge, takes: 'ch-two', trouble: locked('chapters/ch-one.html'), at: 'Bravo line.', files: AFTER_MERGE_BRAVO },
  { name: 'a deleted chapter undone with its file locked', act: remove, takes: 'ch-two', trouble: locked('chapters/ch-two.html'), at: 'Echo line.', files: AFTER_MERGE_ECHO, darling: 'Charlie line.' },
  { name: "a restored snapshot undone with the put-back chapter's file locked", act: restore, takes: 'ch-added', trouble: locked('chapters/ch-added.html'), at: 'Echo line.', files: AFTER_RESTORE },
  { name: 'a split undone while chapter saves are slow', act: split, trouble: slowSaves, at: 'Bravo line.', files: AFTER_SPLIT },
  { name: "a merge undone before the merge's own delete has run", act: merge, trouble: lateDelete, at: 'Delta line.', files: AFTER_MERGE_DELTA },
  { name: 'a split undone with nothing locked', act: split, trouble: nothing, at: 'Bravo line.', files: AFTER_SPLIT },
  { name: 'a merge undone with nothing locked', act: merge, takes: 'ch-two', trouble: nothing, at: 'Delta line.', files: AFTER_MERGE_DELTA },
];

for (const c of CASES) {
  test(c.name, async () => {
    let fixture = await launchProfile();
    try {
      const { page } = fixture;
      const bookId = await seed(page);
      const order = Object.keys(c.files);
      await c.trouble.before(fixture);
      await c.act(page);
      await c.trouble.settle(fixture);
      if (c.takes) await expect.poll(() => readChapterWords(fixture, bookId, c.takes)).toBe('NO FILE');
      await c.trouble.arm(fixture);

      await page.keyboard.press('ControlOrMeta+z');
      // wait for the trouble to have struck, so no case passes without it
      await c.trouble.happened(fixture, bookId);
      if (c.whole) await everyLineListed(fixture, bookId);
      if (c.darling) await stillInDarlings(fixture, bookId, c.darling);
      await expect(paragraph(page, c.at), 'the page shows the paragraph to type in').toHaveCount(1);
      await paragraph(page, c.at).click();
      await page.keyboard.press('End');
      await page.keyboard.type(TYPED);

      expect.soft(await listedIds(page), 'chapters the book lists').toEqual(order);
      expect.soft(await pageIds(page), 'chapters on the page').toEqual(order);

      await c.trouble.clear(fixture, bookId);
      await flush(page);
      expect(await onDisk(fixture, bookId)).toEqual({ order, files: c.files, titles: [] });
      await c.trouble.after(fixture);

      if (c.reopen) {
        const second = await reopened(fixture, bookId);
        fixture = second.again;
        expect(second.files).toEqual(c.files);
      }
    } finally { await fixture.close(); }
  });
}

// The second undo's own list never held what the first one took out of it
test('two deletes undone under one lock leave the words in Darlings', async () => {
  const fixture = await launchProfile();
  try {
    const { page } = fixture;
    const bookId = await seed(page);
    await remove(page);
    await page.evaluate(() => deleteChapterToDarlings('ch-three'));
    await expect.poll(() => listedIds(page)).toEqual(['ch-one']);
    await flush(page);
    await expect.poll(() => readChapterWords(fixture, bookId, 'ch-three')).toBe('NO FILE');
    await lock(fixture, 'chapters/ch-three.html');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => refused(fixture)).toBeGreaterThan(0);
    await stillInDarlings(fixture, bookId, 'Echo line.');
    const once = await refused(fixture);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => refused(fixture)).toBeGreaterThan(once);
    await stillInDarlings(fixture, bookId, 'Echo line.');
    await unlock(fixture);
    await flush(page);
    expect(await onDisk(fixture, bookId)).toEqual({
      order: IDS,
      files: { 'ch-one': 'Alpha line. Bravo line.', 'ch-two': 'Charlie line. Delta line.', 'ch-three': 'Echo line.' },
      titles: [],
    });
  } finally { await fixture.close(); }
});

// The file stays when its delete is refused: what it holds is still this
// device's own text, not another's
test("a merge undone after the file's delete was refused makes no extra chapter", async () => {
  const fixture = await launchProfile();
  try {
    const { page } = fixture;
    const bookId = await seed(page);
    await fixture.app.evaluate(() => {
      const fs = process.mainModule.require('fs');
      const { unlinkSync } = fs;
      globalThis.__refused = 0;
      fs.unlinkSync = (p, ...rest) => {
        if (!String(p).replace(/\\/g, '/').endsWith('/chapters/ch-two.html')) return unlinkSync(p, ...rest);
        globalThis.__refused++;
        throw Object.assign(new Error('EPERM: locked'), { code: 'EPERM' });
      };
    });
    // a word cut just before the merge is still in the file
    await page.evaluate(() => {
      const body = document.querySelector('.chapter[data-id="ch-two"] .chapter-body');
      body.querySelector('p').textContent = 'line.';
      syncChapter(body, 'ch-two');
    });
    await paragraph(page, 'Delta line.').click();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Home');
    await page.keyboard.press('Backspace');
    await expect.poll(() => refused(fixture)).toBeGreaterThan(0);
    expect(await readChapterWords(fixture, bookId, 'ch-two')).toBe('Charlie line. Delta line.');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => listedIds(page)).toHaveLength(3);
    await page.waitForTimeout(300); // the undo's saves
    await flush(page);
    expect(await onDisk(fixture, bookId)).toEqual({
      order: IDS,
      files: { 'ch-one': 'Alpha line. Bravo line.', 'ch-two': 'line. Delta line.', 'ch-three': 'Echo line.' },
      titles: [],
    });
  } finally { await fixture.close(); }
});

test('another book opened while an undo saves gets none of it', async () => {
  const fixture = await launchProfile();
  try {
    const { page } = fixture;
    const other = await page.evaluate(async () => {
      const meta = await neo.createBook({ title: 'Other synthetic book', author: 'Test author' });
      meta.chapterOrder = ['ch-other'];
      await neo.writeBookMeta(meta.id, meta);
      await neo.writeChapter(meta.id, 'ch-other', '<p>Foxtrot line.</p>');
      await neo.writeJSON(meta.id, 'darlings', [{ id: 'd-other', text: 'Other darling.', html: '<p>Other darling.</p>' }]);
      await neo.writeJSON(meta.id, 'stickies', [{ id: 's-other', chapterId: 'ch-other', text: 'Other comment.' }]);
      return meta.id;
    });
    const bookId = await seed(page);
    await page.evaluate(async () => {
      darlings.push({ id: 'd-kept', text: 'Kept darling.', html: '<p>Kept darling.</p>' });
      stickies.push({ id: 's-kept', chapterId: 'ch-two', text: 'Kept comment.' });
      await writeSidecar(book.id, 'darlings', darlings);
      await writeSidecar(book.id, 'stickies', stickies);
    });
    await remove(page);
    await flush(page);
    const ids = async (id, name) => JSON.parse(await readFile(path.join(bookDir(fixture, id), name + '.json'), 'utf8')).map((e) => e.id);
    // the delete put the chapter's words in Darlings and took its comment
    expect(await ids(bookId, 'darlings')).toHaveLength(2);
    expect(await ids(bookId, 'stickies')).toEqual([]);

    await holdReplies(fixture, 'chapter:write', false);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => held(fixture)).toBeGreaterThan(0);
    await page.evaluate(async (id) => { await backToShelf(); await openBook(id); }, other);
    await release(fixture);
    await expect.poll(() => ids(bookId, 'darlings')).toEqual(['d-kept']);
    await expect.poll(() => ids(bookId, 'stickies')).toEqual(['s-kept']);
    await flush(page);

    expect(await ids(other, 'darlings')).toEqual(['d-other']);
    expect(await ids(other, 'stickies')).toEqual(['s-other']);
    expect(await readdir(path.join(bookDir(fixture, other), 'chapters'))).toEqual(['ch-other.html']);
    expect((await onDisk(fixture, bookId)).files).toEqual({
      'ch-one': 'Alpha line. Bravo line.',
      'ch-two': 'Charlie line. Delta line.',
      'ch-three': 'Echo line.',
    });
  } finally { await fixture.close(); }
});
