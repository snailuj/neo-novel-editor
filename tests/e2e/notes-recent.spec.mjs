import { test, expect } from '@playwright/test';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DATED, commitNote, datedProfile, titleOf } from '../support/dated-vault.mjs';
import { seedBook } from '../support/electron-profile.mjs';
import { contrast, small } from '../support/looks.mjs';
import { EDITOR, LINES, PAGE, answers, editAt, holding, launchVault, onDisk, placeButton, release, row, showing, unfold, vaultProfile } from '../support/notes-vault.mjs';

// The Notes screen with nothing picked (wiki/front.ts), with a real pointer and real keys. Rules:
// - it lists the ten notes changed most recently, by the library's history, and says which the
//   librarian changed; one opens with a press, and Back or its row in the list returns to it;
// - it follows the notes as they change, takes no focus for that, and leaves what is being pressed
//   where it is;
// - what is slow or failed is told, with Try again; a library with no notes says how to start;
// - New-Notes-In-Inbox: "+ New note" asks nothing and makes no file until a word is typed;
// - its words can be read and its rows and buttons hit in every look NEO has, and nothing runs off it.

const FRONT = `${PAGE} .hoard-front`;
const rows = (page) => page.locator(`${FRONT} .hoard-front-row`);
const rowOf = (page, title) => rows(page).filter({ has: page.locator('.hoard-front-title', { hasText: new RegExp(`^${title}$`) }) });
const titles = (page) => page.locator(`${FRONT} .hoard-front-title`).allTextContents();
const heading = (page) => page.locator(`${FRONT} h2`).first();
const title = (page) => page.locator(`${PAGE} .hoard-wiki-title`);
const topRow = (page) => page.locator('#notes-list').getByRole('button', { name: 'Recently changed', exact: true });
const again = (page) => page.locator(FRONT).getByRole('button', { name: 'Try again' });
const newNote = (page) => page.locator('#notes-list').getByRole('button', { name: 'New note', exact: true });
const TEN = DATED.slice(0, 10).map(([id]) => titleOf(id));
const inbox = (library) => { try { return readdirSync(path.join(library, 'inbox')); } catch { return []; } };
const minutesAgo = (n) => Date.now() - n * 60_000;

async function onVault(run, make = datedProfile) {
  const { profile } = await make();
  const vault = await launchVault({ profile });
  try {
    await run(vault);
  } finally {
    await vault.fixture.close();
  }
}
/** What another program changed is looked for as NEO's window is come back to. */
const comeBack = (page) => page.evaluate(() => { window.dispatchEvent(new Event('focus')); });

test('with nothing picked the ten notes changed most recently are listed, with where, when, and whether the librarian did it', async () => {
  await onVault(async ({ page, library }) => {
    await expect(heading(page)).toHaveText('Recently changed');
    await expect.poll(() => titles(page)).toEqual(TEN);
    await expect(rows(page).nth(0)).toHaveAccessibleName('Tide tables Lore / Coast Yesterday');
    // a day of another year is told with its year, as it is early in January
    const year = new Date(Date.now() - DATED[3][1] * 86_400_000).getFullYear();
    await expect(rows(page).nth(3)).toHaveAccessibleName(new RegExp(`^Bell signals Lore / Coast, by the librarian \\D*\\d{1,2}\\D*${year === new Date().getFullYear() ? '' : year}$`));
    await expect(topRow(page)).toHaveAttribute('aria-current', 'page');
    await expect(page.locator(`${PAGE} .hoard-col-bar`)).toBeHidden();
    // a change by another program, and the day it was made
    await commitNote(library, 'lore/Kraken bones.html', minutesAgo(0));
    await comeBack(page);
    await expect(rows(page).nth(0)).toHaveAccessibleName(/^Kraken bones Lore Today \d/);
    expect(await titles(page)).toEqual(['Kraken bones', ...TEN.slice(0, 9)]);
  });
});

