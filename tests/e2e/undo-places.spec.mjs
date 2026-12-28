import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { chaptersDrawn, LINES, pageBeside, pageFile, VELL } from '../support/pane-page.mjs';
import { pagesTab, rowOf } from '../support/library-pages.mjs';

// Rule (wiki/page-undo.ts): undo and redo change only the text the keyboard is in, or the page
// while the keyboard is on the column that shows it. From every other part of the notes a change
// made elsewhere stays as it is, the keyboard stays where it is, and the writer is told where the
// change was made. NEO's own undo, of moves and cuts in the book, is reached by the same keys, and
// from none of these places either.

const BOOK = '#chapters .chapter-body';
const WAS = 'See [[Vell]] today.';
const NOTE = 'lore/Harbour.html';
const FILES = {
  [VELL]: '<p data-block="b1">The harbour of Vell faces west.</p><p data-block="b2">Its keeper rows at dawn.</p>',
  [NOTE]: '<!doctype html>\n<title>Harbour</title>\n<body>\n<p>The wall is old.</p>\n<p>The boats are new.</p>\n</body>\n',
};
// where the writer is told: in the Pages tab if they are there, else in the column
const SAYS = { list: '.hoard-tree-status', column: '.hoard-pane-marks > .hoard-status' };
const long = (one) => Array.from({ length: 60 }, (_, i) => one(i)).join('');

/** What the column shows, and how the writer gets to its last line and reads it. */
const PAGES = {
  'a wiki page': {
    id: VELL,
    begin: async (page) => { await expect(page.locator(LINES).last()).toBeVisible(); },
    line: (page) => page.locator(LINES).last(),
    long: long((i) => `<p data-block="b${i}">Line ${i} of the wall.</p>`),
  },
  'an HTML note in its editor': {
    id: NOTE,
    begin: async (page) => {
      await page.evaluate((id) => window.hoard.wiki.pane.open(id), NOTE);
      await expect(page.locator('.hoard-note-editor .cm-content')).toBeVisible();
    },
    line: (page) => page.locator('.hoard-note-editor .cm-line', { hasText: /The boats|Line 59/ }),
    long: `<!doctype html>\n<title>Harbour</title>\n<body>\n${long((i) => `<p>Line ${i} of the wall.</p>\n`)}</body>\n`,
  },
};

