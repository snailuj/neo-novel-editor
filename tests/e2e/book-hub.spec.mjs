import { test, expect } from '@playwright/test';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { contrast } from '../support/looks.mjs';
import { columnTitle, facts, HUB, hubBox, hubMenu, hubRow, launchBook, openHub, showTab } from '../support/hub-book.mjs';
import { rowOf } from '../support/library-pages.mjs';
import { onDisk, placeButton } from '../support/notes-vault.mjs';

// A book's hub, on the first row of the Pages tab (book/hub-row.ts). Rules:
// - book.json changes in `hub` alone, and only the open book's;
// - the row says what is true of the hub: there, shown now, gone, not chosen;
// - a hub that has gone is never taken off the book by NEO itself;
// - renamed or moved while its book is open, it is still the book's.

const tree = (page) => page.locator('#nav-pane .hoard-tree');
async function withBook(use, options) {
  const vault = await launchBook(options);
  try {
    await use(vault);
  } finally {
    await vault.fixture.close();
  }
}
/** The writer's rename of a page, from its row's menu. */
async function renameRow(page, name, to) {
  await rowOf(tree(page))(name).click({ button: 'right' });
  await hubMenu(page).filter({ hasText: 'Rename page' }).click();
  await page.locator('#hoard-tree-input').fill(to);
  await page.keyboard.press('Enter');
}

test('the row over the pages names the book\'s hub, opens it beside the book, and is lit while it shows', async () => {
  await withBook(async ({ page, bookId, bookOnDisk, library }) => {
    const row = hubRow(page);
    await expect(row).toHaveText('Low Water This book’s hub');
    await expect(row).not.toHaveAttribute('aria-current');
    // over the list, under the filter
    const tops = await page.evaluate(() => ['.hoard-tree-filter', '.hoard-hub', '.hoard-tree-list'].map((name) => document.querySelector(`#nav-pane ${name}`).getBoundingClientRect().top));
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    const before = [facts(bookOnDisk()), onDisk(library, HUB)];
    await openHub(page);
    await expect(row).toHaveAttribute('aria-current', 'page');
    // the book stays, and neither file is touched
    expect(await page.evaluate(() => book.id)).toBe(bookId);
    expect([facts(bookOnDisk()), onDisk(library, HUB)].map((one) => JSON.stringify(one))).toEqual(before.map((one) => JSON.stringify(one)));
    // another page takes the light, and a key brings the hub back
    await rowOf(tree(page))('Lore').click();
    await rowOf(tree(page))('Harbour').click();
    await expect(columnTitle(page)).toHaveText('Harbour');
    await expect(row).not.toHaveAttribute('aria-current');
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(columnTitle(page)).toHaveText('Low Water');
    await expect(row).toHaveAttribute('aria-current', 'page');
    // filtering is for the pages, and leaves it
    await page.locator('.hoard-tree-filter-input').fill('harb');
    await expect(rowOf(tree(page))('Harbour')).toBeVisible();
    await expect(row).toBeVisible();
    const { faint, seen } = await contrast(page, '#nav-pane .hoard-hub');
    expect(seen).toBeGreaterThan(1);
    expect(faint).toEqual([]);
  });
});

test('the arrows walk from the hub through what stands over the pages and into them, and back', async () => {
  await withBook(async ({ page }) => {
    const pane = page.locator('#nav-pane');
    const walk = [hubRow(page), pane.locator('.hoard-tree-new'), pane.locator('.hoard-tree-unwritten'), pane.locator('.hoard-tree-list .hoard-tree-name').first()];
    const tops = await Promise.all(walk.map(async (one) => (await one.boundingBox()).y));
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    await walk[0].focus();
    for (const next of walk.slice(1)) {
      await page.keyboard.press('ArrowDown');
      await expect(next).toBeFocused();
    }
    for (const next of walk.slice(0, -1).reverse()) {
      await page.keyboard.press('ArrowUp');
      await expect(next).toBeFocused();
    }
  });
});

test('a book with no hub has a quiet row, and the Notes screen has none', async () => {
  await withBook(async ({ page }) => {
    await expect(hubRow(page)).toHaveText('Choose this book’s hub');
    await expect(hubBox(page).getByRole('button', { name: 'Change this book’s hub' })).toBeHidden();
    await page.evaluate(() => backToShelf());
    await placeButton(page, 'notes').click();
    await expect(page.locator('#notes-list .hoard-tree-list')).toBeVisible();
    await expect(page.locator('#notes-list .hoard-hub')).toBeHidden();
  }, { book: { hub: undefined } });
});