test('one opens with a press, and Back, its row in the list and the keys return to the front page', async () => {
  await onVault(async ({ page }) => {
    await rowOf(page, 'Bell signals').click();
    await expect(title(page)).toHaveText('Bell signals');
    await expect(title(page)).toBeFocused();
    await expect(page.locator(FRONT)).toBeHidden();
    await expect(row(page, 'Bell signals')).toHaveAttribute('aria-current', 'page');
    await expect(topRow(page)).not.toHaveAttribute('aria-current', 'page');
    const back = page.locator(PAGE).getByRole('button', { name: 'Back to Recently changed' });
    await back.click();
    await expect(heading(page)).toBeVisible();
    await expect(title(page)).toBeHidden();
    // a press leaves the keyboard on the page's side, where the page's keys answer
    await expect(page.locator('#notes-page')).toBeFocused();
    await expect(topRow(page)).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#notes-list [aria-current=page]')).toHaveCount(1);
    // the note is ahead of it, so the toolbar is there to go forward
    await page.locator(PAGE).getByRole('button', { name: 'Forward to Bell signals' }).click();
    await expect(title(page)).toHaveText('Bell signals');
    // its row in the list, twice, and from there the keys: into the list's folders and back up
    await topRow(page).click();
    await topRow(page).press('Enter');
    await expect(heading(page)).toBeVisible();
    await expect(topRow(page)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#notes-list .hoard-tree-list .hoard-tree-name').first()).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(topRow(page)).toBeFocused();
    // by keys alone: F6 to the page, Tab to the rows, Enter
    await page.keyboard.press('F6');
    await expect.poll(async () => { await page.keyboard.press('Tab'); return rows(page).nth(1).evaluate((el) => el === document.activeElement); }).toBe(true);
    await page.keyboard.press('Enter');
    await expect(title(page)).toHaveText('The chain goes up');
    await expect(title(page)).toBeFocused();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(heading(page)).toBeFocused();
  });
});

test('what is typed in a note, and a rename, are on it at once', async () => {
  await onVault(async ({ page, library }) => {
    await rowOf(page, 'Harbour').click();
    await expect(page.locator(LINES).first()).toContainText('The harbour,');
    await editAt(page, 'The harbour,');
    await page.keyboard.type(' At night.');
    await expect.poll(() => onDisk(library, 'lore/Coast/Harbour.html')).toContain('At night.');
    await topRow(page).click();
    await expect(rows(page).nth(0)).toHaveAccessibleName(/^Harbour Lore \/ Coast Today \d/);
    await unfold(page, 'Lore', 'Town');
    await row(page, 'Chandlers’ Row').click();
    await expect(title(page)).toHaveText('Chandlers’ Row');
    await page.keyboard.press('F2');
    await expect(page.locator('#notes-list').getByLabel('New title for “Chandlers’ Row”')).toBeFocused();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('The Row');
    await page.keyboard.press('Enter');
    await expect(row(page, 'The Row')).toBeVisible();
    await topRow(page).click();
    await expect.poll(() => titles(page)).toEqual(['Harbour', ...TEN.filter((name) => name !== 'Harbour').map((name) => (name === 'Chandlers’ Row' ? 'The Row' : name))]);
  });
});

test('drawn again it takes no focus, keeps the row that has it, and moves nothing while it is pressed', async () => {
  await onVault(async ({ page, library }) => {
    await expect.poll(() => titles(page)).toEqual(TEN);
    const filter = page.locator('#notes-list').getByLabel('Filter');
    await filter.click();
    await commitNote(library, 'inbox/One.html', minutesAgo(3));
    await comeBack(page);
    await expect.poll(async () => (await titles(page))[0]).toBe('One');
    await expect(filter).toBeFocused();
    // the row that has it keeps it, though it moved
    await rowOf(page, 'Tide tables').focus();
    await commitNote(library, 'inbox/Two.html', minutesAgo(2));
    await comeBack(page);
    await expect.poll(async () => (await titles(page))[0]).toBe('Two');
    await expect(rowOf(page, 'Tide tables')).toBeFocused();
    // pressed, and let go a while after the list has changed: the note pressed is the one that opens
    const { x, y, width, height } = await rows(page).nth(1).boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await commitNote(library, 'inbox/Three.html', minutesAgo(1));
    const asked = page.evaluate(() => window.hoard.wiki.pane.tree.refresh());
    await comeBack(page);
    await asked;
    await page.waitForTimeout(1_500); // both of its reads have answered
    expect((await titles(page)).slice(0, 2)).toEqual(['Two', 'One']);
    await page.mouse.up();
    await expect(title(page)).toHaveText('One');
    await topRow(page).click();
    expect((await titles(page))[0]).toBe('Three');
  });
});

test('one that cannot be read is told with Try again, a slow one too, and a list that is there stays', async () => {
  await onVault(async ({ app, page }) => {
    await expect.poll(() => titles(page)).toEqual(TEN);
    await answers(app, { 'pages.lately': 'fail' });
    await comeBack(page);
    const alert = page.locator(`${FRONT} [role=alert]`);
    await expect(alert).toHaveText('The notes changed lately could not be read: the disk could not be reached.');
    expect(await titles(page)).toEqual(TEN);
    await answers(app, { 'pages.lately': 'hold' });
    await again(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(page.locator(FRONT).getByRole('status')).toHaveText('Reading your notes…');
    expect(await holding(app)).toBe(1);
    await expect(page.locator(FRONT).getByRole('status')).toHaveText('This is taking a while.', { timeout: 6_000 });
    await expect(again(page)).toBeFocused();
    await answers(app, {});
    await release(app);
    await expect(again(page)).toBeHidden();
    await expect(alert).toHaveText('');
    await expect(heading(page)).toBeFocused();
    await expect(page.locator(`${FRONT} [role=status]`)).toHaveText('');
  });
});

test('a library with no notes says how to start, and "New note" there does it', async () => {
  await onVault(async ({ page, library }) => {
    await expect(page.locator(FRONT)).toContainText('No notes yet. Choose New note to start one. It goes in your inbox once you type.');
    await newNote(page).click();
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.type('Tide bell');
    await topRow(page).click();
    await expect.poll(() => titles(page)).toEqual(['Tide bell']);
    expect(inbox(library)).toEqual(['Tide bell.html']);
  }, () => vaultProfile({}));
});

test('with no history kept it goes by the files\' dates and names nobody', async () => {
  await onVault(async ({ page }) => {
    await expect(rows(page)).toHaveCount(7);
    await expect(rows(page).first()).toContainText('Today');
    await expect(page.locator(FRONT)).not.toContainText('librarian');
  }, () => vaultProfile());
});

test('"New note" asks nothing, makes no file until a word is typed, and then one in the inbox', async () => {
  await onVault(async ({ page, library }) => {
    const before = inbox(library);
    await expect(newNote(page)).toBeVisible();
    await newNote(page).click();
    await expect(page.locator(EDITOR)).toBeFocused();
    await expect(page.locator('.hoard-tree-input')).toHaveCount(0);
    // a second press is the same note, and one gone from untouched leaves nothing
    await newNote(page).click();
    await expect(page.locator(EDITOR)).toBeFocused();
    await topRow(page).click();
    await expect(heading(page)).toBeVisible();
    await expect(page.locator(PAGE).getByRole('button', { name: /^Forward to/ })).toBeHidden();
    expect(inbox(library)).toEqual(before);
    await newNote(page).click();
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.type('Rope and tar');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Two');
    await expect.poll(() => inbox(library).filter((name) => !before.includes(name))).toEqual(['Rope and tar.html']);
    await topRow(page).click();
    await expect(rows(page).nth(0)).toHaveAccessibleName(/^Rope and tar Inbox Today \d/);
  });
});

test('the command starts one from the shelf and over a book, and a folder\'s menu still makes a named one there', async () => {
  await onVault(async ({ page, library }) => {
    await placeButton(page, 'books').click();
    const command = async () => {
      await page.keyboard.press('Control+p');
      await page.keyboard.type('new note');
      await page.keyboard.press('Enter');
    };
    await command();
    await expect.poll(() => showing(page)).toBe('notes');
    await expect(page.locator(EDITOR)).toBeFocused();
    await page.keyboard.type('From the shelf');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Two');
    await expect.poll(() => inbox(library)).toContain('From the shelf.html');
    await topRow(page).click();
    await row(page, 'Lore').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'New page here' }).click();
    await page.keyboard.type('Tide bell');
    await page.keyboard.press('Enter');
    await expect(title(page)).toHaveText('Tide bell');
    expect(readdirSync(path.join(library, 'lore'))).toContain('Tide bell.html');
    await seedBook(page, '<p>A line of the book.</p>');
    await command();
    await expect(page.locator('#split-column .hoard-note-editor .cm-content')).toBeFocused();
    expect(await showing(page)).toBe('book');
  });
});