const menu = (page) => page.locator('.pop-menu');
/** Each part of the notes besides the page: the keyboard brought there, and what then holds it. */
const PLACES = {
  'the filter': { go: async (page) => { await (await pagesTab(page)).locator('.hoard-tree-filter-input').click(); }, holder: '.hoard-tree-filter-input', says: SAYS.list },
  'a row of the list': {
    go: async (page) => { await (await pagesTab(page)).locator('.hoard-tree-filter-input').click(); for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowDown'); },
    holder: '.hoard-tree-name',
    says: SAYS.list,
  },
  'a row\'s menu': { go: async (page) => { await rowOf(await pagesTab(page))('Wiki').click({ button: 'right' }); await expect(menu(page)).toBeVisible(); }, holder: '.pop-menu button', says: SAYS.list },
  // the arrow keys move the tabs, and the keyboard with them
  'the Pages tab itself': {
    go: async (page) => { await page.locator('#nav-tab-own').focus(); await page.keyboard.press('ArrowRight'); },
    holder: '#nav-tabs [role="tab"][aria-selected="true"]',
    says: SAYS.list,
  },
  // which leaves the keyboard on nothing (app/startup.js)
  'a press on a row': { go: async (page) => { await rowOf(await pagesTab(page))('Sources').click(); }, holder: 'body', says: SAYS.list },
  'the page menu': { go: async (page) => { await page.locator('.hoard-col-actions').click(); await expect(menu(page)).toBeVisible(); await page.keyboard.press('ArrowDown'); }, holder: '.pop-menu button', says: SAYS.column },
  'the divider': { go: async (page) => { await page.locator('#split-divider').focus(); await page.keyboard.press('ArrowLeft'); }, holder: '#split-divider', says: SAYS.column },
};
/** Where the keyboard is, by the selector of what should hold it. */
const holds = (page, selector) => page.evaluate((s) => !!document.activeElement?.matches(s), selector);
async function goTo(page, place) {
  await place.go(page);
  expect(await holds(page, place.holder), 'the keyboard got there').toBe(true);
}
async function leave(page) {
  if (await menu(page).count()) await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  // out of the left pane, which then closes
  await page.mouse.move(640, 400);
}

const byMenu = (what) => ({ app }) => app.evaluate(({ BrowserWindow }, name) => { BrowserWindow.getAllWindows()[0].webContents[name](); }, what);
const byKey = (key) => ({ page }) => page.keyboard.press(key);
const ASKS = {
  undo: { 'Ctrl+Z': byKey('Control+z'), 'the Edit menu\'s Undo': byMenu('undo') },
  redo: { 'Ctrl+Shift+Z': byKey('Control+Shift+Z'), 'Ctrl+Y': byKey('Control+y'), 'the Edit menu\'s Redo': byMenu('redo') },
};
const SAID = { undo: 'Nothing was undone: the last change was made', redo: 'Nothing was put back: the last change undone was made' };

async function beside(run, extra = {}, more = {}) {
  const at = await pageBeside(extra[VELL] ?? FILES[VELL], { extra: { [NOTE]: extra[NOTE] ?? FILES[NOTE], ...more }, tracked: false });
  try {
    await run({ ...at, app: at.fixture.app });
  } finally {
    await at.fixture.close();
    await rm(at.profile, { recursive: true, force: true });
  }
}

const typeIn = async (page, line, words) => {
  await line.click();
  await page.keyboard.press('End');
  if (words) await page.keyboard.type(words);
};
const inBook = (page, words) => typeIn(page, page.locator(`${BOOK} p`).first(), words);
const inPage = async (page, line, words) => { await chaptersDrawn(page); await typeIn(page, line, words); };
const redoStep = (page) => page.keyboard.press('Control+Shift+Z');

/** Asks for each kind of undo, or redo, from a place, and checks that none changed anything there or anywhere. */
async function changesNothing(at, place, what, where, told = true) {
  const { page, library, kind } = at;
  const now = async () => ({
    book: await page.locator(BOOK).textContent(), page: await kind.line(page).textContent(), file: pageFile(library, kind.id), keyboard: await holds(page, place.holder),
  });
  await goTo(page, place);
  const was = await now();
  expect(was.keyboard).toBe(true);
  for (const [by, ask] of Object.entries(ASKS[what])) {
    await page.evaluate((s) => { document.querySelector(s).textContent = ''; }, place.says);
    await ask(at);
    if (told) await expect.soft(page.locator(place.says), `${by} says where`).toContainText(`${SAID[what]} ${where}`, { timeout: 1000 });
    expect.soft(await now(), `${by}, the last change ${where}`).toEqual(was);
  }
  // longer than the wait before a save, so a change to the page would have reached its file
  await page.waitForTimeout(1000);
  expect.soft(await now(), `once saved, the last change ${where}`).toEqual(was);
  await leave(page);
}

for (const [name, kind] of Object.entries(PAGES)) {
  for (const [spot, place] of Object.entries(PLACES)) {
    test(`from ${spot}, undo and redo leave the book and ${name} as they are`, async () => {
      await beside(async (found) => {
        const at = { ...found, kind };
        const { page, library } = at;
        await kind.begin(page);
        const line = kind.line(page);
        const first = await line.textContent();
        await inPage(page, line, ' Twice.');
        await expect.poll(() => pageFile(library, kind.id)).toContain(`${first} Twice.`);

        await inBook(page, ' Later');
        await changesNothing(at, place, 'undo', 'in the book');
        await inBook(page);
        await page.keyboard.press('Control+z');
        await expect(page.locator(BOOK), 'the book\'s own undo is still there').toHaveText(WAS);
        await changesNothing(at, place, 'redo', 'in the book');
        await inBook(page);
        await redoStep(page);
        await expect(page.locator(BOOK), 'and its redo').toHaveText(`${WAS} Later`);

        await inPage(page, line, ' Or');
        await expect.poll(() => pageFile(library, kind.id)).toContain('Twice. Or');
        await changesNothing(at, place, 'undo', 'on the page');
        await typeIn(page, line);
        await page.keyboard.press('Control+z');
        await expect(line, 'the page\'s own undo is still there').toHaveText(`${first} Twice.`);
        await expect.poll(() => pageFile(library, kind.id)).not.toContain(' Or');
        // the note editor's own history, which alone holds what it undid, never hears of the press
        await changesNothing(at, place, 'redo', 'on the page', kind.id === VELL);
        await typeIn(page, line);
        await redoStep(page);
        await expect(line, 'and its redo').toHaveText(`${first} Twice. Or`);
      });
    });
  }

  test(`from a button of the column, an undo takes back the last change of ${name} and shows its line`, async () => {
    await beside(async (at) => {
      const { page, library } = at;
      await kind.begin(page);
      const line = kind.line(page);
      await inBook(page, ' Later');
      await inPage(page, line, ' Twice.');
      await expect.poll(() => pageFile(library, kind.id)).toContain('Twice.');
      const toolbar = async () => {
        await page.locator('.hoard-col-actions').focus();
        await page.evaluate(() => { document.querySelector('.hoard-col-scroll').scrollTop = 0; });
        await page.waitForTimeout(200);
        await expect(line).not.toBeInViewport();
      };
      await toolbar();
      await page.keyboard.press('Control+z');
      await expect(line).toHaveText('Line 59 of the wall.');
      await expect(line).toBeInViewport();
      if (kind.id === VELL) {
        await toolbar();
        await redoStep(page);
        await expect(line).toHaveText('Line 59 of the wall. Twice.');
        await expect(line).toBeInViewport();
      }
      await expect(page.locator(BOOK)).toHaveText(`${WAS} Later`);
    }, { [kind.id]: kind.long });
  });
}

// whatever leaves the document ends the browser's undo step: nothing of ours may leave for a scroll
test('a word typed on a wiki page as its title scrolls out of sight, and back, is taken back by one undo', async () => {
  const at = PAGES['a wiki page'];
  await beside(async ({ page }) => {
    await at.begin(page);
    const line = page.locator(LINES).nth(8);
    const titleLine = page.locator('.hoard-note-meta');
    const scrollTo = (top) => page.evaluate((top) => { document.querySelector('.hoard-col-scroll').scrollTop = top; }, top);
    await typeIn(page, line, ' Tw');
    await expect(titleLine).toBeInViewport();
    await scrollTo(200);
    await expect(titleLine).not.toBeInViewport();
    await page.waitForTimeout(100);
    await page.keyboard.type('ic');
    await scrollTo(0);
    await expect(titleLine).toBeInViewport();
    await page.waitForTimeout(100);
    await page.keyboard.type('e.');
    await expect(line).toHaveText('Line 8 of the wall. Twice.');
    await page.keyboard.press('Control+z');
    await expect(line).toHaveText('Line 8 of the wall.');
  }, { [VELL]: at.long });
});

test('a word saved on a wiki page before it is finished is taken back by one undo', async () => {
  const at = PAGES['a wiki page'];
  await beside(async ({ page, library }) => {
    await at.begin(page);
    const line = at.line(page);
    await typeIn(page, line, ' Tw');
    await expect.poll(() => pageFile(library)).toContain('at dawn. Tw');
    // what follows a save has been drawn
    await page.waitForTimeout(500);
    await page.keyboard.type('ice.');
    await expect(line).toHaveText('Its keeper rows at dawn. Twice.');
    await page.keyboard.press('Control+z');
    await expect(line).toHaveText('Its keeper rows at dawn.');
  });
});

test('letters typed in the filter are undone there, and the press after that changes nothing', async () => {
  await beside(async (at) => {
    const { page, library } = at;
    const filter = page.locator('.hoard-tree-filter-input');
    await typeIn(page, page.locator(LINES).last(), ' Twice.');
    await expect.poll(() => pageFile(library)).toContain('Twice.');
    await inBook(page, ' Later');
    await goTo(page, PLACES['the filter']);
    await page.keyboard.type('Ve');
    await expect(page.locator('.hoard-tree-label')).toHaveText(['Wiki', 'Vell']);
    for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z');
    await expect(filter).toHaveValue('');
    await expect(page.locator(SAYS.list)).toHaveText('');
    await page.keyboard.press('Control+z');
    await expect(page.locator(SAYS.list)).toContainText(`${SAID.undo} in the book`);
    await expect(filter).toBeFocused();
    await expect(page.locator(BOOK)).toHaveText(`${WAS} Later`);
    for (let i = 0; i < 2; i++) await redoStep(page);
    await expect(filter, 'and put back there').toHaveValue('Ve');

    // the filter's letters are its own: not undone from a row, nor from the book, which goes on to its own
    await page.keyboard.press('ArrowDown');
    expect(await holds(page, '.hoard-tree-name')).toBe(true);
    await page.keyboard.press('Control+z');
    await expect(page.locator(SAYS.list)).toContainText(`${SAID.undo} in the Pages tab`);
    await expect(filter).toHaveValue('Ve');
    await leave(page);
    await inBook(page);
    await page.keyboard.press('Control+z');
    await expect(page.locator(BOOK)).toHaveText(WAS);
    await expect(filter).toHaveValue('Ve');
    expect(pageFile(library)).toContain('Twice.');
  });
});

test('with the column closed, the Pages tab says where the last change was made', async () => {
  await beside(async (at) => {
    const { page, library } = at;
    await inBook(page, ' Later');
    await typeIn(page, page.locator(LINES).last(), ' Twice.');
    await expect.poll(() => pageFile(library)).toContain('Twice.');
    await page.locator('.hoard-col-close').click();
    await expect(page.locator('#editor-view')).not.toHaveClass(/\bsplit-open\b/);
    await goTo(page, PLACES['the filter']);
    await page.keyboard.press('Control+z');
    await expect(page.locator('.hoard-tree-status')).toBeInViewport();
    await expect(page.locator('.hoard-tree-status')).toContainText(`${SAID.undo} on the page`);
    await page.waitForTimeout(1000);
    expect(pageFile(library)).toContain('Twice.');
    await expect(page.locator(BOOK)).toHaveText(`${WAS} Later`);
  });
});

test('with the keyboard nowhere, a change of the page\'s in sight stays, and one of the book\'s is NEO\'s to undo', async () => {
  await beside(async (at) => {
    const { page, library } = at;
    await inBook(page, ' Later');
    await typeIn(page, page.locator(LINES).last(), ' Twice.');
    await expect.poll(() => pageFile(library)).toContain('Twice.');
    const nowhere = () => page.evaluate(() => { document.activeElement.blur(); return document.activeElement === document.body; });
    expect(await nowhere()).toBe(true);
    await page.keyboard.press('Control+z');
    await expect(page.locator(SAYS.column)).toContainText(`${SAID.undo} on the page`);
    await page.waitForTimeout(1000);
    expect(pageFile(library)).toContain('Twice.');
    await expect(page.locator(BOOK)).toHaveText(`${WAS} Later`);
    await inBook(page, ' Still');
    expect(await nowhere()).toBe(true);
    await page.keyboard.press('Control+z');
    await expect(page.locator(BOOK)).toHaveText(`${WAS} Later`);
  });
});

test('NEO\'s own undo and redo, of a cut in the book, are not reached from any of these places', async () => {
  await beside(async ({ page }) => {
    const steps = () => page.evaluate(() => [undoStack.length, redoStack.length]);
    const places = { ...PLACES, 'the column\'s toolbar': { go: (p) => p.locator('.hoard-col-actions').focus(), holder: '.hoard-col-actions' } };
    const fromEach = async (keys, text) => {
      const was = await steps();
      for (const [spot, place] of Object.entries(places)) {
        for (const key of keys) {
          await goTo(page, place);
          await page.keyboard.press(key);
          await page.waitForTimeout(300);
          expect.soft([await page.locator(BOOK).textContent(), await steps()], `${key} from ${spot}`).toEqual([text, was]);
          await leave(page);
        }
      }
    };
    // a passage cut to Darlings
    await inBook(page);
    await page.keyboard.press('Control+Shift+ArrowLeft');
    await page.keyboard.press('Control+Shift+ArrowLeft');
    await page.keyboard.press('Control+Shift+d');
    await expect(page.locator(BOOK)).not.toContainText('today');
    const cut = await page.locator(BOOK).textContent();
    expect((await steps())[0]).toBe(1);
    await fromEach(['Control+z'], cut);
    // the keyboard on nothing: NEO's undo answers, as it does with no notes
    await page.evaluate(() => { document.activeElement.blur(); });
    await page.keyboard.press('Control+z');
    await expect(page.locator(BOOK)).toHaveText(WAS);
    expect((await steps())[1]).toBe(1);
    await fromEach(['Control+Shift+Z', 'Control+y'], WAS);
    await page.evaluate(() => { document.activeElement.blur(); });
    await redoStep(page);
    await expect(page.locator(BOOK)).toHaveText(cut);
  });
});

test('on a long page, what is said in the column is in sight, over its foot, until the next change', async () => {
  await beside(async ({ page }) => {
    const said = page.locator(SAYS.column);
    await inBook(page, ' Later');
    await page.locator('.hoard-wiki-title').click();
    await page.keyboard.press('Control+z');
    await expect(said).toContainText(`${SAID.undo} outside this page`);
    await expect(said).toBeInViewport({ ratio: 1 });
    // what is said there later is in its own place
    await typeIn(page, page.locator(LINES).first(), ' Twice.');
    await expect(said).toHaveText('');
    await expect(said).not.toHaveClass(/hoard-in-sight/);
  }, { [VELL]: PAGES['a wiki page'].long });
});

test('an undo from a button of the column shows its line clear of the toolbar', async () => {
  for (const kind of Object.values(PAGES)) {
    await beside(async (at) => {
      const { page, library } = at;
      await kind.begin(page);
      const line = page.locator(`${LINES}, .hoard-note-editor .cm-line`, { hasText: /^Line 1 of/ }).filter({ visible: true });
      await line.scrollIntoViewIfNeeded();
      await inPage(page, line, ' Twice.');
      await expect.poll(() => pageFile(library, kind.id)).toContain('Twice.');
      await page.evaluate(() => { document.querySelector('.hoard-col-scroll').scrollTop = 900; });
      await expect(line).not.toBeInViewport();
      await page.locator('.hoard-col-actions').focus();
      await page.keyboard.press('Control+z');
      await expect(line).toHaveText('Line 1 of the wall.');
      await expect.poll(() => line.evaluate((el) => {
        const { left, top } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(left + 5, top + 1));
      })).toBe(true);
    }, { [kind.id]: kind.long });
  }
});

