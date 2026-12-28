import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { contrast, small } from '../support/looks.mjs';
import { goClosed, GO, goRows, openGo } from '../support/go-to.mjs';
import { CHOOSE, CHOOSE_FIELD, columnTitle, facts, HUB, hubMenu, hubRow, launchBook, meta, noteOf, NOTES, OTHER_HUB } from '../support/hub-book.mjs';
import { answers, holding, onDisk, release } from '../support/notes-vault.mjs';
import { CHOSEN, FIELD, openPalette, PALETTE, run } from '../support/palette.mjs';

// A book's hub chosen from the notes under projects/ (book/choose-hub.ts, palette/choose.ts). Rules:
// - the list looks and answers as "Go to a note or book" (Ctrl+O) does, and the two never stand together;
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
const list = (page) => goRows(page, CHOOSE);
const MAKE = 'Make a new hub named “Low Water-(project)” | In Projects';
const chosen = (page) => page.locator(`${CHOOSE} .palette-row[aria-selected="true"] .palette-words`);
const closed = (page) => expect(page.locator(CHOOSE)).toHaveCount(0);

test('the row offers the notes under projects/, the likely one first, and the one pressed is the book\'s hub, open beside it', async () => {
  await withBook(async ({ page, library, bookOnDisk }) => {
    const before = bookOnDisk();
    const notes = onDisk(library, OTHER_HUB);
    await hubRow(page).click();
    await expect(page.locator(CHOOSE).getByRole('dialog')).toHaveAccessibleName('Choose this book’s hub');
    await expect(page.locator(CHOOSE_FIELD)).toBeFocused();
    expect(await list(page)).toEqual(['Low Water | Has this book’s name, in Projects', 'Ferry timetable | Projects / Boats', 'Salt road | Projects', MAKE]);
    const { faint, seen } = await contrast(page, CHOOSE);
    expect(seen).toBeGreaterThan(5);
    expect(faint).toEqual([]);
    await page.locator(`${CHOOSE} .palette-row`, { hasText: 'Salt road' }).click();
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
    await expect(page.locator(CHOOSE_FIELD)).toBeFocused();
    await page.keyboard.press('Escape');
    await closed(page);
    await expect(hubRow(page)).toBeFocused();
    await expect(hubRow(page)).toHaveText('Choose this book’s hub');
    expect(JSON.stringify(facts(bookOnDisk()))).toBe(before);

    await page.keyboard.press('Enter');
    await page.keyboard.type('boat ti');
    await expect.poll(() => list(page)).toEqual(['Boat times | Old name, in Ferry timetable | Projects / Boats', MAKE]);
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
    await expect.poll(() => list(page)).toEqual(['Salt road | Named in this book’s page, in Projects', 'Ferry timetable | Projects / Boats', 'Low Water | Projects', MAKE]);
  }, { book: { hub: undefined, madeFrom: 'writing/The chain goes up.html' } });
});