test('a hub that has gone says so, stays the book\'s, and is there again once its file is', async () => {
  await withBook(async ({ page, library, bookOnDisk }) => {
    const row = hubRow(page);
    const file = path.join(library, ...HUB.split('/'));
    await rename(file, `${file}.away`);
    // the row pressed finds it out: no list has been read since
    await row.click();
    await expect(row).toHaveText('Low Water This book’s hub is gone. Choose another.');
    expect(bookOnDisk().hub).toBe(HUB);
    await rename(`${file}.away`, file);
    await page.locator('#nav-pane .hoard-tree-refresh').click();
    await expect(row).toHaveText('Low Water This book’s hub');
    await openHub(page);
  });
});

test('renamed or moved while its book is open, the hub is still the book\'s, and book.json changes there alone', async () => {
  await withBook(async ({ page, bookOnDisk }) => {
    const before = bookOnDisk();
    await rowOf(tree(page))('Projects').click();
    await renameRow(page, 'Low Water', 'High Water');
    await expect(hubRow(page)).toHaveText('High Water This book’s hub');
    await expect.poll(() => facts(bookOnDisk())).toEqual({ ...facts(before), hub: 'projects/High Water.html' });
    await rowOf(tree(page))('High Water').click({ button: 'right' });
    await hubMenu(page).filter({ hasText: 'Move page' }).click();
    await page.locator('#hoard-tree-input').fill('Sea');
    await page.keyboard.press('Enter');
    await expect.poll(() => facts(bookOnDisk())).toEqual({ ...facts(before), hub: 'projects/Sea/High Water.html' });
    // another note renamed is nothing to the book
    await renameRow(page, 'Salt road', 'Salt lane');
    await expect(rowOf(tree(page))('Salt lane')).toBeVisible();
    expect(bookOnDisk().hub).toBe('projects/Sea/High Water.html');
    await openHub(page, 'High Water');
  });
});

test('renamed while its book is closed, the hub is gone from it until another is chosen', async () => {
  await withBook(async ({ page, bookId, bookOnDisk }) => {
    await page.evaluate(() => backToShelf());
    await placeButton(page, 'notes').click();
    const notes = page.locator('#notes-list .hoard-tree');
    await rowOf(notes)('Projects').click();
    await renameRowOn(page, notes, 'Low Water', 'High Water');
    await expect(rowOf(notes)('High Water')).toBeVisible();
    await page.evaluate((id) => openBook(id), bookId);
    await showTab(page);
    await expect(hubRow(page)).toHaveText('Low Water This book’s hub is gone. Choose another.');
    expect(bookOnDisk().hub).toBe(HUB);
  });
});
async function renameRowOn(page, notes, name, to) {
  await rowOf(notes)(name).click({ button: 'right' });
  await hubMenu(page).filter({ hasText: 'Rename page' }).click();
  await page.locator('#hoard-tree-input').fill(to);
  await page.keyboard.press('Enter');
}

test('taken off by the row\'s menu, the link alone goes and it is said, by pointer, by key and by the button', async () => {
  await withBook(async ({ page, library, bookOnDisk }) => {
    const row = hubRow(page);
    const before = bookOnDisk();
    const { hub: _hub, ...without } = facts(before);
    const [item, whole] = [() => hubMenu(page).filter({ hasText: 'Take the hub off this book' }), onDisk(library, HUB)];
    const putBack = async () => {
      await page.evaluate((id) => { book.hub = id; scheduleMetaSave(); return saveMeta(); }, HUB);
      await expect(row).toHaveText('Low Water This book’s hub');
    };
    for (const ask of [
      () => row.click({ button: 'right' }),
      async () => { await row.focus(); await page.keyboard.press('Shift+F10'); },
      async () => { await hubBox(page).hover(); await hubBox(page).getByRole('button', { name: 'Change this book’s hub' }).click(); },
    ]) {
      await ask();
      await expect(hubMenu(page)).toHaveText(['Choose another hub…', 'Take the hub off this book']);
      await item().click();
      await expect(row).toHaveText('Choose this book’s hub');
      await expect(hubBox(page).getByRole('status')).toHaveText('Low Water is no longer this book’s hub. The note is still in your library.');
      await expect(row).toBeFocused();
      expect(facts(bookOnDisk())).toEqual(without);
      expect(onDisk(library, HUB)).toBe(whole);
      await putBack();
      expect(facts(bookOnDisk())).toEqual(facts(before));
    }
    // Esc leaves it as it is
    await row.focus();
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('Escape');
    await expect(page.locator('.pop-menu')).toHaveCount(0);
    await expect(row).toHaveText('Low Water This book’s hub');
  });
});

