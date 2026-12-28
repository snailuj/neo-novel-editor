import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { caretAt, chaptersDrawn, LINES, PAGE, pageBeside, pageFile, selectIn } from '../support/pane-page.mjs';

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
// longer than the wait before a save, so a change to the page would have reached its file, and
// than the wait before the Chapters list is drawn again
const settle = (page) => page.waitForTimeout(1300);

async function beside(run, extra = { [NOTE]: HARBOUR }) {
  const at = await pageBeside(TEXT, { extra, tracked: false });
  try {
    await run(at);
  } finally {
    await at.fixture.close();
    await rm(at.profile, { recursive: true, force: true });
  }
}

/** The column out of sight, once it has slid away, and the caret nowhere. */
async function closePane(page) {
  await page.locator('.hoard-col-close').click();
  await expect(page.locator('#editor-view')).not.toHaveClass(/\bsplit-open\b/);
  await page.evaluate(() => { document.activeElement.blur(); });
  await page.waitForFunction(() => {
    const column = document.querySelector('#split-column');
    return column.getAnimations().length === 0 && column.getBoundingClientRect().left >= innerWidth;
  });
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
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
      await chaptersDrawn(page);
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

test('an undo with the column closed and the caret nowhere leaves the page\'s saved words', async () => {
  await beside(async (at) => {
    const { page, library } = at;
    await typeInPage(at);
    await closePane(page);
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
    const scroller = () => page.evaluate(() => document.querySelector('.hoard-col-scroll').scrollTop);
    const was = await scroller();
    await page.keyboard.press('Control+z');
    await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today.');
    expect(await marked()).toContain('harbour');
    expect(await scroller()).toBe(was);
  });
});

// The same rule for the other places in the pane that take typing.
const NOTE = 'lore/Harbour.html';
const HARBOUR = '<!doctype html>\n<title>Harbour</title>\n<body>\n<p>The wall is old.</p>\n<p>The boats are new.</p>\n</body>\n';
const PLACES = {
  'an open note': {
    begin: async ({ page }) => {
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), NOTE);
      await expect(page.locator('.hoard-note-editor .cm-content')).toBeVisible();
    },
    // not by a click, as the pane may be out of sight
    into: async ({ page }) => {
      await page.evaluate(() => {
        const editor = document.querySelector('.hoard-note-editor .cm-content');
        editor.focus();
        const line = [...editor.querySelectorAll('.cm-line')].find((l) => l.textContent.includes('boats'));
        getSelection().selectAllChildren(line);
        getSelection().collapseToEnd();
      });
      await page.keyboard.press('End');
    },
    words: ({ page }) => page.locator('.hoard-note-editor .cm-content').innerText(),
    kept: async ({ library }, words) => { await expect.poll(() => pageFile(library, NOTE)).toBe(HARBOUR.replace('new.', `new.${words}`)); },
  },
  'a comment being written': {
    begin: async ({ page }) => { await selectIn(page, 'harbour'); await page.locator('.hoard-pane-add').click({ force: true }); },
    into: async ({ page }) => { await page.locator('#hoard-pane-compose-text').focus(); },
    words: ({ page }) => page.locator('#hoard-pane-compose-text').inputValue(),
    kept: async () => {},
  },
};

for (const [name, place] of Object.entries(PLACES)) {
  for (const by of ['key', 'menu']) {
    test(`an undo or a redo in the book, by ${by}, leaves the words of ${name}`, async () => {
      await beside(async (at) => {
        const { fixture, page } = at;
        const ask = (what) => (by === 'key' ? page.keyboard.press(what === 'undo' ? 'Control+z' : 'Control+Shift+z') : byMenu(fixture, what));
        await place.begin(at);
        await typeInBook(page);
        await place.into(at);
        await page.keyboard.type(' Twice.');
        await place.kept(at, ' Twice.');
        const typed = await place.words(at);
        expect(typed).toContain('Twice.');
        await inBook(page);
        await ask('undo');
        await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today.');
        await ask('undo');
        await expect(page.locator(BOOK)).toBeFocused();
        await ask('redo');
        await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today. Later');
        await settle(page);
        expect(await place.words(at)).toBe(typed);
        await place.kept(at, ' Twice.');

        // it still takes typing, and undoes that
        await place.into(at);
        await page.keyboard.type(' Or');
        await page.keyboard.press('Control+z');
        await expect.poll(() => place.words(at)).not.toContain(' Or');
        await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today. Later');

        // taken back there, the words are not put back from the book
        await inBook(page);
        const left = await place.words(at);
        await ask('redo');
        await settle(page);
        expect(await place.words(at)).toBe(left);
      });
    });
  }
}

test('an undo with the column closed and the caret nowhere leaves an open note\'s words', async () => {
  await beside(async (at) => {
    const { page } = at;
    const place = PLACES['an open note'];
    await place.begin(at);
    await place.into(at);
    await page.keyboard.type(' Twice.');
    await place.kept(at, ' Twice.');
    await closePane(page);
    await page.keyboard.press('Control+z');
    await settle(page);
    await place.kept(at, ' Twice.');
  });
});

test('a long note keeps its place when the book undoes past it', async () => {
  const long = HARBOUR.replace('<p>The wall is old.</p>', Array.from({ length: 60 }, (_, i) => `<p>Line ${i} of the wall.</p>`).join('\n'));
  await beside(async (at) => {
    const { page } = at;
    await PLACES['an open note'].begin(at);
    await typeInBook(page);
    await PLACES['an open note'].into(at);
    await page.keyboard.type(' Twice.');
    await inBook(page);
    const places = () => page.evaluate(() => ['.hoard-note-editor .cm-scroller', '.hoard-col-scroll', '.hoard-note-editor .cm-content']
      .map((which) => { const e = document.querySelector(which); return [e.scrollTop, Math.round(e.getBoundingClientRect().top)]; }));
    const was = await places();
    await page.keyboard.press('Control+z');
    await expect(page.locator(BOOK)).toHaveText('See [[Vell]] today.');
    await page.waitForTimeout(300);
    expect(await places()).toEqual(was);
  }, { [NOTE]: long });
});