test('far down a long list, what is said is in sight', async () => {
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`wiki/Page ${String(i).padStart(2, '0')}.html`, '<p>A page.</p>']));
  await beside(async ({ page }) => {
    await inBook(page, ' Later');
    await goTo(page, PLACES['a row of the list']);
    await page.keyboard.press('End');
    await expect(page.locator('.hoard-tree-filter-input')).not.toBeInViewport();
    await page.keyboard.press('Control+z');
    await expect(page.locator(SAYS.list)).toContainText(`${SAID.undo} in the book`);
    await expect(page.locator(SAYS.list)).toBeInViewport({ ratio: 1 });
  }, {}, many);
});

// A press on a row leaves the keyboard on nothing, and the left pane closes once the pointer has left it.
for (const [what, asks] of Object.entries(ASKS)) {
  test(`after a row is pressed and the left pane has closed, ${what} says on the page where the change was made`, async () => {
    await beside(async (at) => {
      const { page, library } = at;
      const line = page.locator(LINES).last();
      await line.click();
      await page.keyboard.press('End');
      await page.keyboard.type(' Kelpword');
      await expect.poll(() => pageFile(library)).toContain('Kelpword');
      if (what === 'redo') {
        await page.keyboard.press('Control+z');
        await expect.poll(() => pageFile(library)).not.toContain('Kelpword');
      }
      const file = pageFile(library);
      for (const [by, ask] of Object.entries(asks)) {
        await goTo(page, PLACES['a press on a row']);
        await leave(page);
        await expect(page.locator('.hoard-tree')).not.toBeInViewport();
        await ask(at);
        const said = page.locator(SAYS.column);
        await expect(said, by).toContainText(`${SAID[what]} on the page.`);
        await expect(said, by).toBeInViewport({ ratio: 1 });
        await expect(page.locator(SAYS.list), 'in one place').toHaveText('');
      }
      await page.waitForTimeout(1000);
      expect(pageFile(library)).toBe(file);
    });
  });
}
