import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { contrast } from '../support/looks.mjs';
import { columnTitle, facts, HUB, hubMenu, hubRow, launchBook, meta, noteOf, NOTES, OTHER_HUB } from '../support/hub-book.mjs';
import { answers, holding, onDisk, release } from '../support/notes-vault.mjs';
import { CHOSEN, FIELD, openPalette, PALETTE, rows, run } from '../support/palette.mjs';

// A book's hub chosen from the notes under projects/ (book/choose-hub.ts, palette/choose.ts). Rules:
// - only notes under projects/ are offered, the likely one first, and a new one last;
// - the book has the hub's id once there is such a file, and book.json changes there alone;
// - leaving the list chooses nothing, and puts the writer back where they were.

const MORE = {
  ...NOTES,
  'projects/Boats/Ferry timetable.html': noteOf('Ferry timetable', [meta('type', 'project'), meta('aliases', 'Boat times')], '<p>Two crossings a day.</p>'),
  'writing/The chain goes up.html': noteOf('The chain goes up', [meta('type', 'writing'), meta('project', 'Salt road')], '<p>Link by link.</p>'),
};
async function withBook(use, options) {
  const vault = await launchBook({ notes: MORE, book: { hub: undefined }, ...options });
  try {
    await use({ ...vault, there: (id) => existsSync(path.join(vault.library, ...id.split('/'))) });
  } finally {
    await vault.fixture.close();
  }
}
const list = async (page) => (await rows(page)).map(({ words, place }) => [words, place].filter(Boolean).join(' | '));
const MAKE = 'Make a new hub named “Low Water-(project)”';
const closed = (page) => expect(page.locator(PALETTE)).toHaveCount(0);

test('the row offers the notes under projects/, the likely one first, and the one pressed is the book\'s hub, open beside it', async () => {
  await withBook(async ({ page, library, bookOnDisk }) => {
    const before = bookOnDisk();
    const notes = onDisk(library, OTHER_HUB);
    await hubRow(page).click();
    await expect(page.locator(PALETTE).getByRole('dialog')).toHaveAccessibleName('Choose this book’s hub');
    await expect(page.locator(FIELD)).toBeFocused();
    expect(await list(page)).toEqual(['Low Water | Has this book’s name', 'Ferry timetable | Projects / Boats', 'Salt road', MAKE]);
    const { faint, seen } = await contrast(page, PALETTE);
    expect(seen).toBeGreaterThan(5);
    expect(faint).toEqual([]);
    await page.locator(`${PALETTE} .palette-row`, { hasText: 'Salt road' }).click();
    await closed(page);
    await expect(columnTitle(page)).toHaveText('Salt road');
    await expect(hubRow(page)).toHaveText('Salt road This book’s hub');
    await expect(hubRow(page)).toHaveAttribute('aria-current', 'page');
    await expect.poll(() => facts(bookOnDisk())).toEqual({ ...facts(before), hub: OTHER_HUB });
    expect(onDisk(library, OTHER_HUB)).toBe(notes);
  });
});

test('by keys: letters find one by an old name too, Enter chooses it, and Esc leaves the book as it was with the keyboard on the row', async () => {
  await withBook(async ({ page, bookOnDisk }) => {
    const before = JSON.stringify(facts(bookOnDisk()));
    await hubRow(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator(FIELD)).toBeFocused();
    await page.keyboard.press('Escape');
    await closed(page);
    await expect(hubRow(page)).toBeFocused();
    await expect(hubRow(page)).toHaveText('Choose this book’s hub');
    expect(JSON.stringify(facts(bookOnDisk()))).toBe(before);

    await page.keyboard.press('Enter');
    await page.keyboard.type('boat ti');
    await expect.poll(() => list(page)).toEqual(['Boat times | Old name, in Ferry timetable', MAKE]);
    // the way to give a command a key is no way to do anything here
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('.palette-record')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await closed(page);
    await expect(columnTitle(page)).toHaveText('Ferry timetable');
    await expect.poll(() => bookOnDisk().hub).toBe('projects/Boats/Ferry timetable.html');
    await expect(hubRow(page)).toHaveText('Ferry timetable This book’s hub');
  });
});

