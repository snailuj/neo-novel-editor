import { test, expect } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { seedBook } from '../support/electron-profile.mjs';
import { EDITOR, LAMPS, LINES, PAGE, TIDES, VAULT, answers, editAt, holding, launchVault, onDisk, openNote, placeButton, release, row, showing, unfold, vaultProfile } from '../support/notes-vault.mjs';

// The Notes screen (notes-screen.js), filled by the hoard plugin's one tree and one page, with a
// real pointer and real keys. Rules: NEO shows one place at a time, the one used last on this
// device, and Notes when there are no books; with no book open any note opens, is typed in and is
// saved, and its file holds what was typed; with a book open the notes are in the split column, as
// before.

/** `run` on a vault opened with no book. */
async function onVault(run, options) {
  const vault = await launchVault(options);
  try {
    await run(vault);
  } finally {
    await vault.fixture.close();
  }
}

test('a vault with no books opens on its notes, and one is opened, typed in and saved there', async () => {
  await onVault(async ({ page, library }) => {
    await expect.poll(() => showing(page)).toBe('notes');
    await expect(placeButton(page, 'notes')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator(`${PAGE}`)).toContainText('Recently changed');
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    await expect(page.locator(LINES).first()).toHaveText('The harbour floods twice a day.');
    await editAt(page, 'floods twice a day');
    await page.keyboard.type(' Once at night.');
    await expect.poll(() => onDisk(library, TIDES)).toBe(VAULT[TIDES].replace('twice a day.', 'twice a day. Once at night.'));
    await expect(page.locator(EDITOR)).toBeFocused();
    // no other file changed
    expect(onDisk(library, LAMPS)).toBe(VAULT[LAMPS]);
  });
});

test('the switch goes between the books and the notes, stays at its height and keeps the focus', async () => {
  await onVault(async ({ page }) => {
    await expect.poll(() => showing(page)).toBe('notes');
    await openNote(page, 'Lamp keepers', 'Lore', 'Coast');
    const was = await placeButton(page, 'books').boundingBox();
    await placeButton(page, 'books').click();
    expect(await showing(page)).toBe('books');
    const now = await placeButton(page, 'books').boundingBox();
    // along the line it moves: to NEO's name here, and on Notes to where the fields under it end (notes-layout)
    for (const side of ['y', 'width', 'height']) expect(Math.abs(now[side] - was[side]), side).toBeLessThanOrEqual(1);
    const name = await page.locator('#shelf-header h1').boundingBox();
    expect(Math.round(now.x - name.x - name.width), 'from NEO\'s name to the switch\'s first button').toBe(18);
    await expect(placeButton(page, 'books')).toBeFocused();
    await expect(placeButton(page, 'books')).toHaveAttribute('aria-current', 'page');
    await expect(placeButton(page, 'notes')).not.toHaveAttribute('aria-current', 'page');
    // the place shown is a no-op
    await page.keyboard.press('Enter');
    expect(await showing(page)).toBe('books');
    await page.keyboard.press('Tab');
    await expect(placeButton(page, 'notes')).toBeFocused();
    await page.keyboard.press('Enter');
    expect(await showing(page)).toBe('notes');
    await expect(placeButton(page, 'notes')).toBeFocused();
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Lamp keepers');
  });
});