test('a device left on Books whose library has no books opens on Notes, on the front page', async () => {
  const { profile } = await datedProfile();
  const first = await launchVault({ profile });
  await placeButton(first.page, 'books').click();
  await rowsGone(first.page);
  expect(await first.page.evaluate(() => localStorage.getItem('neo.place'))).toBe('books');
  await first.fixture.close({ remove: false });
  const next = await launchVault({ profile });
  try {
    await expect.poll(() => titles(next.page)).toEqual(TEN);
    expect(await showing(next.page)).toBe('notes');
  } finally {
    await next.fixture.close();
  }
});
const rowsGone = (page) => expect(page.locator(FRONT)).toBeHidden();

const LONG = 'The long account of the night the harbour chain went up and would not come down again';
const UNBROKEN = 'Quay'.repeat(20);
const LOOKS = {
  dark: () => {},
  light: () => { document.body.classList.replace('night', 'light'); },
  'white paper in the dark': () => { document.body.classList.remove('night'); },
  'twice the size': () => { document.documentElement.style.setProperty('--ui-zoom', 2); },
  'right to left': () => { document.documentElement.dir = 'rtl'; },
};
for (const [name, ready] of Object.entries(LOOKS)) {
  test(`its words can be read, its rows and buttons hit, and nothing runs off it: ${name}`, async () => {
    const shots = process.env.RECENT_SHOTS;
    const long = () => datedProfile([...DATED.slice(0, 5), [`lore/The far coast/${LONG}.html`, 5.5, 'librarian'], [`writing/${UNBROKEN}.html`, 5.6], ...DATED.slice(5)]);
    await onVault(async ({ app, page }) => {
      await page.evaluate(ready);
      if (shots) mkdirSync(shots, { recursive: true });
      const look = async (state) => {
        const what = `${name}, ${state}`;
        const { faint, seen } = await contrast(page, `${FRONT}, #notes-list .hoard-tree-top`);
        expect(faint, what).toEqual([]);
        expect(seen, what).toBeGreaterThan(20);
        expect(await small(page, `${FRONT}, #notes-list .hoard-tree-top`), what).toEqual([]);
        const off = await page.evaluate((front) => {
          const box = document.querySelector(front).getBoundingClientRect();
          return [...document.querySelectorAll(`${front} *`)].filter((el) => el.checkVisibility())
            .filter((el) => { const b = el.getBoundingClientRect(); return b.left < box.left - 1 || b.right > box.right + 1 || el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline'; }).map((el) => el.textContent);
        }, FRONT);
        expect(off, what).toEqual([]);
        if (!shots) return;
        const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(path.join(shots, `front-${state}-${name}.png`.replaceAll(' ', '-')), data, 'base64');
        await cdp.send('Emulation.clearDeviceMetricsOverride');
      };
      await expect.poll(() => titles(page)).toContain(LONG);
      await look('listed');
      await answers(app, { 'pages.lately': 'fail' });
      await comeBack(page);
      await expect(again(page)).toBeVisible();
      await look('failed');
    }, long);
  });
}