test('a book made from a page has the hub that page names first, before one with its own name', async () => {
  await withBook(async ({ page }) => {
    await hubRow(page).click();
    await expect.poll(() => list(page)).toEqual(['Salt road | Named in this book’s page', 'Ferry timetable | Projects / Boats', 'Low Water', MAKE]);
  }, { book: { hub: undefined, madeFrom: 'writing/The chain goes up.html' } });
});

test('a new hub is a project note with the book\'s name, and is the book\'s only once it has a file', async () => {
  await withBook(async ({ page, library, bookOnDisk, there }) => {
    const id = 'projects/Tern Island.html';
    const before = bookOnDisk();
    const make = async () => {
      await hubRow(page).click();
      await expect(page.locator(PALETTE)).toBeVisible();
      await page.keyboard.press('End');
      await expect(page.locator(`${CHOSEN} .palette-words`)).toHaveText('Make a new hub named “Tern Island”');
      await page.keyboard.press('Enter');
      await closed(page);
      await expect(columnTitle(page)).toHaveText('Tern Island');
      await expect(hubRow(page)).toHaveText('Tern Island This book’s hub, once it is made');
    };
    await make();
    await expect(page.getByRole('region', { name: 'Properties' })).toContainText('project');
    await page.waitForTimeout(1500); // longer than a save waits
    expect([there(id), bookOnDisk().hub]).toEqual([false, undefined]);
    // gone from with nothing in it, it is no hub
    await page.evaluate(() => window.hoard.wiki.pane.open('lore/Harbour.html'));
    await expect(hubRow(page)).toHaveText('Choose this book’s hub');
    await make();
    await page.keyboard.type('Where the terns nest.');
    await expect.poll(() => there(id)).toBe(true);
    await expect.poll(() => facts(bookOnDisk())).toEqual({ ...facts(before), hub: id });
    await expect(hubRow(page)).toHaveText('Tern Island This book’s hub');
    await expect.poll(() => onDisk(library, id)).toMatch(/<title>Tern Island<\/title>\n<meta name="type" content="project">[\s\S]*Where the terns nest\./);
  }, { book: { title: 'Tern Island', hub: undefined } });
});

test('another is chosen from the row\'s menu, the one it has says so, and one that has gone is chosen again by a press', async () => {
  await withBook(async ({ page, library, bookOnDisk }) => {
    await hubRow(page).click({ button: 'right' });
    await hubMenu(page).filter({ hasText: 'Choose another hub' }).click();
    await expect.poll(() => list(page)).toEqual(['Ferry timetable | Projects / Boats', 'Low Water | This book’s hub now', 'Salt road', MAKE]);
    await page.keyboard.type('salt');
    await page.keyboard.press('Enter');
    await expect.poll(() => bookOnDisk().hub).toBe(OTHER_HUB);
    const file = path.join(library, ...OTHER_HUB.split('/'));
    await rename(file, `${file}.away`);
    await page.locator('#nav-pane .hoard-tree-refresh').click();
    await expect(hubRow(page)).toHaveText('Salt road This book’s hub is gone. Choose another.');
    await hubRow(page).click();
    await expect.poll(() => list(page)).toEqual(['Low Water | Has this book’s name', 'Ferry timetable | Projects / Boats', MAKE]);
    // a second Enter as soon as this one after the last is taken for the same press, and does nothing (palette/window.ts)
    await page.keyboard.type('low');
    await page.keyboard.press('Enter');
    await expect(columnTitle(page)).toHaveText('Low Water');
    await expect.poll(() => bookOnDisk().hub).toBe(HUB);
  }, { book: {} });
});

