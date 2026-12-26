import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { caretAt, LINES, PAGE, pageBeside, pageFile, selectIn } from '../support/pane-page.mjs';

// Rule: undo and redo change only the side the caret is in. The browser keeps one history for
// the whole window, so the last change may be the other side's: a wiki page beside the book is
// never changed by an undo asked for in the book, nor the book by one asked for in the page.

const TEXT = '<p data-block="b1">The harbour of Vell faces west.</p><p data-block="b2">Its keeper rows at dawn.</p>';
const TYPED = TEXT.replace('at dawn.', 'at dawn. Twice.');
const BOOK = '#chapters .chapter-body';
const KEYS = { undo: ['Control+z'], redo: ['Control+Shift+z', 'Control+y'] };

const inBook = async (page) => { await page.locator(`${BOOK} p`).first().click(); await page.keyboard.press('End'); };
const inPage = (page) => caretAt(page, 'dawn.');
const typeInBook = async (page) => { await inBook(page); await page.keyboard.type(' Later'); };
const typeInPage = async ({ page, library }) => {
  await inPage(page);
  await page.keyboard.type(' Twice.');
  await expect.poll(() => pageFile(library)).toBe(TYPED);
};
// longer than the wait before a save, so a change to the page would have reached its file
const settle = (page) => page.waitForTimeout(1100);

async function beside(run) {
  const at = await pageBeside(TEXT, { tracked: false });
  try {
    await run(at);
  } finally {
    await at.fixture.close();
    await rm(at.profile, { recursive: true, force: true });
  }
}

const byMenu = (fixture, what) => fixture.app.evaluate(({ BrowserWindow }, name) => { BrowserWindow.getAllWindows()[0].webContents[name](); }, what);

for (const by of ['key', 'menu']) {
  test(`an undo in the book, by ${by}, leaves the words saved in the page and takes back the book's own`, async () => {
    await beside(async (at) => {
      const { fixture, page, library } = at;
      const undo = () => (by === 'key' ? page.keyboard.press('Control+z') : byMenu(fixture, 'undo'));
      await typeInBook(page);
      await typeInPage(at);
      await inBook(page);
      await undo();
      await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today.');
      await undo();
      await undo();
      await expect(page.locator(BOOK)).toBeFocused();
      await page.keyboard.type(' Now');
      await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today. Now');
      await settle(page);
      expect(pageFile(library)).toBe(TYPED);
      await expect(page.locator(LINES).nth(1)).toHaveText('Its keeper rows at dawn. Twice.');
      // and the page still takes typing, and undoes it
      await caretAt(page, 'Twice.');
      await page.keyboard.type(' Or');
      await page.keyboard.press('Control+z');
      await expect(page.locator(LINES).nth(1)).toHaveText('Its keeper rows at dawn. Twice.');
    });
  });

  test(`an undo in the page, by ${by}, leaves the book as it is and says why`, async () => {
    await beside(async ({ fixture, page, library }) => {
      await typeInBook(page);
      await inPage(page);
      for (let i = 0; i < 2; i++) await (by === 'key' ? page.keyboard.press('Control+z') : byMenu(fixture, 'undo'));
      await expect(page.locator('.hoard-pane-marks > .hoard-status')).toContainText('Nothing was undone');
      await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today. Later');
      await expect(page.locator(PAGE)).toBeFocused();
      await page.keyboard.type(' Or');
      await settle(page);
      expect(pageFile(library)).toBe(TEXT.replace('at dawn.', 'at dawn. Or'));
      // the book's own undo is still there
      await page.keyboard.press('Control+z');
      await inBook(page);
      await page.keyboard.press('Control+z');
      await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today.');
    });
  });
}

for (const key of KEYS.redo) {
  test(`a redo, by ${key}, changes only the side the caret is in`, async () => {
    await beside(async (at) => {
      const { page, library } = at;
      await typeInPage(at);
      await page.keyboard.press('Control+z');
      await expect.poll(() => pageFile(library)).toBe(TEXT);
      await inBook(page);
      await page.keyboard.press(key);
      await expect(page.locator(BOOK)).toBeFocused();
      await settle(page);
      expect(pageFile(library), 'asked for in the book').toBe(TEXT);

      await typeInBook(page);
      await page.keyboard.press('Control+z');
      await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today.');
      await inPage(page);
      await page.keyboard.press(key);
      await expect(page.locator('.hoard-pane-marks > .hoard-status')).toContainText('Nothing was put back');
      await expect(page.locator(BOOK), 'asked for in the page').toHaveText('See [[Vell]] today.');
      await expect(page.locator(PAGE)).toBeFocused();
    });
  });
}

test('an undo with the pane closed and the caret nowhere leaves the page\'s saved words', async () => {
  await beside(async (at) => {
    const { page, library } = at;
    await typeInPage(at);
    await page.evaluate(() => { if (document.querySelector('#side-pin').getAttribute('aria-pressed') === 'true') document.querySelector('#side-pin').click(); });
    await page.evaluate(() => { document.activeElement.blur(); document.querySelector('#side-pane').classList.remove('open'); });
    await page.waitForFunction(() => document.querySelector('#side-pane').getBoundingClientRect().left >= innerWidth);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.keyboard.press('Control+z');
    await settle(page);
    expect(pageFile(library)).toBe(TYPED);
  });
});

test('the page keeps its place and its comment marks when the book undoes past it', async () => {
  await beside(async (at) => {
    const { page } = at;
    await selectIn(page, 'harbour');
    await page.locator('.hoard-pane-add').click({ force: true });
    await page.keyboard.type('Which one?');
    await page.keyboard.press('Control+Enter');
    const marked = () => page.evaluate(() => [...CSS.highlights.values()].flatMap((h) => [...h]).map((r) => r.toString()).filter(Boolean));
    await expect.poll(marked).toContain('harbour');
    await typeInBook(page);
    await typeInPage(at);
    await inBook(page);
    const scroller = () => page.evaluate(() => { const s = document.querySelector('#side-pane .side-scroll, #side-pane'); return s.scrollTop; });
    const was = await scroller();
    await page.keyboard.press('Control+z');
    await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today.');
    expect(await marked()).toContain('harbour');
    expect(await scroller()).toBe(was);
  });
});