test('NEO opens on the place used last on this device', async () => {
  const first = await launchVault();
  let profile = first.profile;
  try {
    const book = await seedBook(first.page, '<p>A line of the book.</p>');
    expect(await showing(first.page)).toBe('book');
    await first.page.locator('#back-to-shelf').click();
    expect(await showing(first.page)).toBe('books');
    await first.fixture.close({ remove: false });

    // the book was used last, so NEO opens on the books
    let next = await launchVault({ profile });
    await expect(placeButton(next.page, 'books')).toHaveAttribute('aria-current', 'page');
    expect(await showing(next.page)).toBe('books');
    await placeButton(next.page, 'notes').click();
    await next.fixture.close({ remove: false });

    next = await launchVault({ profile });
    await expect(row(next.page, 'Lore')).toBeVisible();
    expect(await showing(next.page)).toBe('notes');
    // and a book opens from the shelf as ever
    await placeButton(next.page, 'books').click();
    await next.page.locator(`.book[data-id="${book}"], .book`).first().click();
    await expect.poll(() => showing(next.page)).toBe('book');
    await next.fixture.close({ remove: false });
    profile = next.profile;
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test('a book open keeps the notes in the split column, and each place keeps its own note', async () => {
  await onVault(async ({ page }) => {
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    await seedBook(page, '<p>A line of the book.</p>');
    expect(await showing(page)).toBe('book');
    // nothing followed the writer into the book
    await expect(page.locator('#split-body .hoard-page-column')).toHaveCount(1);
    await expect(page.locator('#editor-view')).not.toHaveClass(/split-open/);
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), 'lore/The old wall.html');
    await expect(page.locator('#split-column .hoard-wiki-title')).toHaveText('The old wall');
    await expect(page.locator('#notes-page')).toBeHidden();
    await page.locator('#back-to-shelf').click();
    await placeButton(page, 'notes').click();
    await expect(page.locator(`${PAGE} .hoard-wiki-title`)).toHaveText('Tide tables');
    await expect(page.locator('#split-body .hoard-page-column')).toHaveCount(0);
    await unfold(page, 'Inbox');
    await expect(row(page, 'Tide tables')).toHaveAttribute('aria-current', 'page');
  });
});

test('the first run\'s questions wait until the writer first chooses Books', async () => {
  await onVault(async ({ page }) => {
    await expect.poll(() => showing(page)).toBe('notes');
    await openNote(page, 'Tide tables', 'Lore', 'Coast');
    await expect(page.locator('#firstrun')).toBeHidden();
    await placeButton(page, 'books').click();
    await expect(page.locator('#firstrun')).toBeVisible();
    await expect(page.locator('#firstrun')).toContainText(/name/i);
  }, { library: null });
});

// Rule: with no plugin to fill the screen, NEO is as it was: the shelf, no switch, and the first
// run's questions at once, whatever this device used last.
const WITHOUT = { 'there is no plugin': false, 'the plugin does not load': 'gone.js' };
for (const [why, script] of Object.entries(WITHOUT)) {
  test(`when ${why} NEO opens on the shelf with no switch`, async () => {
    await onVault(async ({ app, page }) => {
      await expect.poll(() => showing(page)).toBe('notes');
      await app.evaluate(({ ipcMain }, script) => {
        const [real] = ipcMain.listeners('plugins:list');
        ipcMain.removeAllListeners('plugins:list');
        ipcMain.on('plugins:list', (e) => {
          const asked = { sender: e.sender };
          real(asked);
          e.returnValue = script ? asked.returnValue.map((plugin) => ({ ...plugin, rendererUrl: plugin.rendererUrl.replace(/[^/]+$/, script) })) : [];
        });
      }, script);
      await page.evaluate(() => { localStorage.setItem('neo.place', 'notes'); });
      await page.reload();
      await expect.poll(() => showing(page)).toBe('books');
      await expect(page.locator('#places')).toBeHidden();
      await expect(page.locator('#firstrun')).toBeVisible();
      expect(await page.evaluate(() => typeof window.hoard)).toBe('undefined');
      // F6 is the shelf's
      await page.evaluate(() => { document.getElementById('firstrun').hidden = true; });
      await page.keyboard.press('F6');
      expect(await page.evaluate(() => document.getElementById('bookshelf-view').contains(document.activeElement))).toBe(true);
    }, { library: null });
  });
}

// Rule: the tab for a book's own notes is named in the writer's language while it has its default
// name, and a name the writer gave it, Notes too, shows as they wrote it.
test('the Book notes tab is in the writer\'s language, and a tab they name Notes keeps that name', async () => {
  const { profile } = await vaultProfile();
  await mkdir(path.join(profile, 'userData'), { recursive: true });
  await writeFile(path.join(profile, 'userData', 'settings.json'), JSON.stringify({ uiLanguage: 'de' }));
  let vault = await launchVault({ profile });
  let page;
  const tab = () => page.locator('.tab[data-tab="notes"]');
  /** NEO started again, so that it reads the library anew, and the book opened from the shelf. */
  async function openAgain() {
    await vault.fixture.close({ remove: false });
    vault = await launchVault({ profile });
    ({ page } = vault);
    await page.locator('.book').first().click();
    await expect.poll(() => showing(page)).toBe('book');
  }
  try {
    ({ page } = vault);
    await placeButton(page, 'books').click();
    await seedBook(page);
    await openAgain();
    await expect(tab()).toHaveText('Buchnotizen');
    await tab().dblclick();
    // the tab's own clicks give the keyboard to the page after the question is up, so it is clicked
    await page.locator('.modal-backdrop input:visible').click();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Notes');
    await page.keyboard.press('Enter');
    await expect(tab()).toHaveText('Notes');
    await openAgain();
    await expect(tab()).toHaveText('Notes');
  } finally {
    await vault.fixture.close();
  }
});

// Rule: once NEO has given up waiting and shown the shelf, a plugin that fills the Notes screen
// after all adds the switch and moves nobody.
test('a plugin that fills the Notes screen after NEO has given up leaves the writer on the shelf', async () => {
  await onVault(async ({ app, page }) => {
    await expect.poll(() => showing(page)).toBe('notes');
    // the window again, its plugin's first call held: NEO waits on the Notes screen, then gives up
    await answers(app, { ping: 'hold' });
    await page.reload();
    await expect.poll(() => holding(app)).toBe(1);
    await expect.poll(() => showing(page)).toBe('notes');
    await expect.poll(() => showing(page), { timeout: 20_000 }).toBe('books');
    await expect(page.locator('#places')).toBeHidden();
    await release(app);
    await expect(placeButton(page, 'books')).toHaveAttribute('aria-current', 'page');
    expect(await showing(page)).toBe('books');
    await placeButton(page, 'notes').click();
    await expect(row(page, 'Lore')).toBeVisible();
  });
});