test('the palette chooses a hub for a book with none, and goes to the one it has', async () => {
  await withBook(async ({ page, bookOnDisk }) => {
    await openPalette(page);
    await page.locator(FIELD).fill('hub');
    await expect(page.locator(`${CHOSEN} .palette-words`)).toHaveText('Choose this book’s hub');
    await page.keyboard.press('Enter');
    await expect(page.locator(PALETTE).getByRole('dialog')).toHaveAccessibleName('Choose this book’s hub');
    await page.keyboard.type('low');
    await page.keyboard.press('Enter');
    await expect.poll(() => bookOnDisk().hub).toBe(HUB);
    await page.evaluate(() => window.hoard.wiki.pane.open('lore/Harbour.html'));
    await expect(columnTitle(page)).toHaveText('Harbour');
    await run(page, 'Go to this book’s hub');
    await expect(columnTitle(page)).toHaveText('Low Water');
    await page.evaluate(() => backToShelf());
    await openPalette(page);
    await page.locator(FIELD).fill('hub');
    await expect(page.locator(`${CHOSEN} .palette-words`)).toHaveText('Choose this book’s hub');
    await expect(page.locator('#palette-why')).toHaveText('Open a book first.');
  });
});

test('notes that are slow to come are spoken of and asked for once, and notes that do not come are said', async () => {
  await withBook(async ({ app, page, bookOnDisk }) => {
    await answers(app, { 'pages.names': 'hold' });
    await hubRow(page).click();
    await hubRow(page).click();
    await expect(page.locator('.hoard-hub > .hoard-status')).toHaveText('Reading your notes…');
    await release(app);
    await expect(page.locator(PALETTE)).toHaveCount(1);
    await expect(page.locator('.hoard-hub > .hoard-status')).toHaveText('');
    await page.keyboard.press('Escape');
    await closed(page);
    await answers(app, { 'pages.names': 'fail' });
    await hubRow(page).click();
    await expect(page.locator('.hoard-hub > .hoard-alert')).toContainText('Try again');
    await answers(app, {});
    await hubRow(page).click();
    await expect(page.locator(PALETTE)).toBeVisible();
    await expect(page.locator('.hoard-hub > .hoard-alert')).toHaveText('');
    expect(bookOnDisk().hub).toBe(undefined);
  });
});

for (const [typed, made] of [['', false], ['Where the terns nest.', true]]) {
  test(`a new hub gone from before it shows, ${made ? 'with words typed for it, is the note those are in' : 'with nothing typed, is none: nor is the note that shows the hub'}`, async () => {
    await withBook(async ({ app, page, library, bookOnDisk, there }) => {
      const id = 'projects/Tern Island.html';
      await page.evaluate((other) => window.hoard.wiki.pane.open(other), OTHER_HUB);
      await hubRow(page).click();
      await expect(page.locator(PALETTE)).toBeVisible();
      await answers(app, { 'pages.list': 'hold' });
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await expect.poll(() => holding(app)).toBeGreaterThan(0);
      await page.keyboard.type(typed);
      await page.locator('#chapters .chapter-body p').first().click();
      await answers(app, {});
      await release(app);
      if (made) {
        await expect.poll(() => there(id)).toBe(true);
        await expect.poll(() => bookOnDisk().hub).toBe(id);
        await expect(hubRow(page)).toHaveText('Tern Island This book’s hub');
        expect(onDisk(library, id)).toMatch(/<meta name="type" content="project">[\s\S]*Where the terns nest\./);
      } else {
        await page.waitForTimeout(1500); // longer than a save waits
        expect([there(id), bookOnDisk().hub]).toEqual([false, undefined]);
        await expect(hubRow(page)).toHaveText('Choose this book’s hub');
      }
      await expect(columnTitle(page)).toHaveText('Salt road');
      await expect(page.locator('#chapters .chapter-body').first()).toBeFocused();
    }, { book: { title: 'Tern Island', hub: undefined } });
  });
}