test('a book that does not save keeps the hub it had, says why, and Try again saves it', async () => {
  await withBook(async ({ app, page, bookOnDisk }) => {
    const refuse = (on) => app.evaluate(({ ipcMain }, on) => {
      const handlers = ipcMain._invokeHandlers;
      const real = (globalThis.__meta ??= handlers.get('book:writeMeta'));
      handlers.set('book:writeMeta', on ? async () => { throw new Error('no room on the disk'); } : real);
    }, on);
    await refuse(true);
    await hubRow(page).click({ button: 'right' });
    await hubMenu(page).filter({ hasText: 'Take the hub off' }).click();
    await expect(hubBox(page).getByRole('alert')).toHaveText('The book’s hub was not saved: no room on the disk.');
    await expect(hubRow(page)).toHaveText('Low Water This book’s hub');
    expect(bookOnDisk().hub).toBe(HUB);
    const again = hubBox(page).getByRole('button', { name: 'Try again' });
    await refuse(false);
    await again.focus();
    await page.keyboard.press('Enter');
    await expect(hubRow(page)).toHaveText('Choose this book’s hub');
    await expect(again).toBeHidden();
    await expect(hubRow(page)).toBeFocused();
    expect(bookOnDisk().hub).toBeUndefined();
  });
});

// ---- the book's own fields on its hub (wiki/note-properties.ts) -------------------------
const block = (page) => page.locator('#split-column').getByRole('region', { name: 'Properties' });
/** The fields of the note shown as they read, the book's own and the note's. */
const fields = (page) => block(page).locator('.hoard-prop').evaluateAll((all) => all.map((one) => one.innerText.replace(/[\s▾]+/g, ' ').trim()));
const OF_BOOK = ['Book Low Water from the book', 'Word goal 80,000 from the book'];

test('the hub shows its book\'s title and word goal first, to read alone, and they follow the book as it is typed in', async () => {
  await withBook(async ({ page, library, bookOnDisk }) => {
    const whole = onDisk(library, HUB);
    await openHub(page);
    await expect.poll(() => fields(page)).toEqual([...OF_BOOK, 'Type project', 'Stage adult']);
    // a press opens nothing, and they are no stop on the way to the note's own fields
    const own = block(page).locator('.hoard-prop.of-book');
    await expect(own).toHaveCount(2);
    await expect(own.getByRole('button')).toHaveCount(0);
    for (const one of await own.all()) await one.click();
    await expect(block(page).getByRole('combobox')).toHaveCount(0);
    const { faint } = await contrast(page, '#split-column .hoard-props');
    expect(faint).toEqual([]);
    // the title typed in, letter by letter
    await page.locator('#tp-title').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' again');
    await expect(own.first()).toContainText('Low Water again');
    // the goal set where NEO keeps it, and taken away there
    const goal = async (words) => {
      await page.locator('#goal-counter').click();
      await page.locator('#st-book').fill(words);
      await page.locator('.modal .m-ok').click();
    };
    await goal('95000');
    await expect(own.last()).toContainText('95,000');
    await goal('');
    await expect(own.last()).toContainText('none set');
    await expect.poll(() => { const { title, wordGoal } = bookOnDisk(); return [title, wordGoal]; }).toEqual(['Low Water again', 0]);
    // the hub's file has no copy of either
    expect(onDisk(library, HUB)).toBe(whole);
  }, { book: { wordGoal: 80000 } });
});

test('no other note has the book\'s fields, a hub taken off loses them, and nor are they there with no book open', async () => {
  await withBook(async ({ page }) => {
    await rowOf(tree(page))('Projects').click();
    await rowOf(tree(page))('Salt road').click();
    await expect(columnTitle(page)).toHaveText('Salt road');
    await expect.poll(() => fields(page)).toEqual(['Type project']);
    await openHub(page);
    await expect.poll(() => fields(page)).toEqual([...OF_BOOK, 'Type project', 'Stage adult']);
    await hubRow(page).click({ button: 'right' });
    await hubMenu(page).filter({ hasText: 'Take the hub off' }).click();
    await expect.poll(() => fields(page)).toEqual(['Type project', 'Stage adult']);
    // and chosen again it has them, with nothing opened anew
    await page.evaluate((id) => { book.hub = id; scheduleMetaSave(); return saveMeta(); }, HUB);
    await expect.poll(() => fields(page)).toEqual([...OF_BOOK, 'Type project', 'Stage adult']);
    await page.evaluate(() => backToShelf());
    await placeButton(page, 'notes').click();
    const notes = page.locator('#notes-list .hoard-tree');
    await rowOf(notes)('Low Water').click(); // its folder is open still
    await expect(page.locator('#notes-page .hoard-wiki-title')).toHaveText('Low Water');
    await expect.poll(() => page.locator('#notes-page .hoard-prop').count()).toBe(2);
    await expect(page.locator('.hoard-prop.of-book')).toHaveCount(0);
  }, { book: { wordGoal: 80000 } });
});