test('a new hub is a project note with the book\'s name, and is the book\'s only once it has a file', async () => {
  await withBook(async ({ page, library, bookOnDisk, there }) => {
    const id = 'projects/Tern Island.html';
    const before = bookOnDisk();
    const make = async () => {
      await hubRow(page).click();
      await expect(page.locator(CHOOSE)).toBeVisible();
      await page.keyboard.press('End');
      await expect(chosen(page)).toHaveText('Make a new hub named “Tern Island”');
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

test('a note deleted while the list stands open is not made the hub: the row says it is gone, and asks again', async () => {
  await withBook(async ({ page, library, bookOnDisk, there }) => {
    const before = facts(bookOnDisk());
    await hubRow(page).click();
    await expect(page.locator(`${CHOOSE} .palette-row`, { hasText: 'Salt road' })).toBeVisible();
    await rm(path.join(library, ...OTHER_HUB.split('/')));
    await page.locator(`${CHOOSE} .palette-row`, { hasText: 'Salt road' }).click();
    await closed(page);
    const alert = page.locator('#nav-pane .hoard-hub').getByRole('alert');
    await expect(alert).toHaveText('Salt road was not made this book’s hub: its note is gone.');
    await expect(hubRow(page)).toHaveText('Choose this book’s hub');
    await page.waitForTimeout(500); // longer than a book's save waits
    expect(facts(bookOnDisk())).toEqual(before);
    expect(there(OTHER_HUB)).toBe(false);
    await page.locator('#nav-pane .hoard-hub').getByRole('button', { name: 'Choose another' }).click();
    await expect.poll(() => list(page)).toEqual(['Low Water | Has this book’s name, in Projects', 'Ferry timetable | Projects / Boats', MAKE]);
    await page.locator(`${CHOOSE} .palette-row`, { hasText: 'Ferry timetable' }).click();
    await expect(columnTitle(page)).toHaveText('Ferry timetable');
    await expect(alert).toHaveCount(0);
    await expect.poll(() => bookOnDisk().hub).toBe('projects/Boats/Ferry timetable.html');
  });
});

test('another is chosen from the row\'s menu, the one it has says so, and one that has gone is chosen again by a press', async () => {
  await withBook(async ({ page, library, bookOnDisk }) => {
    await hubRow(page).click({ button: 'right' });
    await hubMenu(page).filter({ hasText: 'Choose another hub' }).click();
    await expect.poll(() => list(page)).toEqual(['Ferry timetable | Projects / Boats', 'Low Water | The book’s hub, in Projects', 'Salt road | Projects', MAKE]);
    await page.keyboard.type('salt');
    await page.keyboard.press('Enter');
    await expect.poll(() => bookOnDisk().hub).toBe(OTHER_HUB);
    const file = path.join(library, ...OTHER_HUB.split('/'));
    await rename(file, `${file}.away`);
    await page.locator('#nav-pane .hoard-tree-refresh').click();
    await expect(hubRow(page)).toHaveText('Salt road This book’s hub is gone. Choose another.');
    await hubRow(page).click();
    await expect.poll(() => list(page)).toEqual(['Low Water | Has this book’s name, in Projects', 'Ferry timetable | Projects / Boats', MAKE]);
    // a second Enter as soon as this one after the last is taken for the same press, and does nothing (palette/over.ts)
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
    await expect(page.locator(PALETTE)).toHaveCount(0);
    await expect(page.locator(CHOOSE).getByRole('dialog')).toHaveAccessibleName('Choose this book’s hub');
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
    await expect(page.locator(CHOOSE)).toHaveCount(1);
    await expect(page.locator('.hoard-hub > .hoard-status')).toHaveText('');
    await page.keyboard.press('Escape');
    await closed(page);
    await answers(app, { 'pages.names': 'fail' });
    await hubRow(page).click();
    await expect(page.locator('.hoard-hub > .hoard-alert')).toContainText('Try again');
    await answers(app, {});
    await hubRow(page).click();
    await expect(page.locator(CHOOSE)).toBeVisible();
    await expect(page.locator('.hoard-hub > .hoard-alert')).toHaveText('');
    expect(bookOnDisk().hub).toBe(undefined);
  });
});

/** How the parts of a list are drawn, for what is typed: where each is, and in what letters and colours. */
const drawn = (page, box) => page.locator(box).evaluate((el) => ['.palette', '.palette-top label', '.palette-field', '.palette-list', '.palette-row', '.go-icon svg', '.palette-words', '.palette-place', '.go-make', '.go-make .palette-words', '.palette-foot', '.palette-hints kbd'].map((part) => {
  const one = el.querySelector(part);
  const { left, top, right, height } = one.getBoundingClientRect();
  const { color, backgroundColor, font, borderTop, borderInlineStart, padding, textAlign } = getComputedStyle(one);
  // words are as wide as they are, so of a place only its end is to be alike
  return { part, ...(part === '.palette-place' ? {} : { left }), top, ...(part.includes('label') || part.includes('kbd') || part.includes('words') ? {} : { right }), height, color, backgroundColor, font, borderTop, borderInlineStart, padding, textAlign };
}));

test('it is drawn as "Go to a note or book" is, and nothing in it is too small to press or too faint to read', async () => {
  await withBook(async ({ page }) => {
    await openGo(page, 'ferry');
    await expect(page.locator(`${GO} .palette-row`)).toHaveCount(2);
    const other = await drawn(page, GO);
    await page.keyboard.press('Escape');
    await goClosed(page);
    await hubRow(page).click();
    await expect(page.locator(CHOOSE_FIELD)).toBeFocused();
    await page.keyboard.type('ferry');
    await expect(page.locator(`${CHOOSE} .palette-row`)).toHaveCount(2);
    expect(await drawn(page, CHOOSE)).toEqual(other);
    expect(await small(page, CHOOSE)).toEqual([]);
  });
});

test('the keys are those of "Go to a note or book": round the ends, Shift+Enter makes one from any row, and Ctrl+O and Ctrl+P bring their own list in its place with nothing chosen', async () => {
  await withBook(async ({ page, bookOnDisk, there }) => {
    await hubRow(page).focus();
    await page.keyboard.press('Enter');
    await expect(chosen(page)).toHaveText('Low Water');
    await expect(page.locator(`${CHOOSE} .palette-hints`)).toHaveText('↑ ↓ Move Enter Choose Shift+Enter Make a new hub Esc Close');
    await page.keyboard.press('ArrowUp');
    await expect(chosen(page)).toHaveText('Make a new hub named “Low Water-(project)”');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(chosen(page)).toHaveText('Ferry timetable');
    await expect(page.locator(CHOOSE_FIELD)).toBeFocused();
    for (const [key, box] of [['Control+o', GO], ['Control+p', PALETTE]]) {
      await page.keyboard.press(key);
      await closed(page);
      await expect(page.locator(box)).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(page.locator(box)).toHaveCount(0);
      await expect(hubRow(page)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator(CHOOSE_FIELD)).toBeFocused();
    }
    expect(bookOnDisk().hub).toBe(undefined);
    await page.keyboard.press('Shift+Enter');
    await closed(page);
    await expect(columnTitle(page)).toHaveText('Low Water-(project)');
    await page.keyboard.type('Another one.');
    await expect.poll(() => bookOnDisk().hub).toBe('projects/Low Water-(project).html');
    expect(there('projects/Low Water-(project).html')).toBe(true);
  });
});

test('letters no note has leave the row that makes one and say so, and a press outside chooses nothing and gives the chapter its caret back', async () => {
  await withBook(async ({ page, bookOnDisk }) => {
    await page.locator('#chapters .chapter-body p').first().click();
    await page.keyboard.press('End');
    await run(page, 'Choose this book’s hub');
    await expect(page.locator(CHOOSE_FIELD)).toBeFocused();
    await expect(page.locator(`${CHOOSE} .go-tell`)).toBeHidden();
    await page.keyboard.type('zzz');
    await expect.poll(() => list(page)).toEqual([MAKE]);
    await expect(page.locator(`${CHOOSE} .go-tell`).getByRole('status')).toHaveText('No note here has those letters. Try fewer, or make a new hub.');
    await expect(chosen(page)).toHaveText('Make a new hub named “Low Water-(project)”');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
    await expect(page.locator(`${CHOOSE} .go-tell`)).toBeHidden();
    await page.mouse.click(20, 880);
    await closed(page);
    await page.keyboard.type(' Q');
    await expect(page.locator('#chapters .chapter-body p').first()).toHaveText('Ness reached the harbour wall as the light went. Q');
    expect(bookOnDisk().hub).toBe(undefined);
  });
});

test('"Go to a note or book" says which note is the open book\'s hub, as soon as it is, and on the shelf says it of none', async () => {
  await withBook(async ({ page, bookOnDisk }) => {
    const notes = async (typed) => {
      await openGo(page, typed);
      await expect(page.locator(`${GO} .go-tell p`)).toBeHidden();
      const found = (await goRows(page)).filter((row) => !/ \| (?:Book|In Inbox)/.test(row));
      await page.keyboard.press('Escape');
      await goClosed(page);
      return found;
    };
    expect(await notes('low water')).toEqual(['Low Water | The book’s hub, in Projects']);
    await hubRow(page).click({ button: 'right' });
    await hubMenu(page).filter({ hasText: 'Choose another hub' }).click();
    await page.keyboard.type('ferry');
    await page.keyboard.press('Enter');
    await expect.poll(() => bookOnDisk().hub).toBe('projects/Boats/Ferry timetable.html');
    expect(await notes('low water')).toEqual(['Low Water | Projects']);
    expect(await notes('boat ti')).toEqual(['Boat times | Old name, in Ferry timetable | The book’s hub, in Projects / Boats']);
    await page.evaluate(() => backToShelf());
    expect(await notes('boat ti')).toEqual(['Boat times | Old name, in Ferry timetable | Projects / Boats']);
  }, { book: {} });
});

test('chosen with the left pane shut, a hub that does not save brings the pane out to say so; left, nothing opens that was not', async () => {
  await withBook(async ({ app, page, bookOnDisk }) => {
    await page.evaluate(() => { pinPane('nav', false); document.getElementById('nav-pane').classList.remove('open'); });
    await page.locator('#chapters .chapter-body p').first().click();
    await expect(hubRow(page)).not.toBeInViewport();
    await run(page, 'Choose this book’s hub');
    await expect(page.locator(CHOOSE_FIELD)).toBeFocused();
    await page.keyboard.press('Escape');
    await closed(page);
    await page.waitForTimeout(300);
    await expect(hubRow(page)).not.toBeInViewport();
    await app.evaluate(({ ipcMain }) => { ipcMain._invokeHandlers.set('book:writeMeta', async () => { throw new Error('no room on the disk'); }); });
    await run(page, 'Choose this book’s hub');
    await expect(page.locator(CHOOSE_FIELD)).toBeFocused();
    await page.keyboard.type('low');
    await page.keyboard.press('Enter');
    const alert = page.locator('.hoard-hub').getByRole('alert');
    await expect(alert).toHaveText('The book’s hub was not saved: no room on the disk.');
    await expect(alert).toBeInViewport({ ratio: 1 });
    expect(bookOnDisk().hub).toBe(undefined);
  });
});

for (const [typed, made] of [['', false], ['Where the terns nest.', true]]) {
  test(`a new hub gone from before it shows, ${made ? 'with words typed for it, is the note those are in' : 'with nothing typed, is none: nor is the note that shows the hub'}`, async () => {
    await withBook(async ({ app, page, library, bookOnDisk, there }) => {
      const id = 'projects/Tern Island.html';
      await page.evaluate((other) => window.hoard.wiki.pane.open(other), OTHER_HUB);
      await hubRow(page).click();
      await expect(page.locator(CHOOSE)).toBeVisible();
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

test('a writer who goes on in the chapter while the notes are read keeps the keyboard there, and the row can be pressed again', async () => {
  await withBook(async ({ app, page, bookOnDisk }) => {
    const chapter = page.locator('#chapters').getByText('Ness reached the harbour wall');
    const status = page.locator('.hoard-hub > .hoard-status');
    // pressed twice by a writer who waits, the list comes up all the same
    await answers(app, { 'pages.names': 'hold' });
    await hubRow(page).dblclick();
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await answers(app, {});
    await release(app);
    await expect(page.locator(CHOOSE_FIELD)).toBeFocused();
    await page.keyboard.press('Escape');
    await closed(page);

    await answers(app, { 'pages.names': 'hold' });
    await hubRow(page).click();
    await expect.poll(() => holding(app)).toBeGreaterThan(0);
    await chapter.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' The rope went slack,');
    await answers(app, {});
    await release(app);
    await expect(status).toHaveText('Your notes are read now. Press again to choose the hub.');
    await page.keyboard.type(' and Ness let it go.');
    await closed(page);
    await expect(page.locator('#chapters')).toContainText('The rope went slack, and Ness let it go.');
    expect(bookOnDisk().hub).toBeUndefined();
    await hubRow(page).click();
    await expect(page.locator(CHOOSE_FIELD)).toBeFocused();
    await expect(status).toHaveText('');
  });
});
